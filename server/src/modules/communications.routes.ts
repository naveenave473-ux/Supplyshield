import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { writeAuditLog } from '../lib/audit.js';
import { notFound } from '../lib/errors.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { renderTemplateText } from '../engine/templateRenderer.js';

const renderSchema = z.object({
  templateId: z.string().min(1),
  supplierId: z.string().optional(),
  purchaseOrderId: z.string().optional(),
});

const sendMessageSchema = z.object({
  supplierId: z.string().optional(),
  purchaseOrderId: z.string().optional(),
  templateId: z.string().optional(),
  recipientEmail: z.string().email().optional(),
  subject: z.string().min(1),
  body: z.string().min(1),
  sendNow: z.boolean().default(true),
});

export function registerCommunicationRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/communications/templates', { preHandler: [authenticate] }, async (req) => {
    const rows = db.raw
      .prepare(
        `SELECT id, code, title, category, subject, body
         FROM communication_templates
         WHERE organization_id = ? OR organization_id IS NULL
         ORDER BY code ASC`
      )
      .all(req.authUser!.orgId);

    return { data: rows };
  });

  app.post('/api/v1/communications/render', { preHandler: [authenticate] }, async (req) => {
    const body = renderSchema.parse(req.body);
    const orgId = req.authUser!.orgId;

    const tmpl = db.raw
      .prepare(
        `SELECT id, title, subject, body FROM communication_templates
         WHERE (id = ? OR code = ?) AND (organization_id = ? OR organization_id IS NULL)`
      )
      .get(body.templateId, body.templateId, orgId) as
      | { id: string; title: string; subject: string; body: string }
      | undefined;
    if (!tmpl) throw notFound('Template not found.');

    const supplier = body.supplierId
      ? (db.raw
          .prepare('SELECT id, name, contact_name, contact_email FROM suppliers WHERE (id = ? OR name = ?) AND organization_id = ?')
          .get(body.supplierId, body.supplierId, orgId) as { id: string; name: string; contact_name: string; contact_email: string } | undefined)
      : (db.raw
          .prepare('SELECT id, name, contact_name, contact_email FROM suppliers WHERE organization_id = ? AND is_alternate_only = 0 ORDER BY risk_score DESC LIMIT 1')
          .get(orgId) as { id: string; name: string; contact_name: string; contact_email: string } | undefined);

    if (!supplier) throw notFound('Supplier not found.');

    const po = body.purchaseOrderId
      ? (db.raw
          .prepare(
            `SELECT po.*, m.name AS item_name, m.sku, m.days_of_coverage, f.name AS facility_name
             FROM purchase_orders po
             JOIN materials m ON m.id = po.material_id
             JOIN facilities f ON f.id = po.facility_id
             WHERE (po.id = ? OR po.po_number = ?) AND po.organization_id = ?`
          )
          .get(body.purchaseOrderId, body.purchaseOrderId, orgId) as Record<string, unknown> | undefined)
      : (db.raw
          .prepare(
            `SELECT po.*, m.name AS item_name, m.sku, m.days_of_coverage, f.name AS facility_name
             FROM purchase_orders po
             JOIN materials m ON m.id = po.material_id
             JOIN facilities f ON f.id = po.facility_id
             WHERE po.organization_id = ? AND po.supplier_id = ?
             ORDER BY po.risk_score DESC LIMIT 1`
          )
          .get(orgId, supplier.id) as Record<string, unknown> | undefined) ??
        (db.raw
          .prepare(
            `SELECT po.*, m.name AS item_name, m.sku, m.days_of_coverage, f.name AS facility_name
             FROM purchase_orders po
             JOIN materials m ON m.id = po.material_id
             JOIN facilities f ON f.id = po.facility_id
             WHERE po.organization_id = ?
             ORDER BY po.risk_score DESC LIMIT 1`
          )
          .get(orgId) as Record<string, unknown> | undefined);

    const vars = {
      SUPPLIER_CONTACT: supplier.contact_name,
      SUPPLIER_NAME: supplier.name,
      PO_NUMBER: String(po?.po_number ?? 'TBD'),
      ITEM_NAME: String(po?.item_name ?? 'Monitored Material'),
      QUANTITY: Number(po?.quantity ?? 0).toLocaleString(),
      UNIT: String(po?.unit ?? 'units'),
      EXPECTED_DATE: String(po?.expected_delivery_date ?? 'TBD'),
      REVISED_DATE: String(po?.revised_delivery_date ?? 'TBD'),
      DESTINATION_FACILITY: String(po?.facility_name ?? 'Detroit Assembly Plant Alpha'),
      DAYS_COVERAGE: po?.days_of_coverage != null ? String(po.days_of_coverage) : 'N/A',
      TOTAL_VALUE: `$${Number(po?.total_value_usd ?? 0).toLocaleString()}`,
      SKU: String(po?.sku ?? 'N/A'),
    };

    return {
      templateId: tmpl.id,
      supplierId: supplier.id,
      recipientEmail: supplier.contact_email,
      purchaseOrderId: po?.id ?? null,
      subject: renderTemplateText(tmpl.subject, vars),
      body: renderTemplateText(tmpl.body, vars),
      variablesUsed: vars,
    };
  });

  app.get('/api/v1/communications/messages', { preHandler: [authenticate] }, async (req) => {
    const rows = db.raw
      .prepare(
        `SELECT id, code, recipient_supplier, recipient_email, subject, body,
                template_type, status, sent_at, created_at
         FROM message_logs WHERE organization_id = ? ORDER BY created_at DESC`
      )
      .all(req.authUser!.orgId) as Array<Record<string, unknown>>;

    return {
      data: rows.map((r) => ({
        id: r.id,
        recipientSupplier: r.recipient_supplier,
        recipientEmail: r.recipient_email,
        subject: r.subject,
        body: r.body,
        templateType: r.template_type,
        timestamp: r.sent_at ?? r.created_at,
        status: r.status,
      })),
    };
  });

  app.post(
    '/api/v1/communications/messages',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req, reply) => {
      const body = sendMessageSchema.parse(req.body);
      const orgId = req.authUser!.orgId;
      const idemKey = req.headers['idempotency-key'] as string | undefined;

      const cached = db.checkIdempotency<Record<string, unknown>>(orgId, 'comm.send', idemKey);
      if (cached) return cached;

      const supplier = body.supplierId
        ? (db.raw
            .prepare('SELECT id, name, contact_email FROM suppliers WHERE id = ? AND organization_id = ?')
            .get(body.supplierId, orgId) as { id: string; name: string; contact_email: string } | undefined)
        : undefined;

      const tmpl = body.templateId
        ? (db.raw
            .prepare('SELECT id, title FROM communication_templates WHERE id = ?')
            .get(body.templateId) as { id: string; title: string } | undefined)
        : undefined;

      const recipientEmail = body.recipientEmail ?? supplier?.contact_email;
      if (!recipientEmail) {
        throw notFound('Recipient email or valid supplierId is required.');
      }

      const id = `MSG-${crypto.randomInt(1000, 9999)}`;
      const status = body.sendNow ? 'sent' : 'draft';
      const nowIso = new Date().toISOString();

      let response: Record<string, unknown> = {};
      db.transaction(() => {
        db.raw
          .prepare(
            `INSERT INTO message_logs (
               id, organization_id, sent_by_user_id, supplier_id, purchase_order_id, template_id,
               code, recipient_supplier, recipient_email, subject, body, template_type, status, sent_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id, orgId, req.authUser!.id, supplier?.id ?? null, body.purchaseOrderId ?? null, tmpl?.id ?? null,
            id, supplier?.name ?? recipientEmail, recipientEmail, body.subject, body.body,
            tmpl?.title ?? 'Custom', status, body.sendNow ? nowIso : null
          );

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: body.sendNow ? 'message.sent' : 'message.draft_saved',
          entityType: 'message_log',
          entityId: id,
          afterState: { recipientEmail, subject: body.subject, provider: env.EMAIL_PROVIDER },
          requestId: req.id,
        });

        response = {
          id,
          recipientSupplier: supplier?.name ?? recipientEmail,
          recipientEmail,
          subject: body.subject,
          status,
          dispatchMode: env.EMAIL_PROVIDER,
          timestamp: nowIso,
        };
        db.saveIdempotency(orgId, 'comm.send', idemKey, response);
      });

      events.publish(orgId, 'message.status_changed', { messageId: id, code: id, status });
      reply.code(201);
      return response;
    }
  );
}
