import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import { createAuthenticateHook } from '../middleware/auth.js';

export function registerSearchRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/search', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        q: z.string().default(''),
        limit: z.coerce.number().int().min(1).max(20).default(5),
      })
      .parse(req.query);

    const orgId = req.authUser!.orgId;
    const term = q.q.trim().toLowerCase();
    const like = `%${term}%`;

    const purchaseOrders = term
      ? db.raw
          .prepare(
            `SELECT po.id, po.po_number AS poNumber, m.name AS itemName,
                    s.name AS supplierName, po.total_value_usd AS totalValue, po.status
             FROM purchase_orders po
             JOIN materials m ON m.id = po.material_id
             JOIN suppliers s ON s.id = po.supplier_id
             WHERE po.organization_id = ?
               AND (lower(po.po_number) LIKE ? OR lower(m.name) LIKE ? OR lower(s.name) LIKE ?)
             ORDER BY po.risk_score DESC LIMIT ?`
          )
          .all(orgId, like, like, like, q.limit)
      : db.raw
          .prepare(
            `SELECT po.id, po.po_number AS poNumber, m.name AS itemName,
                    s.name AS supplierName, po.total_value_usd AS totalValue, po.status
             FROM purchase_orders po
             JOIN materials m ON m.id = po.material_id
             JOIN suppliers s ON s.id = po.supplier_id
             WHERE po.organization_id = ?
             ORDER BY po.risk_score DESC LIMIT ?`
          )
          .all(orgId, Math.min(3, q.limit));

    const materials = term
      ? db.raw
          .prepare(
            `SELECT id, sku, name, current_stock AS currentStock, unit, days_of_coverage AS daysOfCoverage
             FROM materials
             WHERE organization_id = ? AND (lower(sku) LIKE ? OR lower(name) LIKE ?)
             ORDER BY risk_score DESC LIMIT ?`
          )
          .all(orgId, like, like, q.limit)
      : db.raw
          .prepare(
            `SELECT id, sku, name, current_stock AS currentStock, unit, days_of_coverage AS daysOfCoverage
             FROM materials WHERE organization_id = ? ORDER BY risk_score DESC LIMIT ?`
          )
          .all(orgId, Math.min(3, q.limit));

    const suppliers = term
      ? db.raw
          .prepare(
            `SELECT id, name, location, country, on_time_delivery_rate AS onTimeDeliveryRate,
                    lead_time_days AS leadTimeDays, risk_level AS riskLevel
             FROM suppliers
             WHERE organization_id = ? AND is_alternate_only = 0
               AND (lower(name) LIKE ? OR lower(location) LIKE ? OR lower(country) LIKE ?)
             ORDER BY risk_score DESC LIMIT ?`
          )
          .all(orgId, like, like, like, q.limit)
      : db.raw
          .prepare(
            `SELECT id, name, location, country, on_time_delivery_rate AS onTimeDeliveryRate,
                    lead_time_days AS leadTimeDays, risk_level AS riskLevel
             FROM suppliers WHERE organization_id = ? AND is_alternate_only = 0
             ORDER BY risk_score DESC LIMIT ?`
          )
          .all(orgId, Math.min(2, q.limit));

    return { query: q.q, purchaseOrders, materials, suppliers };
  });
}
