import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { writeAuditLog } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { rankAlternateSuppliers } from '../engine/mitigation.js';
import { computeFinancialExposureUsd, diffDaysIso, roundTo } from '../engine/riskScoring.js';
import { getOrgThresholds } from '../services/recalculate.js';

function mapRecommendation(r: Record<string, unknown>) {
  return {
    id: r.id,
    code: r.code,
    title: r.title,
    targetMaterialSku: r.material_sku,
    targetMaterialName: r.material_name,
    currentSupplier: r.current_supplier_summary,
    currentSupplierId: r.current_supplier_id,
    recommendedSupplier: `${r.recommended_supplier_name} (${r.recommended_supplier_location})`,
    recommendedSupplierId: r.recommended_supplier_id,
    rationale: JSON.parse(String(r.rationale_json ?? '[]')) as string[],
    impactScore: r.impact_score,
    costVariancePercent: r.cost_variance_percent,
    leadTimeImprovementDays: r.lead_time_improvement_days,
    compatibilityScore: r.compatibility_score,
    capacityAvailable: r.capacity_available_label,
    status: r.status,
    confidence: r.confidence,
    potentialSavings: r.potential_savings_usd,
    convertedPoId: r.converted_po_id ?? undefined,
    createdDate: String(r.created_at ?? '').slice(0, 10),
  };
}

export function registerRecommendationRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/recommendations', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({ status: z.enum(['all', 'active', 'applied', 'dismissed']).default('all') })
      .parse(req.query);
    const orgId = req.authUser!.orgId;

    const rows = db.raw
      .prepare(
        `SELECT r.*,
                m.sku AS material_sku, m.name AS material_name,
                rs.name AS recommended_supplier_name, rs.location AS recommended_supplier_location
         FROM recommendations r
         JOIN materials m ON m.id = r.material_id
         JOIN suppliers rs ON rs.id = r.recommended_supplier_id
         WHERE r.organization_id = ? ${q.status === 'all' ? '' : 'AND r.status = ?'}
         ORDER BY r.impact_score DESC`
      )
      .all(...(q.status === 'all' ? [orgId] : [orgId, q.status])) as Array<Record<string, unknown>>;

    const data = rows.map(mapRecommendation);
    const active = data.filter((r) => r.status === 'active');
    const totalProtectedValue = Math.round(
      data.filter((r) => r.status !== 'dismissed').reduce((sum, r) => sum + Number(r.potentialSavings), 0)
    );
    const avgLeadTimeSavedDays =
      data.filter((r) => r.status !== 'dismissed').length > 0
        ? roundTo(
            data
              .filter((r) => r.status !== 'dismissed')
              .reduce((sum, r) => sum + Number(r.leadTimeImprovementDays), 0) /
              data.filter((r) => r.status !== 'dismissed').length,
            1
          )
        : 0;

    return {
      data,
      meta: {
        activeCount: active.length,
        totalProtectedValue,
        avgLeadTimeSavedDays,
      },
    };
  });

  app.post(
    '/api/v1/recommendations/scan',
    { preHandler: [authenticate, requireRole('admin', 'buyer', 'analyst')] },
    async (req) => {
      const orgId = req.authUser!.orgId;
      const thresholds = getOrgThresholds(db, orgId);

      const atRiskMaterials = db.raw
        .prepare(
          `SELECT m.id, m.sku, m.name, m.unit_cost_usd, m.lead_time_days, m.days_of_coverage,
                  ps.id AS primary_supplier_id, ps.name AS primary_supplier_name,
                  COALESCE(SUM(pl.daily_revenue_at_risk_usd), 15000) AS daily_risk
           FROM materials m
           JOIN supplier_materials sm ON sm.material_id = m.id AND sm.is_primary = 1
           JOIN suppliers ps ON ps.id = sm.supplier_id
           LEFT JOIN material_production_lines mpl ON mpl.material_id = m.id
           LEFT JOIN production_lines pl ON pl.id = mpl.production_line_id
           WHERE m.organization_id = ?
             AND (m.replenishment_status IN ('shortage','delayed') OR (m.days_of_coverage IS NOT NULL AND m.days_of_coverage <= ?))
           GROUP BY m.id`
        )
        .all(orgId, thresholds.warningDaysThreshold) as Array<{
        id: string;
        sku: string;
        name: string;
        unit_cost_usd: number;
        lead_time_days: number;
        days_of_coverage: number | null;
        primary_supplier_id: string;
        primary_supplier_name: string;
        daily_risk: number;
      }>;

      const created: string[] = [];

      db.transaction(() => {
        for (const mat of atRiskMaterials) {
          const existingActive = db.raw
            .prepare(
              `SELECT id FROM recommendations
               WHERE organization_id = ? AND material_id = ? AND status = 'active'`
            )
            .get(orgId, mat.id);
          if (existingActive) continue;

          const latestPo = db.raw
            .prepare(
              `SELECT expected_delivery_date, revised_delivery_date FROM purchase_orders
               WHERE organization_id = ? AND material_id = ? AND status IN ('delayed','critical')
               ORDER BY risk_score DESC LIMIT 1`
            )
            .get(orgId, mat.id) as { expected_delivery_date: string; revised_delivery_date: string } | undefined;

          const delayDays = latestPo
            ? Math.max(0, diffDaysIso(latestPo.expected_delivery_date, latestPo.revised_delivery_date))
            : 0;

          const candidates = db.raw
            .prepare(
              `SELECT s.id AS supplierId, s.name AS supplierName, s.location AS supplierLocation,
                      s.risk_score AS supplierRiskScore, sm.lead_time_days AS leadTimeDays,
                      COALESCE(sm.quoted_unit_price_usd, ?) AS quotedUnitPriceUsd,
                      sm.compatibility_score AS compatibilityScore,
                      COALESCE(sm.standby_capacity_units, 0) AS standbyCapacityUnits,
                      COALESCE(sm.standby_capacity_label, 'Available capacity') AS standbyCapacityLabel,
                      sm.aml_reference AS amlReference
               FROM supplier_materials sm
               JOIN suppliers s ON s.id = sm.supplier_id
               WHERE sm.material_id = ? AND sm.is_primary = 0`
            )
            .all(mat.unit_cost_usd, mat.id) as Array<{
            supplierId: string;
            supplierName: string;
            supplierLocation: string;
            supplierRiskScore: number;
            leadTimeDays: number;
            quotedUnitPriceUsd: number;
            compatibilityScore: number;
            standbyCapacityUnits: number;
            standbyCapacityLabel: string;
            amlReference: string | null;
          }>;

          const exposureUsd = computeFinancialExposureUsd(delayDays, mat.days_of_coverage, mat.daily_risk, thresholds);
          const ranked = rankAlternateSuppliers(
            {
              materialId: mat.id,
              materialSku: mat.sku,
              materialName: mat.name,
              currentSupplierId: mat.primary_supplier_id,
              currentSupplierName: mat.primary_supplier_name,
              currentLeadTimeDays: mat.lead_time_days,
              currentUnitCostUsd: mat.unit_cost_usd,
              delayDays,
              daysOfCoverage: mat.days_of_coverage,
              exposureUsd,
            },
            candidates
          );

          if (ranked.length === 0) continue;
          const best = ranked[0];
          const code = `REC-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;

          db.raw
            .prepare(
              `INSERT INTO recommendations (
                 id, organization_id, code, material_id, current_supplier_id, recommended_supplier_id,
                 title, current_supplier_summary, rationale_json, impact_score, cost_variance_percent,
                 lead_time_improvement_days, compatibility_score, capacity_available_label,
                 status, confidence, potential_savings_usd
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
            )
            .run(
              code, orgId, code, mat.id, mat.primary_supplier_id, best.candidate.supplierId,
              `Switch Secondary Sourcing for ${mat.name} to ${best.candidate.supplierName}`,
              `${mat.primary_supplier_name}${delayDays > 0 ? ` (${delayDays}-day delay)` : ' (shortage risk)'}`,
              JSON.stringify(best.rationale),
              best.impactScore, best.costVariancePercent, best.leadTimeImprovementDays,
              best.candidate.compatibilityScore, best.candidate.standbyCapacityLabel,
              best.confidence, best.potentialSavingsUsd
            );
          created.push(code);
        }
      });

      for (const code of created) {
        events.publish(orgId, 'recommendation.created', { code });
      }

      return { ok: true, scannedMaterials: atRiskMaterials.length, createdRecommendations: created };
    }
  );

  app.post(
    '/api/v1/recommendations/:id/apply',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const orgId = req.authUser!.orgId;
      const idemKey = req.headers['idempotency-key'] as string | undefined;

      const cached = db.checkIdempotency<Record<string, unknown>>(orgId, `rec.apply:${id}`, idemKey);
      if (cached) return cached;

      const rec = db.raw
        .prepare(
          `SELECT r.*, m.unit, m.unit_cost_usd, m.min_required_stock, m.current_stock,
                  sm.quoted_unit_price_usd, sm.lead_time_days AS alt_lead_days
           FROM recommendations r
           JOIN materials m ON m.id = r.material_id
           LEFT JOIN supplier_materials sm
             ON sm.material_id = r.material_id AND sm.supplier_id = r.recommended_supplier_id
           WHERE (r.id = ? OR r.code = ?) AND r.organization_id = ?`
        )
        .get(id, id, orgId) as Record<string, unknown> | undefined;

      if (!rec) throw notFound('Recommendation not found.');
      if (rec.status !== 'active') {
        throw badRequest(`Recommendation is already "${rec.status}".`);
      }

      const facility = db.raw
        .prepare('SELECT id FROM facilities WHERE organization_id = ? ORDER BY is_primary DESC LIMIT 1')
        .get(orgId) as { id: string };

      const draftPoId = `PO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const draftPoNumber = `PO-DRAFT-${String(rec.code).replace(/[^A-Z0-9]/g, '')}-${Date.now().toString().slice(-4)}`;
      const shortfallQty = Math.max(100, Math.round(Number(rec.min_required_stock) - Number(rec.current_stock)));
      const unitPrice = Number(rec.quoted_unit_price_usd ?? rec.unit_cost_usd);
      const totalValue = Math.round(shortfallQty * unitPrice * 100) / 100;
      const today = new Date();
      const orderDate = today.toISOString().slice(0, 10);
      const expected = new Date(today.getTime() + Number(rec.alt_lead_days ?? 10) * 86_400_000)
        .toISOString()
        .slice(0, 10);

      let response: Record<string, unknown> = {};

      db.transaction(() => {
        db.raw
          .prepare(
            `INSERT INTO purchase_orders (
               id, organization_id, facility_id, supplier_id, material_id,
               po_number, quantity, unit, unit_price_usd, total_value_usd,
               status, order_date, expected_delivery_date, revised_delivery_date,
               risk_score, delivery_progress, source_system
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, 15, 0, 'csv_manual')`
          )
          .run(
            draftPoId, orgId, facility.id, rec.recommended_supplier_id as string, rec.material_id as string,
            draftPoNumber, shortfallQty, rec.unit as string, unitPrice, totalValue,
            orderDate, expected, expected
          );

        db.raw
          .prepare(
            `UPDATE recommendations
             SET status = 'applied', converted_po_id = ?, actioned_by_user_id = ?, actioned_at = datetime('now')
             WHERE id = ?`
          )
          .run(draftPoId, req.authUser!.id, rec.id as string);

        const notifId = `NOTIF-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        db.raw
          .prepare(
            `INSERT INTO notifications (id, organization_id, title, description, type, link_to, entity_type, entity_id)
             VALUES (?, ?, ?, ?, 'success', '/purchase-orders', 'purchase_order', ?)`
          )
          .run(
            notifId, orgId,
            `Mitigation Applied: ${rec.code}`,
            `Staged draft ${draftPoNumber} (${shortfallQty.toLocaleString()} ${rec.unit}) for buyer approval.`,
            draftPoId
          );

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'recommendation.applied',
          entityType: 'recommendation',
          entityId: rec.id as string,
          afterState: { draftPoId, draftPoNumber, shortfallQty, totalValue },
          requestId: req.id,
        });

        response = {
          ok: true,
          recommendationId: rec.id,
          status: 'applied',
          stagedPurchaseOrder: {
            id: draftPoId,
            poNumber: draftPoNumber,
            quantity: shortfallQty,
            totalValue,
            status: 'draft',
          },
        };
        db.saveIdempotency(orgId, `rec.apply:${id}`, idemKey, response);
      });

      events.publish(orgId, 'po.updated', { purchaseOrderId: draftPoId, poNumber: draftPoNumber, status: 'draft' });
      return response;
    }
  );

  app.post(
    '/api/v1/recommendations/:id/dismiss',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = z.object({ reason: z.string().optional() }).parse(req.body ?? {});
      const orgId = req.authUser!.orgId;

      const rec = db.raw
        .prepare('SELECT id, status FROM recommendations WHERE (id = ? OR code = ?) AND organization_id = ?')
        .get(id, id, orgId) as { id: string; status: string } | undefined;
      if (!rec) throw notFound('Recommendation not found.');

      db.transaction(() => {
        db.raw
          .prepare(
            `UPDATE recommendations
             SET status = 'dismissed', dismiss_reason = ?, actioned_by_user_id = ?, actioned_at = datetime('now')
             WHERE id = ?`
          )
          .run(body.reason ?? null, req.authUser!.id, rec.id);

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'recommendation.dismissed',
          entityType: 'recommendation',
          entityId: rec.id,
          afterState: { reason: body.reason ?? null },
          requestId: req.id,
        });
      });

      return { ok: true, id: rec.id, status: 'dismissed' };
    }
  );
}
