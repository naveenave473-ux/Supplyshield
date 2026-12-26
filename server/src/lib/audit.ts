import { DatabaseClient } from '../db/database.js';

export interface AuditEntry {
  organizationId: string;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  beforeState?: unknown;
  afterState?: unknown;
  requestId?: string | null;
}

export function writeAuditLog(db: DatabaseClient, entry: AuditEntry): void {
  db.raw
    .prepare(`
      INSERT INTO audit_logs (
        organization_id, actor_user_id, action, entity_type, entity_id,
        before_state, after_state, request_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      entry.organizationId,
      entry.actorUserId ?? null,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.beforeState !== undefined ? JSON.stringify(entry.beforeState) : null,
      entry.afterState !== undefined ? JSON.stringify(entry.afterState) : null,
      entry.requestId ?? null
    );
}
