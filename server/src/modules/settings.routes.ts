import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { encryptSecret } from '../lib/crypto.js';
import { writeAuditLog } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { erpAdapterRegistry, type ErpProvider } from './erp/adapter.js';
import { recalculateOrganization } from '../services/recalculate.js';

const updateSettingsSchema = z.object({
  companyName: z.string().min(2).optional(),
  primaryFacilityName: z.string().min(2).optional(),
  primaryErpProvider: z.enum(['sap_s4hana', 'oracle_netsuite', 'dynamics_365', 'siemens_teamcenter', 'csv_manual']).optional(),
  criticalDaysThreshold: z.number().positive().max(180).optional(),
  warningDaysThreshold: z.number().positive().max(365).optional(),
  poDelayAlertHours: z.number().int().positive().max(720).optional(),
  slaOnTimeTargetPct: z.number().min(50).max(100).optional(),
  notifyCriticalShortage: z.boolean().optional(),
  notifyPoDelay: z.boolean().optional(),
  notifyDailyDigest: z.boolean().optional(),
  uiThemeDefault: z.enum(['dark', 'light']).optional(),
  uiAmbientGlow: z.boolean().optional(),
  uiMicroAnimations: z.boolean().optional(),
});

const patchErpSchema = z.object({
  baseUrl: z.string().url().nullable().optional(),
  isEnabled: z.boolean().optional(),
  syncIntervalMin: z.number().int().min(5).max(1440).optional(),
  secrets: z.record(z.string(), z.string()).optional(),
});

function formatSettings(row: Record<string, unknown>) {
  return {
    companyName: row.company_name,
    primaryFacilityName: row.primary_facility_name,
    primaryErpProvider: row.primary_erp_provider,
    criticalDaysThreshold: row.critical_days_threshold,
    warningDaysThreshold: row.warning_days_threshold,
    poDelayAlertHours: row.po_delay_alert_hours,
    slaOnTimeTargetPct: row.sla_on_time_target_pct,
    notifyCriticalShortage: row.notify_critical_shortage === 1,
    notifyPoDelay: row.notify_po_delay === 1,
    notifyDailyDigest: row.notify_daily_digest === 1,
    digestTimeLocal: row.digest_time_local,
    uiThemeDefault: row.ui_theme_default,
    uiAmbientGlow: row.ui_ambient_glow === 1,
    uiMicroAnimations: row.ui_micro_animations === 1,
    updatedAt: row.updated_at,
  };
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/settings', { preHandler: [authenticate] }, async (req) => {
    const row = db.raw
      .prepare('SELECT * FROM workspace_settings WHERE organization_id = ?')
      .get(req.authUser!.orgId) as Record<string, unknown> | undefined;
    if (!row) throw notFound('Workspace settings not found.');
    return formatSettings(row);
  });

  app.patch(
    '/api/v1/settings',
    { preHandler: [authenticate, requireRole('admin')] },
    async (req) => {
      const body = updateSettingsSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      const current = db.raw
        .prepare('SELECT * FROM workspace_settings WHERE organization_id = ?')
        .get(orgId) as Record<string, unknown> | undefined;
      if (!current) throw notFound('Workspace settings not found.');

      const nextCrit = body.criticalDaysThreshold ?? Number(current.critical_days_threshold);
      const nextWarn = body.warningDaysThreshold ?? Number(current.warning_days_threshold);
      if (nextWarn <= nextCrit) {
        throw badRequest('warningDaysThreshold must be greater than criticalDaysThreshold.');
      }

      db.transaction(() => {
        db.raw
          .prepare(
            `UPDATE workspace_settings
             SET company_name = ?, primary_facility_name = ?, primary_erp_provider = ?,
                 critical_days_threshold = ?, warning_days_threshold = ?,
                 po_delay_alert_hours = ?, sla_on_time_target_pct = ?,
                 notify_critical_shortage = ?, notify_po_delay = ?, notify_daily_digest = ?,
                 ui_theme_default = ?, ui_ambient_glow = ?, ui_micro_animations = ?,
                 updated_at = datetime('now')
             WHERE organization_id = ?`
          )
          .run(
            body.companyName ?? String(current.company_name),
            body.primaryFacilityName ?? String(current.primary_facility_name),
            body.primaryErpProvider ?? String(current.primary_erp_provider),
            nextCrit,
            nextWarn,
            body.poDelayAlertHours ?? Number(current.po_delay_alert_hours),
            body.slaOnTimeTargetPct ?? Number(current.sla_on_time_target_pct),
            body.notifyCriticalShortage === undefined ? Number(current.notify_critical_shortage) : body.notifyCriticalShortage ? 1 : 0,
            body.notifyPoDelay === undefined ? Number(current.notify_po_delay) : body.notifyPoDelay ? 1 : 0,
            body.notifyDailyDigest === undefined ? Number(current.notify_daily_digest) : body.notifyDailyDigest ? 1 : 0,
            body.uiThemeDefault ?? String(current.ui_theme_default),
            body.uiAmbientGlow === undefined ? Number(current.ui_ambient_glow) : body.uiAmbientGlow ? 1 : 0,
            body.uiMicroAnimations === undefined ? Number(current.ui_micro_animations) : body.uiMicroAnimations ? 1 : 0,
            orgId
          );

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'settings.updated',
          entityType: 'workspace_settings',
          entityId: orgId,
          beforeState: formatSettings(current),
          afterState: body,
          requestId: req.id,
        });
      });

      const recalc = recalculateOrganization(db, orgId, { events, emitAlerts: true });
      events.publish(orgId, 'settings.updated', { thresholdsChanged: body.criticalDaysThreshold !== undefined || body.warningDaysThreshold !== undefined });

      const updated = db.raw
        .prepare('SELECT * FROM workspace_settings WHERE organization_id = ?')
        .get(orgId) as Record<string, unknown>;
      return { ...formatSettings(updated), recalculation: recalc };
    }
  );

  app.get('/api/v1/erp-connections', { preHandler: [authenticate, requireRole('admin', 'analyst', 'buyer')] }, async (req) => {
    const rows = db.raw
      .prepare(
        `SELECT id, provider, display_name, base_url, sync_interval_min,
                is_enabled, last_sync_at, last_sync_status,
                CASE WHEN encrypted_secrets IS NOT NULL THEN 1 ELSE 0 END AS has_secrets
         FROM erp_connections WHERE organization_id = ? ORDER BY display_name ASC`
      )
      .all(req.authUser!.orgId) as Array<Record<string, unknown>>;

    return {
      data: rows.map((r) => ({
        id: r.id,
        provider: r.provider,
        displayName: r.display_name,
        baseUrl: r.base_url,
        syncIntervalMin: r.sync_interval_min,
        isEnabled: r.is_enabled === 1,
        hasSecrets: r.has_secrets === 1,
        lastSyncAt: r.last_sync_at,
        lastSyncStatus: r.last_sync_status,
      })),
    };
  });

  app.patch(
    '/api/v1/erp-connections/:id',
    { preHandler: [authenticate, requireRole('admin')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = patchErpSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      const conn = db.raw
        .prepare('SELECT * FROM erp_connections WHERE id = ? AND organization_id = ?')
        .get(id, orgId) as Record<string, unknown> | undefined;
      if (!conn) throw notFound('ERP connection not found.');

      const nextEncrypted = body.secrets
        ? encryptSecret(JSON.stringify(body.secrets), env.ENCRYPTION_KEY)
        : (conn.encrypted_secrets as string | null);

      db.raw
        .prepare(
          `UPDATE erp_connections
           SET base_url = ?, is_enabled = ?, sync_interval_min = ?, encrypted_secrets = ?
           WHERE id = ?`
        )
        .run(
          body.baseUrl === undefined ? (conn.base_url as string | null) : body.baseUrl,
          body.isEnabled === undefined ? (conn.is_enabled as number) : body.isEnabled ? 1 : 0,
          body.syncIntervalMin ?? (conn.sync_interval_min as number),
          nextEncrypted,
          id
        );

      writeAuditLog(db, {
        organizationId: orgId,
        actorUserId: req.authUser!.id,
        action: 'erp.connection_updated',
        entityType: 'erp_connection',
        entityId: id,
        afterState: { isEnabled: body.isEnabled, baseUrl: body.baseUrl, secretsUpdated: !!body.secrets },
        requestId: req.id,
      });

      return { ok: true, id, secretsConfigured: !!nextEncrypted };
    }
  );

  app.post(
    '/api/v1/erp-connections/:id/sync',
    { preHandler: [authenticate, requireRole('admin')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const orgId = req.authUser!.orgId;

      const conn = db.raw
        .prepare('SELECT * FROM erp_connections WHERE id = ? AND organization_id = ?')
        .get(id, orgId) as Record<string, unknown> | undefined;
      if (!conn) throw notFound('ERP connection not found.');

      const adapter = erpAdapterRegistry[conn.provider as ErpProvider];
      if (!adapter) throw badRequest(`No adapter registered for provider "${conn.provider}".`);

      const test = await adapter.testConnection({
        organizationId: orgId,
        connectionId: id,
        baseUrl: (conn.base_url as string | null) ?? null,
        secrets: null,
      });

      const status = test.ok ? 'success' : 'failed';
      const nowIso = new Date().toISOString();
      db.raw
        .prepare('UPDATE erp_connections SET last_sync_at = ?, last_sync_status = ? WHERE id = ?')
        .run(nowIso, status, id);

      events.publish(orgId, 'erp.synced', { connectionId: id, provider: conn.provider, status });
      return { ok: test.ok, status, message: test.message, syncedAt: nowIso };
    }
  );

  app.get('/api/v1/audit-logs', { preHandler: [authenticate, requireRole('admin')] }, async (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query);
    const rows = db.raw
      .prepare(
        `SELECT a.id, a.action, a.entity_type AS entityType, a.entity_id AS entityId,
                a.after_state AS afterState, a.request_id AS requestId, a.created_at AS createdAt,
                u.email AS actorEmail
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         WHERE a.organization_id = ?
         ORDER BY a.id DESC LIMIT ?`
      )
      .all(req.authUser!.orgId, q.limit);

    return { data: rows };
  });
}
