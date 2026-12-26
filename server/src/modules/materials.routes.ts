import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { writeAuditLog } from '../lib/audit.js';
import { notFound } from '../lib/errors.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { simulateInventoryDepletion } from '../engine/forecasting.js';
import { getOrgThresholds, recalculateOrganization } from '../services/recalculate.js';

const stockAdjustSchema = z.object({
  currentStock: z.number().nonnegative(),
  dailyBurnRate: z.number().nonnegative().optional(),
  note: z.string().optional(),
});

export function registerMaterialRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/materials', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        severity: z.enum(['all', 'critical', 'warning', 'healthy']).default('all'),
        search: z.string().default(''),
      })
      .parse(req.query);

    const orgId = req.authUser!.orgId;
    const thresholds = getOrgThresholds(db, orgId);

    const rows = db.raw
      .prepare(
        `SELECT m.*,
                ps.id AS primary_supplier_id,
                ps.name AS primary_supplier_name,
                (SELECT COUNT(*) FROM supplier_materials sm2 WHERE sm2.material_id = m.id AND sm2.is_primary = 0) AS alt_count
         FROM materials m
         LEFT JOIN supplier_materials sm ON sm.material_id = m.id AND sm.is_primary = 1
         LEFT JOIN suppliers ps ON ps.id = sm.supplier_id
         WHERE m.organization_id = ?
         ORDER BY m.risk_score DESC`
      )
      .all(orgId) as Array<Record<string, unknown>>;

    const linesRows = db.raw
      .prepare(
        `SELECT mpl.material_id, pl.name
         FROM material_production_lines mpl
         JOIN production_lines pl ON pl.id = mpl.production_line_id`
      )
      .all() as Array<{ material_id: string; name: string }>;

    const linesByMat = new Map<string, string[]>();
    for (const l of linesRows) {
      const arr = linesByMat.get(l.material_id) ?? [];
      arr.push(l.name);
      linesByMat.set(l.material_id, arr);
    }

    const mapped = rows.map((r) => ({
      id: String(r.id),
      sku: String(r.sku),
      name: String(r.name),
      category: String(r.category),
      currentStock: Number(r.current_stock),
      unit: String(r.unit),
      minRequiredStock: Number(r.min_required_stock),
      safetyStock: Number(r.safety_stock),
      dailyBurnRate: Number(r.daily_burn_rate),
      daysOfCoverage: r.days_of_coverage === null ? 999 : Number(r.days_of_coverage),
      replenishmentStatus: String(r.replenishment_status),
      riskScore: Number(r.risk_score),
      unitCost: Number(r.unit_cost_usd),
      leadTimeDays: Number(r.lead_time_days),
      primarySupplier: String(r.primary_supplier_name ?? 'Unassigned'),
      primarySupplierId: String(r.primary_supplier_id ?? ''),
      alternateSuppliersAvailable: Number(r.alt_count ?? 0),
      impactedProductionLines: linesByMat.get(String(r.id)) ?? [],
      lastAuditDate: String(r.last_audit_date ?? ''),
    }));

    const bucketCounts = {
      critical: mapped.filter((m) => m.daysOfCoverage < thresholds.criticalDaysThreshold).length,
      warning: mapped.filter(
        (m) => m.daysOfCoverage >= thresholds.criticalDaysThreshold && m.daysOfCoverage <= thresholds.warningDaysThreshold
      ).length,
      healthy: mapped.filter((m) => m.daysOfCoverage > thresholds.warningDaysThreshold).length,
    };

    const filtered = mapped.filter((m) => {
      const matchesSearch = q.search.trim()
        ? m.name.toLowerCase().includes(q.search.toLowerCase()) ||
          m.sku.toLowerCase().includes(q.search.toLowerCase()) ||
          m.category.toLowerCase().includes(q.search.toLowerCase()) ||
          String(m.primarySupplier).toLowerCase().includes(q.search.toLowerCase())
        : true;
      const matchesSeverity =
        q.severity === 'all'
          ? true
          : q.severity === 'critical'
          ? m.daysOfCoverage < thresholds.criticalDaysThreshold
          : q.severity === 'warning'
          ? m.daysOfCoverage >= thresholds.criticalDaysThreshold && m.daysOfCoverage <= thresholds.warningDaysThreshold
          : m.daysOfCoverage > thresholds.warningDaysThreshold;
      return matchesSearch && matchesSeverity;
    });

    return { data: filtered, meta: { total: filtered.length, bucketCounts, thresholds } };
  });

  app.get('/api/v1/materials/:id', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const orgId = req.authUser!.orgId;

    const mat = db.raw
      .prepare('SELECT * FROM materials WHERE (id = ? OR sku = ?) AND organization_id = ?')
      .get(id, id, orgId) as Record<string, unknown> | undefined;
    if (!mat) throw notFound('Material not found.');

    const alternates = db.raw
      .prepare(
        `SELECT s.id, s.name, s.location, s.country, s.risk_score AS riskScore,
                sm.is_primary AS isPrimary, sm.aml_reference AS amlReference,
                sm.quoted_unit_price_usd AS quotedUnitPrice, sm.lead_time_days AS leadTimeDays,
                sm.compatibility_score AS compatibilityScore,
                sm.standby_capacity_label AS standbyCapacityLabel
         FROM supplier_materials sm
         JOIN suppliers s ON s.id = sm.supplier_id
         WHERE sm.material_id = ?
         ORDER BY sm.is_primary DESC, sm.lead_time_days ASC`
      )
      .all(mat.id as string);

    const impactedLines = db.raw
      .prepare(
        `SELECT pl.id, pl.name, mpl.daily_usage AS dailyUsage
         FROM material_production_lines mpl
         JOIN production_lines pl ON pl.id = mpl.production_line_id
         WHERE mpl.material_id = ?`
      )
      .all(mat.id as string);

    return {
      id: mat.id,
      sku: mat.sku,
      name: mat.name,
      category: mat.category,
      currentStock: mat.current_stock,
      unit: mat.unit,
      minRequiredStock: mat.min_required_stock,
      safetyStock: mat.safety_stock,
      dailyBurnRate: mat.daily_burn_rate,
      daysOfCoverage: mat.days_of_coverage,
      replenishmentStatus: mat.replenishment_status,
      riskScore: mat.risk_score,
      unitCost: mat.unit_cost_usd,
      leadTimeDays: mat.lead_time_days,
      suppliers: alternates,
      impactedProductionLines: impactedLines,
    };
  });

  app.get('/api/v1/materials/:id/projection', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const { days } = z.object({ days: z.coerce.number().int().min(7).max(90).default(30) }).parse(req.query);
    const orgId = req.authUser!.orgId;

    const mat = db.raw
      .prepare('SELECT id, sku, current_stock, daily_burn_rate, safety_stock FROM materials WHERE (id = ? OR sku = ?) AND organization_id = ?')
      .get(id, id, orgId) as
      | { id: string; sku: string; current_stock: number; daily_burn_rate: number; safety_stock: number }
      | undefined;
    if (!mat) throw notFound('Material not found.');

    const openPos = db.raw
      .prepare(
        `SELECT revised_delivery_date, quantity FROM purchase_orders
         WHERE material_id = ? AND organization_id = ? AND status NOT IN ('received','cancelled','draft')`
      )
      .all(mat.id, orgId) as Array<{ revised_delivery_date: string; quantity: number }>;

    const result = simulateInventoryDepletion({
      initialStock: mat.current_stock,
      dailyBurnRate: mat.daily_burn_rate,
      safetyThreshold: mat.safety_stock,
      scheduledReceipts: openPos.map((p) => ({
        expectedDate: p.revised_delivery_date,
        quantity: p.quantity,
      })),
      days,
      sampleEvery: days <= 30 ? 5 : 10,
    });

    return { materialId: mat.id, sku: mat.sku, ...result };
  });

  app.post(
    '/api/v1/materials/:id/stock-adjustments',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = stockAdjustSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      const mat = db.raw
        .prepare('SELECT id, sku, current_stock, daily_burn_rate FROM materials WHERE (id = ? OR sku = ?) AND organization_id = ?')
        .get(id, id, orgId) as
        | { id: string; sku: string; current_stock: number; daily_burn_rate: number }
        | undefined;
      if (!mat) throw notFound('Material not found.');

      const nextBurn = body.dailyBurnRate ?? mat.daily_burn_rate;
      const today = new Date().toISOString().slice(0, 10);

      db.transaction(() => {
        db.raw
          .prepare(
            `UPDATE materials SET current_stock = ?, daily_burn_rate = ?, last_audit_date = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(body.currentStock, nextBurn, today, mat.id);

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'material.stock_adjusted',
          entityType: 'material',
          entityId: mat.id,
          beforeState: { currentStock: mat.current_stock, dailyBurnRate: mat.daily_burn_rate },
          afterState: { currentStock: body.currentStock, dailyBurnRate: nextBurn, note: body.note },
          requestId: req.id,
        });
      });

      const recalc = recalculateOrganization(db, orgId, { events, emitAlerts: true });
      const updated = db.raw
        .prepare('SELECT id, sku, current_stock, daily_burn_rate, days_of_coverage, risk_score, replenishment_status FROM materials WHERE id = ?')
        .get(mat.id) as Record<string, unknown>;

      return {
        adjustmentId: `ADJ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        material: {
          id: updated.id,
          sku: updated.sku,
          currentStock: updated.current_stock,
          dailyBurnRate: updated.daily_burn_rate,
          daysOfCoverage: updated.days_of_coverage,
          riskScore: updated.risk_score,
          replenishmentStatus: updated.replenishment_status,
        },
        recalculation: recalc,
      };
    }
  );
}
