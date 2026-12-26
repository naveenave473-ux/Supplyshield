import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS organizations (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           TEXT NOT NULL UNIQUE,
  full_name       TEXT NOT NULL,
  title           TEXT,
  role            TEXT NOT NULL DEFAULT 'analyst' CHECK (role IN ('admin','buyer','analyst','viewer')),
  password_hash   TEXT,
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS facilities (
  id                        TEXT PRIMARY KEY,
  organization_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                      TEXT NOT NULL,
  name                      TEXT NOT NULL,
  city                      TEXT NOT NULL,
  country                   TEXT NOT NULL,
  timezone                  TEXT NOT NULL DEFAULT 'America/Detroit',
  downtime_cost_per_day_usd REAL NOT NULL DEFAULT 50000,
  is_primary                INTEGER NOT NULL DEFAULT 0,
  UNIQUE (organization_id, code)
);

CREATE TABLE IF NOT EXISTS production_lines (
  id                        TEXT PRIMARY KEY,
  facility_id               TEXT NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  name                      TEXT NOT NULL,
  daily_revenue_at_risk_usd REAL NOT NULL DEFAULT 0,
  is_active                 INTEGER NOT NULL DEFAULT 1,
  UNIQUE (facility_id, name)
);

CREATE TABLE IF NOT EXISTS workspace_settings (
  organization_id          TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  company_name             TEXT NOT NULL,
  primary_facility_name    TEXT NOT NULL,
  primary_erp_provider     TEXT NOT NULL DEFAULT 'sap_s4hana',
  critical_days_threshold  REAL NOT NULL DEFAULT 7,
  warning_days_threshold   REAL NOT NULL DEFAULT 14,
  po_delay_alert_hours     INTEGER NOT NULL DEFAULT 48,
  sla_on_time_target_pct   REAL NOT NULL DEFAULT 95,
  notify_critical_shortage INTEGER NOT NULL DEFAULT 1,
  notify_po_delay          INTEGER NOT NULL DEFAULT 1,
  notify_daily_digest      INTEGER NOT NULL DEFAULT 0,
  digest_time_local        TEXT NOT NULL DEFAULT '07:00',
  ui_theme_default         TEXT NOT NULL DEFAULT 'dark',
  ui_ambient_glow          INTEGER NOT NULL DEFAULT 1,
  ui_micro_animations      INTEGER NOT NULL DEFAULT 1,
  updated_at               TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS suppliers (
  id                         TEXT PRIMARY KEY,
  organization_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                       TEXT NOT NULL,
  name                       TEXT NOT NULL,
  tier                       INTEGER NOT NULL CHECK (tier IN (1, 2, 3)),
  category                   TEXT NOT NULL,
  on_time_delivery_rate      REAL NOT NULL DEFAULT 100,
  quality_score              REAL NOT NULL DEFAULT 100,
  risk_level                 TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low','medium','high','critical')),
  risk_score                 INTEGER NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  lead_time_days             INTEGER NOT NULL CHECK (lead_time_days >= 0),
  total_spend_usd            REAL NOT NULL DEFAULT 0,
  location                   TEXT NOT NULL,
  country                    TEXT NOT NULL,
  contact_name               TEXT NOT NULL,
  contact_email              TEXT NOT NULL,
  capacity_utilization       REAL NOT NULL DEFAULT 0 CHECK (capacity_utilization BETWEEN 0 AND 100),
  financial_stability_rating TEXT NOT NULL,
  geopolitical_risk          TEXT NOT NULL DEFAULT 'low' CHECK (geopolitical_risk IN ('low','medium','high')),
  is_alternate_only          INTEGER NOT NULL DEFAULT 0,
  created_at                 TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at                 TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (organization_id, code)
);

CREATE TABLE IF NOT EXISTS materials (
  id                   TEXT PRIMARY KEY,
  organization_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sku                  TEXT NOT NULL,
  external_code        TEXT,
  name                 TEXT NOT NULL,
  category             TEXT NOT NULL,
  unit                 TEXT NOT NULL,
  unit_cost_usd        REAL NOT NULL CHECK (unit_cost_usd >= 0),
  min_required_stock   REAL NOT NULL DEFAULT 0,
  safety_stock         REAL NOT NULL DEFAULT 0,
  current_stock        REAL NOT NULL DEFAULT 0,
  daily_burn_rate      REAL NOT NULL DEFAULT 0,
  days_of_coverage     REAL,
  replenishment_status TEXT NOT NULL DEFAULT 'healthy' CHECK (replenishment_status IN ('in_transit','delayed','shortage','healthy')),
  risk_score           INTEGER NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  lead_time_days       INTEGER NOT NULL DEFAULT 0,
  last_audit_date      TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (organization_id, sku)
);

CREATE TABLE IF NOT EXISTS supplier_materials (
  id                     TEXT PRIMARY KEY,
  supplier_id            TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  material_id            TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  is_primary             INTEGER NOT NULL DEFAULT 0,
  aml_reference          TEXT,
  quoted_unit_price_usd  REAL,
  lead_time_days         INTEGER NOT NULL,
  compatibility_score    REAL NOT NULL DEFAULT 100,
  standby_capacity_label TEXT,
  standby_capacity_units REAL,
  UNIQUE (supplier_id, material_id)
);

CREATE TABLE IF NOT EXISTS material_production_lines (
  material_id        TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  production_line_id TEXT NOT NULL REFERENCES production_lines(id) ON DELETE CASCADE,
  daily_usage        REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (material_id, production_line_id)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id                     TEXT PRIMARY KEY,
  organization_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  facility_id            TEXT NOT NULL REFERENCES facilities(id),
  supplier_id            TEXT NOT NULL REFERENCES suppliers(id),
  material_id            TEXT NOT NULL REFERENCES materials(id),
  po_number              TEXT NOT NULL,
  quantity               REAL NOT NULL CHECK (quantity > 0),
  unit                   TEXT NOT NULL,
  unit_price_usd         REAL NOT NULL CHECK (unit_price_usd >= 0),
  total_value_usd        REAL NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'on_track' CHECK (status IN ('draft','on_track','delayed','critical','received','cancelled')),
  order_date             TEXT NOT NULL,
  expected_delivery_date TEXT NOT NULL,
  revised_delivery_date  TEXT NOT NULL,
  risk_score             INTEGER NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  delivery_progress      INTEGER NOT NULL DEFAULT 0 CHECK (delivery_progress BETWEEN 0 AND 100),
  carrier                TEXT,
  tracking_number        TEXT,
  delay_reason           TEXT,
  source_system          TEXT NOT NULL DEFAULT 'csv_manual',
  external_ref           TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (organization_id, po_number)
);

CREATE TABLE IF NOT EXISTS po_shipment_events (
  id                TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  event_type        TEXT NOT NULL,
  location          TEXT,
  progress_pct      INTEGER CHECK (progress_pct BETWEEN 0 AND 100),
  eta_revision      TEXT,
  note              TEXT,
  occurred_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS daily_risk_metrics (
  id                  TEXT PRIMARY KEY,
  organization_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period_kind         TEXT NOT NULL CHECK (period_kind IN ('month','week','day')),
  period_label        TEXT NOT NULL,
  sort_order          INTEGER NOT NULL,
  on_time_rate_pct    REAL NOT NULL DEFAULT 0,
  delayed_rate_pct    REAL NOT NULL DEFAULT 0,
  avg_risk_score      REAL NOT NULL DEFAULT 0,
  at_risk_items_count INTEGER NOT NULL DEFAULT 0,
  exposure_value_usd  REAL NOT NULL DEFAULT 0,
  mitigated_value_usd REAL NOT NULL DEFAULT 0,
  UNIQUE (organization_id, period_kind, period_label)
);

CREATE TABLE IF NOT EXISTS network_node_layouts (
  facility_id TEXT NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('factory','supplier','material')),
  entity_id   TEXT NOT NULL,
  pos_x       REAL NOT NULL,
  pos_y       REAL NOT NULL,
  pos_z       REAL NOT NULL,
  PRIMARY KEY (facility_id, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS recommendations (
  id                         TEXT PRIMARY KEY,
  organization_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                       TEXT NOT NULL,
  material_id                TEXT NOT NULL REFERENCES materials(id),
  current_supplier_id        TEXT NOT NULL REFERENCES suppliers(id),
  recommended_supplier_id    TEXT NOT NULL REFERENCES suppliers(id),
  title                      TEXT NOT NULL,
  current_supplier_summary   TEXT NOT NULL,
  rationale_json             TEXT NOT NULL DEFAULT '[]',
  impact_score               INTEGER NOT NULL CHECK (impact_score BETWEEN 0 AND 100),
  cost_variance_percent      REAL NOT NULL,
  lead_time_improvement_days INTEGER NOT NULL,
  compatibility_score        REAL NOT NULL,
  capacity_available_label   TEXT NOT NULL,
  status                     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','applied','dismissed')),
  confidence                 INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  potential_savings_usd      REAL NOT NULL,
  converted_po_id            TEXT REFERENCES purchase_orders(id),
  dismiss_reason             TEXT,
  actioned_by_user_id        TEXT REFERENCES users(id),
  actioned_at                TEXT,
  created_at                 TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (organization_id, code)
);

CREATE TABLE IF NOT EXISTS erp_connections (
  id                TEXT PRIMARY KEY,
  organization_id   TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider          TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  base_url          TEXT,
  encrypted_secrets TEXT,
  sync_interval_min INTEGER NOT NULL DEFAULT 60,
  is_enabled        INTEGER NOT NULL DEFAULT 0,
  last_sync_at      TEXT,
  last_sync_status  TEXT,
  last_cursor       TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS import_jobs (
  id                  TEXT PRIMARY KEY,
  organization_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  uploaded_by_user_id TEXT REFERENCES users(id),
  erp_connection_id   TEXT REFERENCES erp_connections(id),
  code                TEXT NOT NULL,
  file_name           TEXT NOT NULL,
  file_size_bytes     INTEGER NOT NULL,
  mime_type           TEXT NOT NULL,
  sha256_checksum     TEXT NOT NULL,
  storage_path        TEXT NOT NULL,
  source_label        TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','validating','staged','committing','success','warning','failed')),
  column_mapping_json TEXT,
  rows_processed      INTEGER NOT NULL DEFAULT 0,
  valid_rows          INTEGER NOT NULL DEFAULT 0,
  warning_rows        INTEGER NOT NULL DEFAULT 0,
  error_rows          INTEGER NOT NULL DEFAULT 0,
  error_summary       TEXT,
  idempotency_key     TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  committed_at        TEXT,
  UNIQUE (organization_id, code)
);

CREATE TABLE IF NOT EXISTS import_job_rows (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  import_job_id   TEXT NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  row_number      INTEGER NOT NULL,
  raw_payload     TEXT NOT NULL,
  parsed_payload  TEXT,
  status          TEXT NOT NULL CHECK (status IN ('valid','warning','error')),
  validation_note TEXT,
  UNIQUE (import_job_id, row_number)
);

CREATE TABLE IF NOT EXISTS communication_templates (
  id              TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  code            TEXT NOT NULL,
  title           TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('expedite','risk_warning','audit_request','allocation_check')),
  subject         TEXT NOT NULL,
  body            TEXT NOT NULL,
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS message_logs (
  id                  TEXT PRIMARY KEY,
  organization_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sent_by_user_id     TEXT REFERENCES users(id),
  supplier_id         TEXT REFERENCES suppliers(id),
  purchase_order_id   TEXT REFERENCES purchase_orders(id),
  template_id         TEXT REFERENCES communication_templates(id),
  code                TEXT NOT NULL,
  recipient_supplier  TEXT NOT NULL,
  recipient_email     TEXT NOT NULL,
  subject             TEXT NOT NULL,
  body                TEXT NOT NULL,
  template_type       TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','queued','sent','delivered','bounced','failed')),
  provider_message_id TEXT,
  error_message       TEXT,
  sent_at             TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (organization_id, code)
);

CREATE TABLE IF NOT EXISTS notifications (
  id              TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL,
  type            TEXT NOT NULL CHECK (type IN ('critical','warning','info','success')),
  link_to         TEXT,
  entity_type     TEXT,
  entity_id       TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (notification_id, user_id)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scope           TEXT NOT NULL,
  idem_key        TEXT NOT NULL,
  response_json   TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (organization_id, scope, idem_key)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_user_id   TEXT REFERENCES users(id),
  action          TEXT NOT NULL,
  entity_type     TEXT NOT NULL,
  entity_id       TEXT,
  before_state    TEXT,
  after_state     TEXT,
  request_id      TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_po_org_status_eta ON purchase_orders (organization_id, status, revised_delivery_date);
CREATE INDEX IF NOT EXISTS idx_po_org_order_date ON purchase_orders (organization_id, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_materials_org_cov ON materials (organization_id, days_of_coverage);
CREATE INDEX IF NOT EXISTS idx_suppliers_org_risk ON suppliers (organization_id, risk_level, tier);
CREATE INDEX IF NOT EXISTS idx_import_rows_status ON import_job_rows (import_job_id, status);
CREATE INDEX IF NOT EXISTS idx_notif_org_created ON notifications (organization_id, created_at DESC);
`;

export class DatabaseClient {
  public readonly raw: DatabaseSync;
  private txDepth = 0;

  constructor(sqlitePath: string) {
    if (sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
    }
    this.raw = new DatabaseSync(sqlitePath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    if (sqlitePath !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL;');
    }
    this.raw.exec('PRAGMA busy_timeout = 5000;');
  }

  migrate(): void {
    this.raw.exec(SQLITE_SCHEMA);
  }

  transaction<T>(fn: () => T): T {
    const isRoot = this.txDepth === 0;
    const spName = `sp_${this.txDepth}`;
    this.raw.exec(isRoot ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${spName}`);
    this.txDepth += 1;
    try {
      const result = fn();
      this.txDepth -= 1;
      this.raw.exec(isRoot ? 'COMMIT' : `RELEASE SAVEPOINT ${spName}`);
      return result;
    } catch (err) {
      this.txDepth -= 1;
      try {
        this.raw.exec(isRoot ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${spName}`);
        if (!isRoot) {
          this.raw.exec(`RELEASE SAVEPOINT ${spName}`);
        }
      } catch {
        // Ignore rollback failure when connection is already aborted
      }
      throw err;
    }
  }

  checkIdempotency<T>(orgId: string, scope: string, key: string | undefined): T | null {
    if (!key) return null;
    const row = this.raw
      .prepare(
        'SELECT response_json FROM idempotency_keys WHERE organization_id = ? AND scope = ? AND idem_key = ?'
      )
      .get(orgId, scope, key) as { response_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.response_json) as T;
  }

  saveIdempotency(orgId: string, scope: string, key: string | undefined, response: unknown): void {
    if (!key) return;
    this.raw
      .prepare(
        'INSERT OR REPLACE INTO idempotency_keys (organization_id, scope, idem_key, response_json) VALUES (?, ?, ?, ?)'
      )
      .run(orgId, scope, key, JSON.stringify(response));
  }

  ping(): boolean {
    const row = this.raw.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  }

  close(): void {
    this.raw.close();
  }
}
