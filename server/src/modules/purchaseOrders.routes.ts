import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { writeAuditLog } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { recalculateOrganization } from '../services/recalculate.js';

const SORT_MAP: Record<string, string> = {
  poNumber: 'po.po_number',
  supplierName: 's.name',
  quantity: 'po.quantity',
  totalValue: 'po.total_value_usd',
  orderDate: 'po.order_date',
  revisedDeliveryDate: 'po.revised_delivery_date',
  status: 'po.status',
  riskScore: 'po.risk_score',
};

const createPOSchema = z.object({
  poNumber: z.string().min(3),
  supplierId: z.string().min(1),
  materialId: z.string().min(1),
  facilityId: z.string().optional(),
  quantity: z.number().positive(),
  unit: z.string().min(1),
  unitPrice: z.number().nonnegative(),
  expectedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  revisedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  carrier: z.string().optional(),
  trackingNumber: z.string().optional(),
  status: z.enum(['draft', 'on_track', 'delayed', 'critical', 'received', 'cancelled']).default('on_track'),
});

const patchPOSchema = z.object({
  revisedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['draft', 'on_track', 'delayed', 'critical', 'received', 'cancelled']).optional(),
  deliveryProgress: z.number().int().min(0).max(100).optional(),
  carrier: z.string().optional(),
  trackingNumber: z.string().optional(),
  delayReason: z.string().nullable().optional(),
});

const createEventSchema = z.object({
  eventType: z.string().min(2),
  location: z.string().optional(),
  progressPct: z.number().int().min(0).max(100).optional(),
  etaRevision: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  note: z.string().optional(),
});

function formatPO(r: Record<string, unknown>) {
  return {
    id: r.id,
    poNumber: r.po_number,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    itemCode: r.item_code,
    itemName: r.item_name,
    sku: r.sku,
    category: r.category,
    quantity: r.quantity,
    unit: r.unit,
    unitPrice: r.unit_price_usd,
    totalValue: r.total_value_usd,
    status: r.status,
    orderDate: r.order_date,
    expectedDeliveryDate: r.expected_delivery_date,
    revisedDeliveryDate: r.revised_delivery_date,
    riskScore: r.risk_score,
    deliveryProgress: r.delivery_progress,
    carrier: r.carrier ?? '',
    trackingNumber: r.tracking_number ?? '',
    delayReason: r.delay_reason ?? undefined,
    destinationFacility: r.facility_name,
    sourceSystem: r.source_system,
  };
}

export function registerPurchaseOrderRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/purchase-orders', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        status: z.enum(['all', 'draft', 'on_track', 'delayed', 'critical', 'received', 'cancelled']).default('all'),
        search: z.string().default(''),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(5),
        sortBy: z.string().default('orderDate'),
        sortDir: z.enum(['asc', 'desc']).default('desc'),
      })
      .parse(req.query);

    const orgId = req.authUser!.orgId;
    const where: string[] = ['po.organization_id = ?'];
    const params: Array<string | number> = [orgId];

    if (q.status !== 'all') {
      where.push('po.status = ?');
      params.push(q.status);
    }
    if (q.search.trim()) {
      const like = `%${q.search.trim().toLowerCase()}%`;
      where.push(
        '(lower(po.po_number) LIKE ? OR lower(m.name) LIKE ? OR lower(m.sku) LIKE ? OR lower(s.name) LIKE ? OR lower(COALESCE(m.external_code, "")) LIKE ?)'
      );
      params.push(like, like, like, like, like);
    }

    const whereSql = where.join(' AND ');
    const sortCol = SORT_MAP[q.sortBy] ?? 'po.order_date';
    const sortDir = q.sortDir === 'asc' ? 'ASC' : 'DESC';

    const countRow = db.raw
      .prepare(
        `SELECT COUNT(*) AS total
         FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id
         JOIN materials m ON m.id = po.material_id
         WHERE ${whereSql}`
      )
      .get(...params) as { total: number };

    const offset = (q.page - 1) * q.pageSize;
    const rows = db.raw
      .prepare(
        `SELECT po.*, s.name AS supplier_name, m.name AS item_name,
                COALESCE(m.external_code, m.sku) AS item_code, m.sku, m.category,
                f.name AS facility_name
         FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id
         JOIN materials m ON m.id = po.material_id
         JOIN facilities f ON f.id = po.facility_id
         WHERE ${whereSql}
         ORDER BY ${sortCol} ${sortDir}
         LIMIT ? OFFSET ?`
      )
      .all(...params, q.pageSize, offset) as Array<Record<string, unknown>>;

    const tabRows = db.raw
      .prepare('SELECT status, COUNT(*) AS cnt FROM purchase_orders WHERE organization_id = ? GROUP BY status')
      .all(orgId) as Array<{ status: string; cnt: number }>;

    const statusCounts: Record<string, number> = { all: 0, critical: 0, delayed: 0, on_track: 0, received: 0, draft: 0 };
    for (const r of tabRows) {
      statusCounts[r.status] = r.cnt;
      statusCounts.all += r.cnt;
    }

    return {
      data: rows.map(formatPO),
      meta: {
        page: q.page,
        pageSize: q.pageSize,
        total: countRow.total,
        totalPages: Math.max(1, Math.ceil(countRow.total / q.pageSize)),
        statusCounts,
      },
    };
  });

  app.get('/api/v1/purchase-orders/:id', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const orgId = req.authUser!.orgId;

    const row = db.raw
      .prepare(
        `SELECT po.*, s.name AS supplier_name, m.name AS item_name,
                COALESCE(m.external_code, m.sku) AS item_code, m.sku, m.category,
                f.name AS facility_name
         FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id
         JOIN materials m ON m.id = po.material_id
         JOIN facilities f ON f.id = po.facility_id
         WHERE (po.id = ? OR po.po_number = ?) AND po.organization_id = ?`
      )
      .get(id, id, orgId) as Record<string, unknown> | undefined;

    if (!row) throw notFound('Purchase order not found.');

    const shipmentEvents = db.raw
      .prepare(
        `SELECT id, event_type AS eventType, location, progress_pct AS progressPct,
                eta_revision AS etaRevision, note, occurred_at AS occurredAt
         FROM po_shipment_events WHERE purchase_order_id = ? ORDER BY occurred_at DESC`
      )
      .all(row.id as string);

    return { ...formatPO(row), shipmentEvents };
  });

  app.post(
    '/api/v1/purchase-orders',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req, reply) => {
      const body = createPOSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      const dup = db.raw
        .prepare('SELECT id FROM purchase_orders WHERE organization_id = ? AND po_number = ?')
        .get(orgId, body.poNumber);
      if (dup) throw conflict(`Purchase order "${body.poNumber}" already exists.`);

      const facility = body.facilityId
        ? (db.raw.prepare('SELECT id FROM facilities WHERE id = ? AND organization_id = ?').get(body.facilityId, orgId) as { id: string } | undefined)
        : (db.raw.prepare('SELECT id FROM facilities WHERE organization_id = ? ORDER BY is_primary DESC LIMIT 1').get(orgId) as { id: string } | undefined);

      if (!facility) throw badRequest('Valid facility not found.');

      const sup = db.raw.prepare('SELECT id FROM suppliers WHERE id = ? AND organization_id = ?').get(body.supplierId, orgId);
      const mat = db.raw.prepare('SELECT id FROM materials WHERE id = ? AND organization_id = ?').get(body.materialId, orgId);
      if (!sup || !mat) throw badRequest('Supplier or material does not exist in organization.');

      const id = `PO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const total = Math.round(body.quantity * body.unitPrice * 100) / 100;
      const orderDate = new Date().toISOString().slice(0, 10);

      db.transaction(() => {
        db.raw
          .prepare(
            `INSERT INTO purchase_orders (
               id, organization_id, facility_id, supplier_id, material_id,
               po_number, quantity, unit, unit_price_usd, total_value_usd,
               status, order_date, expected_delivery_date, revised_delivery_date,
               carrier, tracking_number, source_system
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'csv_manual')`
          )
          .run(
            id, orgId, facility.id, body.supplierId, body.materialId,
            body.poNumber, body.quantity, body.unit, body.unitPrice, total,
            body.status, orderDate, body.expectedDeliveryDate, body.revisedDeliveryDate ?? body.expectedDeliveryDate,
            body.carrier ?? null, body.trackingNumber ?? null
          );

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'purchase_order.created',
          entityType: 'purchase_order',
          entityId: id,
          afterState: { poNumber: body.poNumber, total },
          requestId: req.id,
        });
      });

      recalculateOrganization(db, orgId, { events, emitAlerts: true });
      events.publish(orgId, 'po.updated', { purchaseOrderId: id, poNumber: body.poNumber });
      reply.code(201);
      return { id, poNumber: body.poNumber, totalValue: total };
    }
  );

  app.patch(
    '/api/v1/purchase-orders/:id',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = patchPOSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      const existing = db.raw
        .prepare('SELECT * FROM purchase_orders WHERE (id = ? OR po_number = ?) AND organization_id = ?')
        .get(id, id, orgId) as Record<string, unknown> | undefined;
      if (!existing) throw notFound('Purchase order not found.');

      const nextProgress = body.status === 'received' ? 100 : (body.deliveryProgress ?? (existing.delivery_progress as number));

      db.transaction(() => {
        db.raw
          .prepare(
            `UPDATE purchase_orders
             SET revised_delivery_date = ?, status = ?, delivery_progress = ?,
                 carrier = ?, tracking_number = ?, delay_reason = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            body.revisedDeliveryDate ?? (existing.revised_delivery_date as string),
            body.status ?? (existing.status as string),
            nextProgress,
            body.carrier ?? (existing.carrier as string | null),
            body.trackingNumber ?? (existing.tracking_number as string | null),
            body.delayReason === undefined ? (existing.delay_reason as string | null) : body.delayReason,
            existing.id as string
          );

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'purchase_order.updated',
          entityType: 'purchase_order',
          entityId: existing.id as string,
          beforeState: { status: existing.status, revisedDeliveryDate: existing.revised_delivery_date },
          afterState: body,
          requestId: req.id,
        });
      });

      recalculateOrganization(db, orgId, { events, emitAlerts: true });
      events.publish(orgId, 'po.updated', {
        purchaseOrderId: existing.id,
        poNumber: existing.po_number,
        status: body.status ?? existing.status,
      });

      const updated = db.raw
        .prepare(
          `SELECT po.*, s.name AS supplier_name, m.name AS item_name,
                  COALESCE(m.external_code, m.sku) AS item_code, m.sku, m.category,
                  f.name AS facility_name
           FROM purchase_orders po
           JOIN suppliers s ON s.id = po.supplier_id
           JOIN materials m ON m.id = po.material_id
           JOIN facilities f ON f.id = po.facility_id
           WHERE po.id = ?`
        )
        .get(existing.id as string) as Record<string, unknown>;

      return formatPO(updated);
    }
  );

  app.post(
    '/api/v1/purchase-orders/:id/events',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = createEventSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      const po = db.raw
        .prepare('SELECT id, po_number, delivery_progress, revised_delivery_date FROM purchase_orders WHERE (id = ? OR po_number = ?) AND organization_id = ?')
        .get(id, id, orgId) as { id: string; po_number: string; delivery_progress: number; revised_delivery_date: string } | undefined;
      if (!po) throw notFound('Purchase order not found.');

      const eventId = `evt-${crypto.randomUUID().slice(0, 8)}`;
      db.transaction(() => {
        db.raw
          .prepare(
            `INSERT INTO po_shipment_events (id, purchase_order_id, event_type, location, progress_pct, eta_revision, note)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(eventId, po.id, body.eventType, body.location ?? null, body.progressPct ?? null, body.etaRevision ?? null, body.note ?? null);

        if (body.progressPct !== undefined || body.etaRevision) {
          db.raw
            .prepare(
              `UPDATE purchase_orders
               SET delivery_progress = ?, revised_delivery_date = ?, updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(body.progressPct ?? po.delivery_progress, body.etaRevision ?? po.revised_delivery_date, po.id);
        }
      });

      recalculateOrganization(db, orgId, { events, emitAlerts: true });
      events.publish(orgId, 'po.updated', { purchaseOrderId: po.id, poNumber: po.po_number, eventType: body.eventType });
      reply.code(201);
      return { id: eventId, purchaseOrderId: po.id };
    }
  );
}
