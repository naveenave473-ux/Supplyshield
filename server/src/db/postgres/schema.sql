-- SupplyShield AI — Production PostgreSQL 16 Schema
-- Mirrors the local SQLite schema in ../database.ts with native PG types & trigram indexes.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE user_role AS ENUM ('admin', 'buyer', 'analyst', 'viewer');
CREATE TYPE risk_level AS ENUM ('low', 'medium', 'high', 'critical');
CREATE TYPE geo_risk_level AS ENUM ('low', 'medium', 'high');
CREATE TYPE po_status AS ENUM ('draft', 'on_track', 'delayed', 'critical', 'received', 'cancelled');
CREATE TYPE replenishment_status AS ENUM ('in_transit', 'delayed', 'shortage', 'healthy');
CREATE TYPE recommendation_status AS ENUM ('active', 'applied', 'dismissed');
CREATE TYPE import_status AS ENUM ('pending', 'validating', 'staged', 'committing', 'success', 'warning', 'failed');
CREATE TYPE import_row_status AS ENUM ('valid', 'warning', 'error');
CREATE TYPE template_category AS ENUM ('expedite', 'risk_warning', 'audit_request', 'allocation_check');
CREATE TYPE message_status AS ENUM ('draft', 'queued', 'sent', 'delivered', 'bounced', 'failed');
CREATE TYPE notification_type AS ENUM ('critical', 'warning', 'info', 'success');
CREATE TYPE erp_provider AS ENUM ('sap_s4hana', 'oracle_netsuite', 'dynamics_365', 'siemens_teamcenter', 'csv_manual');

CREATE TABLE organizations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           TEXT NOT NULL UNIQUE,
  full_name       TEXT NOT NULL,
  title           TEXT,
  role            user_role NOT NULL DEFAULT 'analyst',
  password_hash   TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE facilities (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                      TEXT NOT NULL,
  name                      TEXT NOT NULL,
  city                      TEXT NOT NULL,
  country                   TEXT NOT NULL,
  timezone                  TEXT NOT NULL DEFAULT 'America/Detroit',
  downtime_cost_per_day_usd NUMERIC(14,2) NOT NULL DEFAULT 50000,
  is_primary                BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (organization_id, code)
);

CREATE TABLE production_lines (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id               UUID NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  name                      TEXT NOT NULL,
  daily_revenue_at_risk_usd NUMERIC(14,2) NOT NULL DEFAULT 0,
  is_active                 BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (facility_id, name)
);

CREATE TABLE workspace_settings (
  organization_id          UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  company_name             TEXT NOT NULL,
  primary_facility_name    TEXT NOT NULL,
  primary_erp_provider     erp_provider NOT NULL DEFAULT 'sap_s4hana',
  critical_days_threshold  NUMERIC(6,2) NOT NULL DEFAULT 7.0,
  warning_days_threshold   NUMERIC(6,2) NOT NULL DEFAULT 14.0,
  po_delay_alert_hours     INT NOT NULL DEFAULT 48,
  sla_on_time_target_pct   NUMERIC(5,2) NOT NULL DEFAULT 95.0,
  notify_critical_shortage BOOLEAN NOT NULL DEFAULT true,
  notify_po_delay          BOOLEAN NOT NULL DEFAULT true,
  notify_daily_digest      BOOLEAN NOT NULL DEFAULT false,
  digest_time_local        TIME NOT NULL DEFAULT '07:00',
  ui_theme_default         TEXT NOT NULL DEFAULT 'dark',
  ui_ambient_glow          BOOLEAN NOT NULL DEFAULT true,
  ui_micro_animations      BOOLEAN NOT NULL DEFAULT true,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE suppliers (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                       TEXT NOT NULL,
  name                       TEXT NOT NULL,
  tier                       SMALLINT NOT NULL CHECK (tier IN (1, 2, 3)),
  category                   TEXT NOT NULL,
  on_time_delivery_rate      NUMERIC(5,2) NOT NULL DEFAULT 100.0,
  quality_score              NUMERIC(5,2) NOT NULL DEFAULT 100.0,
  risk_level                 risk_level NOT NULL DEFAULT 'low',
  risk_score                 SMALLINT NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  lead_time_days             INT NOT NULL CHECK (lead_time_days >= 0),
  total_spend_usd            NUMERIC(14,2) NOT NULL DEFAULT 0,
  location                   TEXT NOT NULL,
  country                    TEXT NOT NULL,
  contact_name               TEXT NOT NULL,
  contact_email              TEXT NOT NULL,
  capacity_utilization       NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (capacity_utilization BETWEEN 0 AND 100),
  financial_stability_rating TEXT NOT NULL,
  geopolitical_risk          geo_risk_level NOT NULL DEFAULT 'low',
  is_alternate_only          BOOLEAN NOT NULL DEFAULT false,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

CREATE TABLE materials (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sku                  TEXT NOT NULL,
  external_code        TEXT,
  name                 TEXT NOT NULL,
  category             TEXT NOT NULL,
  unit                 TEXT NOT NULL,
  unit_cost_usd        NUMERIC(12,4) NOT NULL CHECK (unit_cost_usd >= 0),
  min_required_stock   NUMERIC(14,2) NOT NULL DEFAULT 0,
  safety_stock         NUMERIC(14,2) NOT NULL DEFAULT 0,
  current_stock        NUMERIC(14,2) NOT NULL DEFAULT 0,
  daily_burn_rate      NUMERIC(14,4) NOT NULL DEFAULT 0,
  days_of_coverage     NUMERIC(8,2),
  replenishment_status replenishment_status NOT NULL DEFAULT 'healthy',
  risk_score           SMALLINT NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  lead_time_days       INT NOT NULL DEFAULT 0,
  last_audit_date      DATE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, sku)
);

CREATE TABLE supplier_materials (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id            UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  material_id            UUID NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  is_primary             BOOLEAN NOT NULL DEFAULT false,
  aml_reference          TEXT,
  quoted_unit_price_usd  NUMERIC(12,4),
  lead_time_days         INT NOT NULL,
  compatibility_score    NUMERIC(5,2) NOT NULL DEFAULT 100.0,
  standby_capacity_label TEXT,
  standby_capacity_units NUMERIC(14,2),
  UNIQUE (supplier_id, material_id)
);

CREATE TABLE material_production_lines (
  material_id        UUID NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  production_line_id UUID NOT NULL REFERENCES production_lines(id) ON DELETE CASCADE,
  daily_usage        NUMERIC(14,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (material_id, production_line_id)
);

CREATE TABLE purchase_orders (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  facility_id            UUID NOT NULL REFERENCES facilities(id),
  supplier_id            UUID NOT NULL REFERENCES suppliers(id),
  material_id            UUID NOT NULL REFERENCES materials(id),
  po_number              TEXT NOT NULL,
  quantity               NUMERIC(14,2) NOT NULL CHECK (quantity > 0),
  unit                   TEXT NOT NULL,
  unit_price_usd         NUMERIC(12,4) NOT NULL CHECK (unit_price_usd >= 0),
  total_value_usd        NUMERIC(14,2) GENERATED ALWAYS AS (quantity * unit_price_usd) STORED,
  status                 po_status NOT NULL DEFAULT 'on_track',
  order_date             DATE NOT NULL,
  expected_delivery_date DATE NOT NULL,
  revised_delivery_date  DATE NOT NULL,
  risk_score             SMALLINT NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  delivery_progress      SMALLINT NOT NULL DEFAULT 0 CHECK (delivery_progress BETWEEN 0 AND 100),
  carrier                TEXT,
  tracking_number        TEXT,
  delay_reason           TEXT,
  source_system          erp_provider NOT NULL DEFAULT 'csv_manual',
  external_ref           TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, po_number)
);

CREATE TABLE po_shipment_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  event_type        TEXT NOT NULL,
  location          TEXT,
  progress_pct      SMALLINT CHECK (progress_pct BETWEEN 0 AND 100),
  eta_revision      DATE,
  note              TEXT,
  occurred_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE daily_risk_metrics (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period_kind         TEXT NOT NULL CHECK (period_kind IN ('month', 'week', 'day')),
  period_label        TEXT NOT NULL,
  sort_order          INT NOT NULL,
  on_time_rate_pct    NUMERIC(5,2) NOT NULL DEFAULT 0,
  delayed_rate_pct    NUMERIC(5,2) NOT NULL DEFAULT 0,
  avg_risk_score      NUMERIC(5,2) NOT NULL DEFAULT 0,
  at_risk_items_count INT NOT NULL DEFAULT 0,
  exposure_value_usd  NUMERIC(14,2) NOT NULL DEFAULT 0,
  mitigated_value_usd NUMERIC(14,2) NOT NULL DEFAULT 0,
  UNIQUE (organization_id, period_kind, period_label)
);

CREATE TABLE network_node_layouts (
  facility_id UUID NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('factory', 'supplier', 'material')),
  entity_id   UUID NOT NULL,
  pos_x       REAL NOT NULL,
  pos_y       REAL NOT NULL,
  pos_z       REAL NOT NULL,
  PRIMARY KEY (facility_id, entity_type, entity_id)
);

CREATE TABLE recommendations (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                       TEXT NOT NULL,
  material_id                UUID NOT NULL REFERENCES materials(id),
  current_supplier_id        UUID NOT NULL REFERENCES suppliers(id),
  recommended_supplier_id    UUID NOT NULL REFERENCES suppliers(id),
  title                      TEXT NOT NULL,
  current_supplier_summary   TEXT NOT NULL,
  rationale                  JSONB NOT NULL DEFAULT '[]',
  impact_score               SMALLINT NOT NULL CHECK (impact_score BETWEEN 0 AND 100),
  cost_variance_percent      NUMERIC(6,2) NOT NULL,
  lead_time_improvement_days INT NOT NULL,
  compatibility_score        NUMERIC(5,2) NOT NULL,
  capacity_available_label   TEXT NOT NULL,
  status                     recommendation_status NOT NULL DEFAULT 'active',
  confidence                 SMALLINT NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  potential_savings_usd      NUMERIC(14,2) NOT NULL,
  converted_po_id            UUID REFERENCES purchase_orders(id),
  dismiss_reason             TEXT,
  actioned_by_user_id        UUID REFERENCES users(id),
  actioned_at                TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

CREATE TABLE erp_connections (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider          erp_provider NOT NULL,
  display_name      TEXT NOT NULL,
  base_url          TEXT,
  encrypted_secrets TEXT,
  sync_interval_min INT NOT NULL DEFAULT 60,
  is_enabled        BOOLEAN NOT NULL DEFAULT false,
  last_sync_at      TIMESTAMPTZ,
  last_sync_status  TEXT,
  last_cursor       TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE import_jobs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  uploaded_by_user_id UUID REFERENCES users(id),
  erp_connection_id   UUID REFERENCES erp_connections(id),
  code                TEXT NOT NULL,
  file_name           TEXT NOT NULL,
  file_size_bytes     BIGINT NOT NULL,
  mime_type           TEXT NOT NULL,
  sha256_checksum     TEXT NOT NULL,
  storage_key         TEXT NOT NULL,
  source_label        TEXT NOT NULL,
  status              import_status NOT NULL DEFAULT 'pending',
  column_mapping      JSONB,
  rows_processed      INT NOT NULL DEFAULT 0,
  valid_rows          INT NOT NULL DEFAULT 0,
  warning_rows        INT NOT NULL DEFAULT 0,
  error_rows          INT NOT NULL DEFAULT 0,
  error_summary       TEXT,
  idempotency_key     TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  committed_at        TIMESTAMPTZ,
  UNIQUE (organization_id, code)
);

CREATE TABLE import_job_rows (
  id              BIGSERIAL PRIMARY KEY,
  import_job_id   UUID NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  row_number      INT NOT NULL,
  raw_payload     JSONB NOT NULL,
  parsed_payload  JSONB,
  status          import_row_status NOT NULL,
  validation_note TEXT,
  UNIQUE (import_job_id, row_number)
);

CREATE TABLE communication_templates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  code            TEXT NOT NULL,
  title           TEXT NOT NULL,
  category        template_category NOT NULL,
  subject         TEXT NOT NULL,
  body            TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE message_logs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sent_by_user_id     UUID REFERENCES users(id),
  supplier_id         UUID REFERENCES suppliers(id),
  purchase_order_id   UUID REFERENCES purchase_orders(id),
  template_id         UUID REFERENCES communication_templates(id),
  code                TEXT NOT NULL,
  recipient_supplier  TEXT NOT NULL,
  recipient_email     TEXT NOT NULL,
  subject             TEXT NOT NULL,
  body                TEXT NOT NULL,
  template_type       TEXT NOT NULL,
  status              message_status NOT NULL DEFAULT 'draft',
  provider_message_id TEXT,
  error_message       TEXT,
  sent_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

CREATE TABLE notifications (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL,
  type            notification_type NOT NULL,
  link_to         TEXT,
  entity_type     TEXT,
  entity_id       UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE notification_reads (
  notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);

CREATE TABLE audit_logs (
  id              BIGSERIAL PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_user_id   UUID REFERENCES users(id),
  action          TEXT NOT NULL,
  entity_type     TEXT NOT NULL,
  entity_id       TEXT,
  before_state    JSONB,
  after_state     JSONB,
  request_id      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_po_org_status_eta ON purchase_orders (organization_id, status, revised_delivery_date);
CREATE INDEX idx_po_org_order_date ON purchase_orders (organization_id, order_date DESC);
CREATE INDEX idx_materials_org_coverage ON materials (organization_id, days_of_coverage);
CREATE INDEX idx_suppliers_org_risk ON suppliers (organization_id, risk_level, tier);
CREATE INDEX idx_import_rows_status ON import_job_rows (import_job_id, status);
CREATE INDEX idx_notifications_org_created ON notifications (organization_id, created_at DESC);
CREATE INDEX idx_po_number_trgm ON purchase_orders USING gin (po_number gin_trgm_ops);
CREATE INDEX idx_materials_sku_trgm ON materials USING gin (sku gin_trgm_ops);
CREATE INDEX idx_materials_name_trgm ON materials USING gin (name gin_trgm_ops);
CREATE INDEX idx_suppliers_name_trgm ON suppliers USING gin (name gin_trgm_ops);
