import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { writeAuditLog } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { recalculateOrganization } from '../services/recalculate.js';

const createSupplierSchema = z.object({
  code: z.string().min(2),
  name: z.string().min(2),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  category: z.string().min(2),
  onTimeDeliveryRate: z.number().min(0).max(100).default(95),
  qualityScore: z.number().min(0).max(100).default(96),
  leadTimeDays: z.number().int().min(0),
  totalSpend: z.number().nonnegative().default(0),
  location: z.string().min(1),
  country: z.string().min(1),
  contactName: z.string().min(1),
  contactEmail: z.string().email(),
  capacityUtilization: z.number().min(0).max(100).default(70),
  financialStabilityRating: z.string().default('A'),
  geopoliticalRisk: z.enum(['low', 'medium', 'high']).default('low'),
  isAlternateOnly: z.boolean().default(false),
});

export function registerSupplierRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/suppliers', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        riskLevel: z.enum(['all', 'low', 'medium', 'high', 'critical']).default('all'),
        search: z.string().default(''),
        includeAlternates: z.coerce.boolean().default(false),
      })
      .parse(req.query);

    const orgId = req.authUser!.orgId;
    const rows = db.raw
      .prepare(
        `SELECT s.*,
                (SELECT COUNT(*) FROM purchase_orders po
                 WHERE po.supplier_id = s.id AND po.status NOT IN ('received','cancelled')) AS active_orders_count
         FROM suppliers s
         WHERE s.organization_id = ? ${q.includeAlternates ? '' : 'AND s.is_alternate_only = 0'}
         ORDER BY s.risk_score DESC`
      )
      .all(orgId) as Array<Record<string, unknown>>;

    const smRows = db.raw
      .prepare(
        `SELECT sm.supplier_id, m.name
         FROM supplier_materials sm
         JOIN materials m ON m.id = sm.material_id
         WHERE m.organization_id = ?`
      )
      .all(orgId) as Array<{ supplier_id: string; name: string }>;

    const matNamesBySup = new Map<string, string[]>();
    for (const sm of smRows) {
      const list = matNamesBySup.get(sm.supplier_id) ?? [];
      list.push(sm.name);
      matNamesBySup.set(sm.supplier_id, list);
    }

    const mapped = rows.map((r) => ({
      id: r.id,
      name: r.name,
      code: r.code,
      tier: r.tier,
      category: r.category,
      onTimeDeliveryRate: r.on_time_delivery_rate,
      qualityScore: r.quality_score,
      riskLevel: r.risk_level,
      riskScore: r.risk_score,
      leadTimeDays: r.lead_time_days,
      activeOrdersCount: r.active_orders_count,
      totalSpend: r.total_spend_usd,
      location: r.location,
      country: r.country,
      contactName: r.contact_name,
      contactEmail: r.contact_email,
      capacityUtilization: r.capacity_utilization,
      financialStabilityRating: r.financial_stability_rating,
      supportedMaterials: matNamesBySup.get(r.id as string) ?? [],
      geopoliticalRisk: r.geopolitical_risk,
      isAlternateOnly: r.is_alternate_only === 1,
    }));

    const filtered = mapped.filter((s) => {
      const matchesRisk = q.riskLevel === 'all' ? true : s.riskLevel === q.riskLevel;
      const needle = q.search.trim().toLowerCase();
      const matchesSearch = needle
        ? String(s.name).toLowerCase().includes(needle) ||
          String(s.location).toLowerCase().includes(needle) ||
          String(s.country).toLowerCase().includes(needle) ||
          String(s.category).toLowerCase().includes(needle) ||
          s.supportedMaterials.some((m) => m.toLowerCase().includes(needle))
        : true;
      return matchesRisk && matchesSearch;
    });

    return { data: filtered, meta: { total: filtered.length } };
  });

  app.get('/api/v1/suppliers/:id', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const orgId = req.authUser!.orgId;

    const r = db.raw
      .prepare(
        `SELECT s.*,
                (SELECT COUNT(*) FROM purchase_orders po
                 WHERE po.supplier_id = s.id AND po.status NOT IN ('received','cancelled')) AS active_orders_count
         FROM suppliers s
         WHERE (s.id = ? OR s.code = ?) AND s.organization_id = ?`
      )
      .get(id, id, orgId) as Record<string, unknown> | undefined;
    if (!r) throw notFound('Supplier not found.');

    const materials = db.raw
      .prepare(
        `SELECT m.id, m.sku, m.name, sm.is_primary AS isPrimary, sm.lead_time_days AS leadTimeDays,
                sm.compatibility_score AS compatibilityScore, sm.standby_capacity_label AS standbyCapacityLabel
         FROM supplier_materials sm
         JOIN materials m ON m.id = sm.material_id
         WHERE sm.supplier_id = ?`
      )
      .all(r.id as string);

    return {
      id: r.id,
      name: r.name,
      code: r.code,
      tier: r.tier,
      category: r.category,
      onTimeDeliveryRate: r.on_time_delivery_rate,
      qualityScore: r.quality_score,
      riskLevel: r.risk_level,
      riskScore: r.risk_score,
      leadTimeDays: r.lead_time_days,
      activeOrdersCount: r.active_orders_count,
      totalSpend: r.total_spend_usd,
      location: r.location,
      country: r.country,
      contactName: r.contact_name,
      contactEmail: r.contact_email,
      capacityUtilization: r.capacity_utilization,
      financialStabilityRating: r.financial_stability_rating,
      geopoliticalRisk: r.geopolitical_risk,
      materials,
    };
  });

  app.post(
    '/api/v1/suppliers',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req, reply) => {
      const body = createSupplierSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      const dup = db.raw
        .prepare('SELECT id FROM suppliers WHERE organization_id = ? AND code = ?')
        .get(orgId, body.code);
      if (dup) throw conflict(`Supplier code "${body.code}" already exists.`);

      const id = `SUP-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      db.transaction(() => {
        db.raw
          .prepare(
            `INSERT INTO suppliers (
               id, organization_id, code, name, tier, category, on_time_delivery_rate,
               quality_score, lead_time_days, total_spend_usd, location, country,
               contact_name, contact_email, capacity_utilization, financial_stability_rating,
               geopolitical_risk, is_alternate_only
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id, orgId, body.code, body.name, body.tier, body.category,
            body.onTimeDeliveryRate, body.qualityScore, body.leadTimeDays, body.totalSpend,
            body.location, body.country, body.contactName, body.contactEmail,
            body.capacityUtilization, body.financialStabilityRating, body.geopoliticalRisk,
            body.isAlternateOnly ? 1 : 0
          );

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'supplier.created',
          entityType: 'supplier',
          entityId: id,
          afterState: { code: body.code, name: body.name },
          requestId: req.id,
        });
      });

      recalculateOrganization(db, orgId, { events, emitAlerts: false });
      reply.code(201);
      return { id, code: body.code, name: body.name };
    }
  );
}
