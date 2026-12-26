# SupplyShield AI — Backend Architecture Blueprint

> Production blueprint derived directly from the current Phase 1 frontend (`src/types/index.ts`, `src/data/mockData.ts`, `src/pages/*`, `src/components/layout/*`, and `src/components/3d/SupplyNetworkIntelligence3D.tsx`).

---

## 1. Architecture Overview

Start with a **modular monolith + async worker** rather than microservices. It keeps transactions atomic (e.g., committing an import batch, applying a sourcing recommendation, creating a draft PO, and emitting notifications in one DB transaction), simplifies local dev, and lets compute-heavy pieces (ERP sync, AI scoring, LLM drafting) scale out later via queue workers or a dedicated sidecar.

```mermaid
flowchart LR
    UI["React 18 + Vite Frontend"] -->|HTTPS JSON / REST| API["API Server (Fastify + TypeScript)"]
    UI -.->|SSE or WebSocket| RT["Realtime Stream Hub"]

    API --> AUTH["AuthN / AuthZ (JWT + RBAC + Tenant Scope)"]
    API --> PG["PostgreSQL 16 (System of Record)"]
    API --> REDIS["Redis 7 (Cache + Pub/Sub + BullMQ)"]
    API --> S3["S3 / MinIO (Import Files & Exports)"]

    REDIS --> WORKER["Background Worker (BullMQ)"]
    WORKER --> PG
    WORKER --> S3
    WORKER --> RISK["Risk & Scoring Engine (Deterministic)"]
    WORKER --> AI["AI Rationale & Draft Adapter (Optional LLM)"]
    WORKER --> EMAIL["Email Provider (SES / Resend / SMTP)"]
    WORKER --> ERP["ERP / PLM Connectors (SAP, NetSuite, D365, Teamcenter)"]
    WORKER -.->|Publish Events| REDIS
    REDIS -.->|Fan-out| RT
```

### Design Principles
- **Single source of truth:** KPIs, sidebar badges, chart series, global search, and the 3D digital twin graph are all computed from the same PostgreSQL tables (replacing the separate static arrays currently in `mockData.ts` and `SupplyNetworkIntelligence3D.tsx`).
- **Deterministic math, AI-assisted narrative:** Coverage days, risk scores, SLA on-time rates, and financial exposure are calculated strictly with transparent, auditable formulas. Any LLM integration only drafts supplier messages or summarizes grounded rationale JSON — never inventing stock levels or auto-executing purchase orders.
- **Human-in-the-loop actions:** Applying a recommendation creates a **staged draft PO / allocation change** and writes an audit record; releasing an external PO or sending an email requires explicit user action.
- **Tenant-ready from day one:** Every domain table carries `organization_id` (and `facility_id` where relevant) so multi-tenant isolation is built in without rework.

---

## 2. Recommended Tech Stack

| Layer | Recommended Choice | Why It Fits This Repo | Alternatives |
| --- | --- | --- | --- |
| **API Runtime & Framework** | **Node.js 22 LTS + TypeScript + Fastify** | Shares TypeScript DTOs & Zod schemas directly with the Vite/React frontend; very low overhead; native OpenAPI generation & fast JSON serialization | **NestJS** (if team wants strict DI/module boilerplate) or **FastAPI (Python)** (if team is Python/ML-first and wants pandas/OR-Tools in-process) |
| **Validation & Contracts** | **Zod** + `@fastify/swagger` (OpenAPI 3.1) | Single schema drives request validation, response typing, and generated frontend API client | TypeBox, or Pydantic (FastAPI) |
| **Primary Database** | **PostgreSQL 16** | Strong relational integrity across POs, suppliers, materials, BOM lines, AVL alternates, imports, and audit logs; JSONB for rationale/mappings | Add **TimescaleDB** extension only if telemetry/snapshot volume grows past tens of millions of rows |
| **ORM & Migrations** | **Drizzle ORM** (or **Prisma**) | Typed SQL-first queries, clean aggregation for charts, zero magic around transactions | Kysely, SQLAlchemy + Alembic (Python) |
| **Cache, Pub/Sub & Queue** | **Redis 7 + BullMQ** | Reliable async processing for CSV/XLSX parsing, ERP polling, risk recalculation, outbound emails, and daily executive digests | Temporal (if complex multi-step ERP sagas are needed later) |
| **Object Storage** | **S3-compatible** (AWS S3 / Cloudflare R2 / MinIO locally) | Keeps raw `.csv`/`.xlsx`/`.json` uploads (up to 50 MB as noted in `DataImportsPage.tsx`) out of PostgreSQL | Azure Blob / GCS |
| **Realtime** | **SSE** (`GET /api/v1/events/stream`) | One-way server→client pushes (notifications, import progress, telemetry refresh, risk alerts) work cleanly through standard HTTP proxies with auto-reconnect | WebSocket if bidirectional collaboration is added later |
| **Email Dispatch** | **Resend / AWS SES / SendGrid** + SMTP fallback | Webhook callbacks for `delivered`/`bounced`/`failed` message logs | Self-hosted SMTP relay for air-gapped enterprise plants |
| **Auth** | **OIDC / OAuth2 (JWT access + rotating HttpOnly refresh token)** | Supports enterprise SSO (Okta / Entra ID) later while working cleanly with email/password or dev seed users locally | Auth0 / Clerk / Keycloak |
| **Observability** | **Pino** (logs) + **OpenTelemetry** + **Prometheus** | Structured request IDs, queue latency, ERP connector health, and risk-job error tracking | Datadog / Grafana Cloud |

---

## 3. Repository & Module Structure

Recommended layout as a workspace monorepo (keeps existing frontend untouched at first while adding `server/` and `packages/contracts/`):

```text
SUPPLYSHIELD AI/
├── src/                          # Existing React 18 + Vite frontend
├── packages/
│   └── contracts/                # Shared Zod schemas, enums, DTO types, OpenAPI output
├── server/
│   ├── src/
│   │   ├── app.ts                # Fastify bootstrap, plugins, error handler, routes
│   │   ├── server.ts             # HTTP entrypoint & graceful shutdown
│   │   ├── worker.ts             # BullMQ worker entrypoint (imports, risk, ERP, email)
│   │   ├── config/               # Env validation (Zod), DB, Redis, S3 clients
│   │   ├── middleware/           # AuthN, RBAC, tenant scoping, rate limit, request ID
│   │   ├── db/
│   │   │   ├── schema/           # Table definitions per domain
│   │   │   ├── migrations/       # SQL migrations (forward-only)
│   │   │   └── seed.ts           # Deterministic seed matching mockData + 3D topology
│   │   ├── modules/
│   │   │   ├── auth/             # Login, refresh, logout, /me
│   │   │   ├── overview/         # KPIs, 4 chart aggregations, sparkline
│   │   │   ├── network/          # 3D digital twin graph builder & layout overrides
│   │   │   ├── purchase-orders/  # PO CRUD, status transitions, carrier events
│   │   │   ├── materials/        # Inventory risks, coverage math, projections, stock adj
│   │   │   ├── suppliers/        # Scorecards, AVL links, metrics
│   │   │   ├── recommendations/  # Mitigation scan, ranking, apply (draft PO), dismiss
│   │   │   ├── imports/          # Upload, streaming parser, validation, preview, commit
│   │   │   ├── communications/   # Templates, variable renderer, dispatch, webhooks
│   │   │   ├── notifications/    # Alerts feed, mark read, SSE fan-out
│   │   │   ├── search/           # Unified Ctrl+K search endpoint
│   │   │   ├── settings/         # Org/facility profile, thresholds, alert toggles
│   │   │   ├── erp/              # Connector registry, adapter interface, sync triggers
│   │   │   └── audit/            # Immutable audit log writer & query
│   │   ├── engine/
│   │   │   ├── riskScoring.ts    # Deterministic risk, coverage, exposure formulas
│   │   │   ├── forecasting.ts    # 30-day inventory depletion vs demand simulator
│   │   │   ├── mitigation.ts     # Alternate supplier scorer & ranking engine
│   │   │   └── llmAdapter.ts     # Optional provider-agnostic rationale/draft enhancer
│   │   └── jobs/                 # BullMQ processors (import, riskRecalc, erpSync, email, digest)
│   ├── test/                     # Unit, integration (Testcontainers), contract tests
│   └── Dockerfile
├── docker-compose.yml            # Local Postgres 16 + Redis 7 + MinIO + Mailpit
└── BACKEND_BLUEPRINT.md
```

---

## 4. Canonical Database Schema (PostgreSQL 16)

### Entity Relationship Diagram

```mermaid
erDiagram
    ORGANIZATIONS ||--o{ USERS : has
    ORGANIZATIONS ||--o{ FACILITIES : owns
    ORGANIZATIONS ||--|| WORKSPACE_SETTINGS : configures
    ORGANIZATIONS ||--o{ ERP_CONNECTIONS : connects
    ORGANIZATIONS ||--o{ SUPPLIERS : tracks
    ORGANIZATIONS ||--o{ MATERIALS : catalogs
    ORGANIZATIONS ||--o{ IMPORT_JOBS : ingests

    FACILITIES ||--o{ PRODUCTION_LINES : contains
    FACILITIES ||--o{ PURCHASE_ORDERS : receives
    FACILITIES ||--o{ INVENTORY_SNAPSHOTS : stores
    FACILITIES ||--o{ NETWORK_NODE_LAYOUTS : positions

    SUPPLIERS ||--o{ SUPPLIER_MATERIALS : supplies
    MATERIALS ||--o{ SUPPLIER_MATERIALS : sourced_by
    MATERIALS ||--o{ MATERIAL_PRODUCTION_LINES : feeds
    PRODUCTION_LINES ||--o{ MATERIAL_PRODUCTION_LINES : consumes

    SUPPLIERS ||--o{ PURCHASE_ORDERS : fulfills
    MATERIALS ||--o{ PURCHASE_ORDERS : ordered_as
    PURCHASE_ORDERS ||--o{ PO_SHIPMENT_EVENTS : tracks

    MATERIALS ||--o{ RECOMMENDATIONS : targets
    SUPPLIERS ||--o{ RECOMMENDATIONS : proposes
    MATERIALS ||--o{ INVENTORY_SNAPSHOTS : measured_in

    IMPORT_JOBS ||--o{ IMPORT_JOB_ROWS : stages
    COMMUNICATION_TEMPLATES ||--o{ MESSAGE_LOGS : formats
    SUPPLIERS ||--o{ MESSAGE_LOGS : receives
    USERS ||--o{ NOTIFICATION_READS : acknowledges
    NOTIFICATIONS ||--o{ NOTIFICATION_READS : read_by
```

### Core Enums

```sql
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
```

### Table Definitions

```sql
-- 1. Identity & Workspace
CREATE TABLE organizations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,                          -- e.g. 'Nexus Dynamics Advanced Manufacturing'
  slug            TEXT NOT NULL UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           TEXT NOT NULL UNIQUE,                   -- e.g. 'elena.rostova@supplyshield.io'
  full_name       TEXT NOT NULL,
  title           TEXT,                                   -- e.g. 'VP Procurement'
  role            user_role NOT NULL DEFAULT 'analyst',
  password_hash   TEXT,                                   -- NULL if SSO-only
  sso_subject     TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash      TEXT NOT NULL UNIQUE,
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE facilities (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code            TEXT NOT NULL,                          -- e.g. 'DET-ALPHA'
  name            TEXT NOT NULL,                          -- e.g. 'Detroit Assembly Plant Alpha'
  city            TEXT NOT NULL,
  country         TEXT NOT NULL,
  timezone        TEXT NOT NULL DEFAULT 'America/Detroit',
  downtime_cost_per_day_usd NUMERIC(14,2) NOT NULL DEFAULT 50000,
  is_primary      BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (organization_id, code)
);

CREATE TABLE production_lines (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id     UUID NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,                          -- e.g. 'Line 1 (Robotics Core)'
  daily_revenue_at_risk_usd NUMERIC(14,2) NOT NULL DEFAULT 0,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (facility_id, name)
);

CREATE TABLE workspace_settings (
  organization_id            UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  primary_erp_provider       erp_provider NOT NULL DEFAULT 'sap_s4hana',
  critical_days_threshold    NUMERIC(6,2) NOT NULL DEFAULT 7.0,
  warning_days_threshold     NUMERIC(6,2) NOT NULL DEFAULT 14.0,
  po_delay_alert_hours       INT NOT NULL DEFAULT 48,
  sla_on_time_target_pct     NUMERIC(5,2) NOT NULL DEFAULT 95.0,
  notify_critical_shortage   BOOLEAN NOT NULL DEFAULT true,
  notify_po_delay            BOOLEAN NOT NULL DEFAULT true,
  notify_daily_digest        BOOLEAN NOT NULL DEFAULT false,
  digest_time_local          TIME NOT NULL DEFAULT '07:00',
  ui_theme_default           TEXT NOT NULL DEFAULT 'dark',
  ui_ambient_glow            BOOLEAN NOT NULL DEFAULT true,
  ui_micro_animations        BOOLEAN NOT NULL DEFAULT true,
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Suppliers, Materials & Approved Vendor List (AVL)
CREATE TABLE suppliers (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                       TEXT NOT NULL,               -- e.g. 'KYOTO-JP'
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
  financial_stability_rating TEXT NOT NULL,               -- e.g. 'AAA', 'A-', 'BBB+'
  geopolitical_risk          geo_risk_level NOT NULL DEFAULT 'low',
  is_alternate_only          BOOLEAN NOT NULL DEFAULT false, -- true for standby AVL candidates like Alps Alpine
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

CREATE TABLE materials (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sku                   TEXT NOT NULL,                    -- e.g. 'MCU-STM32-H743'
  external_code         TEXT,                             -- e.g. 'MAT-3301'
  name                  TEXT NOT NULL,
  category              TEXT NOT NULL,
  unit                  TEXT NOT NULL,                    -- 'pcs', 'kg', 'units', 'sq.ft'
  unit_cost_usd         NUMERIC(12,4) NOT NULL CHECK (unit_cost_usd >= 0),
  min_required_stock    NUMERIC(14,2) NOT NULL DEFAULT 0,
  safety_stock          NUMERIC(14,2) NOT NULL DEFAULT 0,
  current_stock         NUMERIC(14,2) NOT NULL DEFAULT 0,
  daily_burn_rate       NUMERIC(14,4) NOT NULL DEFAULT 0,
  days_of_coverage      NUMERIC(8,2),                     -- computed: current_stock / daily_burn_rate
  replenishment_status  replenishment_status NOT NULL DEFAULT 'healthy',
  risk_score            SMALLINT NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  last_audit_date       DATE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, sku)
);

CREATE TABLE supplier_materials (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id              UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  material_id              UUID NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  is_primary               BOOLEAN NOT NULL DEFAULT false,
  aml_reference            TEXT,                          -- e.g. 'AML #7701'
  quoted_unit_price_usd    NUMERIC(12,4),
  lead_time_days           INT NOT NULL,
  compatibility_score      NUMERIC(5,2) NOT NULL DEFAULT 100.0,
  standby_capacity_label   TEXT,                          -- e.g. '14,000 units on standby'
  standby_capacity_units   NUMERIC(14,2),
  UNIQUE (supplier_id, material_id)
);

CREATE TABLE material_production_lines (
  material_id        UUID NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  production_line_id UUID NOT NULL REFERENCES production_lines(id) ON DELETE CASCADE,
  daily_usage        NUMERIC(14,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (material_id, production_line_id)
);

-- 3. Purchase Orders & Logistics Telemetry
CREATE TABLE purchase_orders (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  facility_id             UUID NOT NULL REFERENCES facilities(id),
  supplier_id             UUID NOT NULL REFERENCES suppliers(id),
  material_id             UUID NOT NULL REFERENCES materials(id),
  po_number               TEXT NOT NULL,                  -- e.g. 'PO-2026-98214'
  quantity                NUMERIC(14,2) NOT NULL CHECK (quantity > 0),
  unit                    TEXT NOT NULL,
  unit_price_usd          NUMERIC(12,4) NOT NULL CHECK (unit_price_usd >= 0),
  total_value_usd         NUMERIC(14,2) GENERATED ALWAYS AS (quantity * unit_price_usd) STORED,
  status                  po_status NOT NULL DEFAULT 'on_track',
  order_date              DATE NOT NULL,
  expected_delivery_date  DATE NOT NULL,
  revised_delivery_date   DATE NOT NULL,
  risk_score              SMALLINT NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  delivery_progress       SMALLINT NOT NULL DEFAULT 0 CHECK (delivery_progress BETWEEN 0 AND 100),
  carrier                 TEXT,
  tracking_number         TEXT,
  delay_reason            TEXT,
  source_system           erp_provider NOT NULL DEFAULT 'csv_manual',
  external_ref            TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, po_number)
);

CREATE TABLE po_shipment_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  event_type        TEXT NOT NULL,                        -- 'dispatched', 'customs_hold', 'port_delay', 'delivered'
  location          TEXT,
  progress_pct      SMALLINT CHECK (progress_pct BETWEEN 0 AND 100),
  eta_revision      DATE,
  note              TEXT,
  occurred_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Time-Series Snapshots (Feeds Overview Charts & Risk History)
CREATE TABLE inventory_snapshots (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  facility_id       UUID NOT NULL REFERENCES facilities(id),
  material_id       UUID NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  captured_on       DATE NOT NULL,
  on_hand_stock     NUMERIC(14,2) NOT NULL,
  daily_burn_rate   NUMERIC(14,4) NOT NULL,
  safety_threshold  NUMERIC(14,2) NOT NULL,
  UNIQUE (facility_id, material_id, captured_on)
);

CREATE TABLE daily_risk_metrics (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  facility_id            UUID REFERENCES facilities(id),
  metric_date            DATE NOT NULL,
  on_time_rate_pct       NUMERIC(5,2) NOT NULL,
  delayed_rate_pct       NUMERIC(5,2) NOT NULL,
  avg_risk_score         NUMERIC(5,2) NOT NULL,
  at_risk_items_count    INT NOT NULL,
  exposure_value_usd     NUMERIC(14,2) NOT NULL,
  mitigated_value_usd    NUMERIC(14,2) NOT NULL DEFAULT 0,
  UNIQUE (organization_id, facility_id, metric_date)
);

-- 5. Optional 3D Digital Twin Layout Overrides
CREATE TABLE network_node_layouts (
  facility_id   UUID NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  entity_type   TEXT NOT NULL CHECK (entity_type IN ('factory', 'supplier', 'material')),
  entity_id     UUID NOT NULL,
  pos_x         REAL NOT NULL,
  pos_y         REAL NOT NULL,
  pos_z         REAL NOT NULL,
  PRIMARY KEY (facility_id, entity_type, entity_id)
);

-- 6. AI Recommendations & Mitigation Plans
CREATE TABLE recommendations (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                       TEXT NOT NULL,               -- e.g. 'REC-001'
  material_id                UUID NOT NULL REFERENCES materials(id),
  current_supplier_id        UUID NOT NULL REFERENCES suppliers(id),
  recommended_supplier_id    UUID NOT NULL REFERENCES suppliers(id),
  title                      TEXT NOT NULL,
  current_supplier_summary   TEXT NOT NULL,
  rationale                  JSONB NOT NULL DEFAULT '[]', -- array of verified explanation strings
  impact_score               SMALLINT NOT NULL CHECK (impact_score BETWEEN 0 AND 100),
  cost_variance_percent      NUMERIC(6,2) NOT NULL,
  lead_time_improvement_days INT NOT NULL,
  compatibility_score        NUMERIC(5,2) NOT NULL,
  capacity_available_label   TEXT NOT NULL,
  status                     recommendation_status NOT NULL DEFAULT 'active',
  confidence                 SMALLINT NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  potential_savings_usd      NUMERIC(14,2) NOT NULL,
  converted_po_id            UUID REFERENCES purchase_orders(id),
  actioned_by_user_id        UUID REFERENCES users(id),
  actioned_at                TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

-- 7. Data Imports & ERP Connectors
CREATE TABLE erp_connections (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider             erp_provider NOT NULL,
  display_name         TEXT NOT NULL,
  base_url             TEXT,
  encrypted_secrets    BYTEA,                             -- KMS envelope-encrypted credentials
  sync_interval_min    INT NOT NULL DEFAULT 60,
  is_enabled           BOOLEAN NOT NULL DEFAULT false,
  last_sync_at         TIMESTAMPTZ,
  last_sync_status     TEXT,
  last_cursor          TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE import_jobs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  uploaded_by_user_id  UUID REFERENCES users(id),
  erp_connection_id    UUID REFERENCES erp_connections(id),
  code                 TEXT NOT NULL,                     -- e.g. 'IMP-2026-1082'
  file_name            TEXT NOT NULL,
  file_size_bytes      BIGINT NOT NULL,
  mime_type            TEXT NOT NULL,
  sha256_checksum      TEXT NOT NULL,                     -- prevents duplicate re-ingestion
  storage_key          TEXT NOT NULL,                     -- S3 key
  source_label         TEXT NOT NULL,                     -- e.g. 'SAP S/4HANA ERP Connector'
  status               import_status NOT NULL DEFAULT 'pending',
  column_mapping       JSONB,
  rows_processed       INT NOT NULL DEFAULT 0,
  valid_rows           INT NOT NULL DEFAULT 0,
  warning_rows         INT NOT NULL DEFAULT 0,
  error_rows           INT NOT NULL DEFAULT 0,
  error_summary        TEXT,
  idempotency_key      TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  committed_at         TIMESTAMPTZ,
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

-- 8. Communications & Notifications
CREATE TABLE communication_templates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE, -- NULL = global default template
  code            TEXT NOT NULL,                          -- e.g. 'TMPL-01'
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
  code                TEXT NOT NULL,                      -- e.g. 'MSG-8821'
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
  link_to         TEXT,                                   -- e.g. '/purchase-orders'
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

-- 9. Audit Log (Append-Only)
CREATE TABLE audit_logs (
  id              BIGSERIAL PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_user_id   UUID REFERENCES users(id),
  action          TEXT NOT NULL,                          -- e.g. 'recommendation.applied', 'import.committed'
  entity_type     TEXT NOT NULL,
  entity_id       TEXT,
  before_state    JSONB,
  after_state     JSONB,
  ip_address      INET,
  request_id      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### Key Indexes
- `purchase_orders (organization_id, status, revised_delivery_date)` — fast dashboard, status tabs, sorting.
- `purchase_orders (organization_id, order_date DESC)` — default sort in `PurchaseOrdersPage.tsx`.
- `materials (organization_id, days_of_coverage)` — severity bucket queries (`< 7`, `7–14`, `> 14`).
- `suppliers (organization_id, risk_level, tier)` — supplier filters & watchlist.
- `import_job_rows (import_job_id, status)` — fast error/warning preview filtering.
- `notifications (organization_id, created_at DESC)` — alert popover.
- Trigram GIN indexes (`pg_trgm`) on `purchase_orders.po_number`, `materials.sku`, `materials.name`, `suppliers.name`, `suppliers.location` for `Ctrl+K` search.

---

## 5. REST API Contract (`/api/v1`)

### Conventions
- **Envelope (lists):** `{ "data": [...], "meta": { "page": 1, "pageSize": 20, "total": 142, "totalPages": 8 } }`
- **Envelope (errors):** `{ "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [...], "requestId": "..." } }`
- **Pagination & sorting:** `?page=1&pageSize=5&sortBy=orderDate&sortDir=desc&search=...` (allow-list `sortBy` columns per route!).
- **Idempotency:** Accept `Idempotency-Key` header on `POST /imports/:id/commit`, `POST /recommendations/:id/apply`, and `POST /communications/messages/:id/send`.
- **Naming:** Return camelCase JSON matching `src/types/index.ts` so frontend migration is minimal.

### Endpoint Inventory

| Domain | Method & Path | Purpose / Frontend Screen | Auth Role |
| --- | --- | --- | --- |
| **Health** | `GET /health`, `GET /ready` | Liveness & DB/Redis/S3 readiness checks | Public |
| **Auth** | `POST /api/v1/auth/login` | Issue JWT access token + HttpOnly refresh cookie | Public |
| | `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout` | Rotate / revoke session | Session |
| | `GET /api/v1/auth/me` | Current user profile & facility context (`Header.tsx`) | Any |
| **Overview** | `GET /api/v1/overview/summary` | 4 KPI cards, hero stat counts, active AI banner, sidebar badge counts, radar integrity | Any |
| | `GET /api/v1/overview/charts` | Combined or separate series for all 4 Overview charts + 7-day risk sparkline (`?range=6m\|30d\|5w`) | Any |
| | `POST /api/v1/overview/refresh` | Enqueue live telemetry recalculation (`Refresh Telemetry` button) | Analyst+ |
| **3D Network** | `GET /api/v1/network/topology` | Nodes + routes + server-computed counts (`?facilityId=&filter=all\|at-risk\|healthy`) | Any |
| | `PATCH /api/v1/network/layouts` | Save custom 3D node `[x,y,z]` positions | Admin |
| **Purchase Orders** | `GET /api/v1/purchase-orders` | Paginated/sorted/filtered PO list + status tab counts (`?status=&search=&page=&pageSize=&sortBy=&sortDir=`) | Any |
| | `GET /api/v1/purchase-orders/:id` | PO detail drawer incl. shipment events & linked recommendation | Any |
| | `POST /api/v1/purchase-orders` | Create PO manually | Buyer+ |
| | `PATCH /api/v1/purchase-orders/:id` | Update ETA, carrier, progress, delay reason, status | Buyer+ |
| | `POST /api/v1/purchase-orders/:id/events` | Append freight/customs tracking milestone | Buyer+ |
| **Materials & Inventory** | `GET /api/v1/materials` | List + severity bucket counts (`critical`, `warning`, `healthy`) using workspace thresholds | Any |
| | `GET /api/v1/materials/:id` | Detail drawer incl. impacted lines & AVL alternates list | Any |
| | `POST /api/v1/materials` / `PATCH /api/v1/materials/:id` | Create or update SKU metadata, safety stock, burn rate | Buyer+ |
| | `GET /api/v1/materials/:id/projection?days=30` | Per-SKU forward depletion curve vs demand & safety threshold | Any |
| | `POST /api/v1/materials/:id/stock-adjustments` | Record cycle count / inventory snapshot; triggers risk recalc | Buyer+ |
| **Suppliers** | `GET /api/v1/suppliers` | List/cards/table (`?riskLevel=&tier=&search=&sortBy=&sortDir=`) | Any |
| | `GET /api/v1/suppliers/:id` | Profile drawer incl. active POs count, spend, supported BOM | Any |
| | `POST /api/v1/suppliers` / `PATCH /api/v1/suppliers/:id` | Create or update supplier record & contact | Buyer+ |
| | `PUT /api/v1/suppliers/:id/materials` | Manage AVL qualification links & standby capacity | Buyer+ |
| **Recommendations** | `GET /api/v1/recommendations` | Ranked plans + dynamic summary (`activeCount`, `totalProtectedValue`, `avgLeadTimeSavedDays`) | Any |
| | `POST /api/v1/recommendations/scan` | Run mitigation generator on all at-risk SKUs | Analyst+ |
| | `POST /api/v1/recommendations/:id/apply` | Mark `applied`, create staged `draft` PO in transaction, log audit, notify | Buyer+ |
| | `POST /api/v1/recommendations/:id/dismiss` | Mark `dismissed` with optional reason | Buyer+ |
| **Data Imports** | `POST /api/v1/imports` | Multipart upload (or `POST /imports/presign` for direct S3 upload >10 MB); enqueues parser job | Buyer+ |
| | `GET /api/v1/imports` | Ingestion audit log (`importHistory`) | Any |
| | `GET /api/v1/imports/:id` | Job status, counts, column mapping, error summary | Any |
| | `GET /api/v1/imports/:id/rows?status=&page=` | Staged preview rows & validation notes | Any |
| | `PATCH /api/v1/imports/:id/mapping` | Adjust detected column mapping and re-validate | Buyer+ |
| | `POST /api/v1/imports/:id/commit` | Commit valid rows atomically to POs/materials/suppliers; trigger risk recalc | Buyer+ |
| | `GET /api/v1/imports/:id/errors/export` | Download rejected rows CSV (with formula-injection escaping) | Buyer+ |
| **Communications** | `GET /api/v1/communications/templates` | Fetch templates (`TMPL-01..04` + custom) | Any |
| | `POST /api/v1/communications/templates` / `PATCH /:id` | Create/edit escalation templates | Admin |
| | `POST /api/v1/communications/render` | Server-side placeholder interpolation using live PO, supplier, and **real** `daysOfCoverage` | Any |
| | `GET /api/v1/communications/messages` | Outbound transmission log | Any |
| | `POST /api/v1/communications/messages` | Save draft or create + queue outbound email (`sendNow: boolean`) | Buyer+ |
| | `POST /api/v1/communications/webhooks/:provider` | Delivery/bounce status updates from SES/Resend/SendGrid (HMAC-verified) | Provider |
| **Notifications** | `GET /api/v1/notifications?unreadOnly=` | Alert list + `unreadCount` | Any |
| | `PATCH /api/v1/notifications/:id/read` | Mark single notification read for current user | Any |
| | `POST /api/v1/notifications/read-all` | Mark all notifications read for current user | Any |
| **Search** | `GET /api/v1/search?q=&limit=5` | Global `Ctrl+K` search across POs, materials, and suppliers | Any |
| **Settings & ERP** | `GET /api/v1/settings` / `PATCH /api/v1/settings` | Workspace profile, thresholds, alert toggles, UI prefs (threshold update triggers risk recalc!) | Admin (write) |
| | `GET /api/v1/erp-connections` / `POST` / `PATCH /:id` | Configure ERP connectors (never returns secrets) | Admin |
| | `POST /api/v1/erp-connections/:id/sync` | Trigger manual incremental ERP sync job | Admin |
| **Realtime** | `GET /api/v1/events/stream` | SSE stream of workspace telemetry & alert events | Any |

---

## 6. Realtime Event Stream (SSE)

Authenticate via HttpOnly cookie or short-lived single-use stream ticket (`POST /api/v1/events/ticket`) since browser `EventSource` does not send custom `Authorization` headers. Send a `: keepalive` comment every 25 seconds.

| Event Name | Payload Summary | Trigger |
| --- | --- | --- |
| `import.progress` | `{ importJobId, status, rowsProcessed, validRows, errorRows }` | Streaming parser & commit worker |
| `po.updated` | `{ purchaseOrderId, poNumber, status, revisedDeliveryDate, delayDays }` | PO edit, carrier event, ERP sync |
| `risk.recalculated` | `{ facilityId, criticalCount, warningCount, totalExposureUsd }` | End of risk-scoring job |
| `recommendation.created` | `{ recommendationId, code, targetSku, potentialSavingsUsd }` | Mitigation scanner finds new plan |
| `notification.created` | `{ notification }` | Threshold breach, delay >48h, import complete |
| `message.status_changed` | `{ messageId, code, status }` | Email worker / provider webhook |

---

## 7. Risk Scoring, Forecasting & AI Mitigation Engine

Keep scoring math inside pure, unit-tested TypeScript functions under `server/src/engine/` so every score displayed in the UI can be explained and audited.

### Deterministic Formulas
1. **Days of Coverage:**
   - `daysOfCoverage = dailyBurnRate > 0 ? currentStock / dailyBurnRate : null`
   - Severity bucket reads directly from `workspace_settings`:
     - Critical: `daysOfCoverage < critical_days_threshold` (default `7`)
     - Warning: `critical_days_threshold <= daysOfCoverage <= warning_days_threshold` (default `14`)
     - Healthy: `daysOfCoverage > warning_days_threshold`
2. **PO Slippage & Risk Score (0–100):**
   - `delayDays = max(0, revisedDeliveryDate - expectedDeliveryDate)`
   - Weight `delayDays` against supplier lead time & material coverage gap:
     - `poRisk = clamp(0, 100, 0.40 * delayFactor + 0.35 * materialCoverageFactor + 0.25 * supplierRiskScore)`
   - Auto-escalate `status`: `critical` if `poRisk >= 80` or `delayDays >= 14`; `delayed` if `delayDays >= 2` or `poRisk >= 50`.
3. **Material Risk Score (0–100):**
   - `materialRisk = clamp(0, 100, 0.45 * coverageUrgency + 0.25 * inboundPoRisk + 0.20 * primarySupplierRisk + 0.10 * singleSourcePenalty)`
   - `singleSourcePenalty = alternateSuppliersAvailable === 0 ? 100 : alternateSuppliersAvailable === 1 ? 50 : 0`.
4. **Supplier Risk Score (0–100) & Level:**
   - `supplierRisk = clamp(0, 100, 0.35 * (100 - onTimeDeliveryRate) + 0.25 * max(0, capacityUtilization - 70) * 3.33 + 0.20 * (100 - qualityScore) + 0.15 * geoRiskPts + 0.05 * financialRatingPts)`
   - Map to `low` (<30), `medium` (30–54), `high` (55–79), `critical` (≥80).
5. **Financial Exposure:**
   - For each material where `revisedDeliveryDate` arrives **after** stock runs out (`stockoutDate = today + daysOfCoverage`):
     - `shortfallDays = max(0, revisedDeliveryDate - stockoutDate)`
     - `exposure = shortfallDays * impactedLinesDailyRevenueAtRisk` (capped at order/line replacement policy so numbers don't explode).
6. **30-Day Depletion Simulation (`/materials/:id/projection` & Overview Chart 3):**
   - Day-by-day step from `day = 0..30`: `stock[t] = max(0, stock[t-1] - dailyBurnRate + scheduledPoReceipts[t])`, emitting `{ day, currentStock, projectedDemand, safetyThreshold }`.
7. **Alternate Supplier Ranking (`/recommendations/scan`):**
   - For every material in `critical` or `warning` bucket (or linked to a `delayed`/`critical` PO), query `supplier_materials` where `is_primary = false` and `compatibility_score >= 90`.
   - Score candidates on `leadTimeImprovementDays`, `costVariancePercent`, `compatibilityScore`, and `standbyCapacityUnits`.
   - Store structured facts; optionally invoke `llmAdapter` to polish human-readable `rationale[]` bullets strictly constrained to those verified numbers (with fallback deterministic templates if LLM is disabled or times out).

### Recalculation Triggers
Run `riskRecalc` BullMQ job (debounced per `organization_id`, e.g., 2s window) after:
- Import commit
- PO create/update or shipment event
- Stock adjustment or material burn-rate update
- `workspace_settings` threshold changes
- Scheduled nightly cron (02:00 facility TZ) + snapshot writer for `daily_risk_metrics` and `inventory_snapshots`.

---

## 8. Data Ingestion Pipeline & ERP Connectors

```mermaid
sequenceDiagram
    participant U as Frontend (/imports)
    participant A as API Server
    participant S as S3 / MinIO
    participant Q as BullMQ Worker
    participant D as PostgreSQL

    U->>A: POST /api/v1/imports (CSV / XLSX / JSON)
    A->>A: Validate extension, MIME, size <= 50MB, compute SHA-256
    A->>S: Store raw file
    A->>D: Insert import_jobs (status='pending')
    A-->>U: 202 Accepted { importJobId }

    Q->>S: Stream file chunks
    Q->>Q: Auto-detect headers, validate row types & SKU/Supplier refs
    Q->>D: Bulk insert import_job_rows + update counts (status='staged')
    Q-->>U: SSE import.progress (status='staged')

    U->>A: GET /api/v1/imports/:id/rows (Staging preview)
    U->>A: POST /api/v1/imports/:id/commit (Idempotency-Key)
    A->>D: Transaction: upsert valid POs/SKUs, mark committed, audit log
    A->>Q: Enqueue riskRecalc + notifications
    A-->>U: 200 OK { committedRows, status }
```

### Validation Rules (Matching `DataImportsPage.tsx`)
- Required columns: `po_number`, `sku`, `supplier`, `quantity`, `expected_date` (optional: `unit_price`, `carrier`, `tracking_number`, `facility_code`).
- Row-level checks:
  - `error`: `quantity <= 0`, invalid date format, unknown SKU (unless auto-create flag enabled), missing `po_number` or `supplier`.
  - `warning`: `expected_date` closer than supplier's `lead_time_days`, missing carrier tracking code, duplicate `po_number` (will upsert).
  - `valid`: passes all checks.
- Guardrails: max 50 MB file size, XLSX decompression ratio cap (zip-bomb defense), CSV streaming (no full-file buffering in RAM), formula-injection sanitization (`=`, `+`, `-`, `@` prefix neutralization) on exported error CSVs.

### ERP Connector Adapter Interface
```ts
export interface ErpConnectorAdapter {
  readonly provider: 'sap_s4hana' | 'oracle_netsuite' | 'dynamics_365' | 'siemens_teamcenter';
  testConnection(ctx: ConnectorContext): Promise<{ ok: boolean; message?: string }>;
  fetchSuppliers(ctx: ConnectorContext, sinceCursor?: string): Promise<SyncBatch<ExternalSupplier>>;
  fetchMaterials(ctx: ConnectorContext, sinceCursor?: string): Promise<SyncBatch<ExternalMaterial>>;
  fetchPurchaseOrders(ctx: ConnectorContext, sinceCursor?: string): Promise<SyncBatch<ExternalPO>>;
  pushDraftPurchaseOrder?(ctx: ConnectorContext, po: DraftPOPayload): Promise<{ externalRef: string }>;
}
```
All connectors reuse the exact same `import_jobs` → `import_job_rows` → commit pipeline so ERP syncs automatically appear in the **Ingestion Audit Log** with row-level error diagnostics.

---

## 9. Security, Multi-Tenancy & RBAC

| Permission | `admin` | `buyer` | `analyst` | `viewer` |
| --- | :---: | :---: | :---: | :---: |
| View dashboards, POs, materials, suppliers, 3D network | ✅ | ✅ | ✅ | ✅ |
| Global search, view notifications, mark own notifications read | ✅ | ✅ | ✅ | ✅ |
| Run mitigation scan / telemetry refresh | ✅ | ✅ | ✅ | ❌ |
| Upload/commit imports, edit POs/stock, apply/dismiss recommendations, send supplier emails | ✅ | ✅ | ❌ | ❌ |
| Manage workspace settings, ERP connectors, templates, users, 3D node layouts | ✅ | ❌ | ❌ | ❌ |

Additional hardening:
- Strict `organization_id` predicate on every query (optionally reinforced by PostgreSQL Row-Level Security using `SET LOCAL app.current_org_id`).
- Secrets in `erp_connections.encrypted_secrets` encrypted with KMS / AES-256-GCM envelope encryption; never returned in API responses or logs.
- Rate limiting (`@fastify/rate-limit`): stricter on `/auth/login`, `/imports`, `/communications/messages`, and `/recommendations/scan`.
- Helmet security headers + strict CORS allow-list (frontend origin only).
- Audit log written on every state-changing action (`settings.updated`, `import.committed`, `recommendation.applied`, `recommendation.dismissed`, `message.sent`, `erp.synced`, `po.updated`).
- Webhook signature verification (HMAC + timestamp tolerance) for email provider callbacks.

---

## 10. Frontend-to-Backend Reconciliation Checklist

Issues spotted directly in the current frontend that should be resolved when swapping mock data for live API calls:

| Location | Current Frontend Behavior | Required Fix When Wiring API |
| --- | --- | --- |
| `src/pages/OverviewPage.tsx` (lines 767, 776) | Chart 3 binds `dataKey="stock"` and `dataKey="safetyBuffer"`, while `mockData.ts` defines `currentStock`, `projectedDemand`, `safetyThreshold`. | Align Overview Chart 3 with `currentStock`, `projectedDemand`, `safetyThreshold` (matching `InventoryRisksPage.tsx`). |
| `src/pages/OverviewPage.tsx` (lines 799–800) | Chart 4 binds `dataKey="exposure"` and `dataKey="mitigated"`, while `mockData.ts` defines `exposureValue` and `atRiskItems`. | Return `{ week, exposureValue, mitigatedValue, atRiskItems }` from `/overview/charts` and bind matching keys. |
| `src/pages/OverviewPage.tsx` (lines 726–731) | Pie legend hardcodes `45 / 30 / 15 / 10` while `supplierRiskDistributionData` has `42 / 28 / 18 / 12`. | Render both pie slices and legend from the single API array. |
| `src/pages/OverviewPage.tsx` (lines 850–905) | KPI values (`7`, `4`, `3`, `$647,500`) and banner text are hardcoded. Notice `Delayed Deliveries` says `3` while `mockPurchaseOrders` has 2 `delayed` + 2 `critical`. | Drive all 4 KPI cards and the critical AI banner from `/api/v1/overview/summary` with explicit definitions (e.g., `delayedCount` vs `delayedOrCriticalCount`). |
| `src/components/3d/SupplyNetworkIntelligence3D.tsx` | Maintains a disjoint hardcoded dataset (`PO-2026-0891`, `Apex Semiconductor`, etc.) and hardcoded toolbar/table counts (`At-Risk (4)`, `Healthy (3)`, `7 Active Monitored Nodes` despite 14 nodes / 13 routes). | Fetch graph dynamically from `GET /api/v1/network/topology`, link node/route click-throughs to real PO/Supplier/Material IDs, and display server-computed counts. |
| `src/components/layout/Sidebar.tsx` | Hardcodes badges (`2 Delayed`, `Critical`, `7 Monitored`, `3 Plans`) and `3,840 SKUs`. | Hydrate from `/api/v1/overview/summary` (kept fresh via SSE). |
| `src/pages/CommunicationsPage.tsx` | Hardcodes `{DAYS_COVERAGE}` to `'4.6'` (line 81) and doesn't update `activePO` when changing supplier dropdown (line 59). | Call `POST /api/v1/communications/render` with selected `supplierId` + `purchaseOrderId`. Also fix missing newline before item `3.` in `TMPL-01` (`mockData.ts` line 619) when seeding DB templates. |
| `src/pages/DataImportsPage.tsx` | Shows hardcoded 4-row `sampleParsedData` regardless of uploaded file. | Replace with upload → SSE `import.progress` → `GET /imports/:id/rows` → `POST /imports/:id/commit`. |
| `src/pages/RecommendationsPage.tsx` | Hardcodes summary KPIs (`$515,000 Total`, `25.6 Days`). | Compute server-side in `GET /api/v1/recommendations` meta block. |
| `src/components/layout/SearchModal.tsx` | Filters static arrays client-side. | Call debounced `GET /api/v1/search?q=...`. |

---

## 11. Local Development, Testing & Deployment

### Local Infrastructure (`docker-compose.yml` Services)
- `postgres:16-alpine` (port `5432`)
- `redis:7-alpine` (port `6379`)
- `minio/minio` (ports `9000` / `9001`, bucket `supplyshield-imports`)
- `axllent/mailpit` (SMTP `1025`, UI `8025` for inspecting outbound supplier emails safely)

### Core Environment Variables (`.env.example`)
```env
NODE_ENV=development
PORT=4000
CORS_ORIGIN=http://localhost:5173
DATABASE_URL=postgres://supplyshield:supplyshield@localhost:5432/supplyshield
REDIS_URL=redis://localhost:6379
JWT_ACCESS_SECRET=change-me
JWT_REFRESH_SECRET=change-me
ENCRYPTION_KEY_BASE64=change-me-32-bytes
S3_ENDPOINT=http://localhost:9000
S3_BUCKET=supplyshield-imports
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
EMAIL_PROVIDER=smtp
SMTP_HOST=localhost
SMTP_PORT=1025
LLM_PROVIDER=none
LLM_API_KEY=
```

### Testing Strategy
- **Unit tests (Vitest):** Risk formulas, coverage thresholds, depletion curve simulation, placeholder template renderer, CSV/XLSX validators.
- **Integration tests (Testcontainers Postgres + Redis):** Full HTTP + DB transaction tests (import upload → stage → commit idempotency; recommendation apply → draft PO creation; RBAC denials; cross-tenant isolation tests).
- **Contract tests:** Validate responses against shared Zod/OpenAPI schemas consumed by the frontend.
- **Frontend proxy:** In `vite.config.ts`, proxy `/api` → `http://localhost:4000` during development so cookies/SSE behave identically to production.

### Deployment Notes
- Run API (`server.ts`) and Worker (`worker.ts`) as separate container processes from the same Docker image.
- Execute DB migrations as an explicit pre-deploy release job using expand-and-contract patterns (never auto-migrate inside app startup on multi-replica deploys).
- Configure graceful shutdown (`SIGTERM`): stop accepting requests, drain in-flight HTTP calls and active BullMQ jobs, close DB/Redis pools.

---

## 12. Phased Implementation Roadmap

1. **Phase 0 — Foundation & Contracts**
   - Scaffold `server/` (Fastify + TS + Drizzle/Prisma + Zod) and `packages/contracts/`.
   - Add `docker-compose.yml` (Postgres, Redis, MinIO, Mailpit), `/health`, `/ready`, logging, error envelope.
   - Author SQL schema, migrations, and deterministic seed script replicating `mockData.ts` + reconciled 3D topology.
   - **Exit criterion:** `GET /api/v1/health` and seeded DB tables verified locally.
2. **Phase 1 — Read APIs & Core Frontend Wiring**
   - Implement Auth (`/login`, `/refresh`, `/me`), RBAC middleware, and read endpoints for Overview, Network Topology, POs, Materials, Suppliers, Notifications, Search, Settings.
   - Fix the chart/count discrepancies from Section 10 and replace `mockData.ts` imports with React Query / TanStack Query hooks.
   - **Exit criterion:** All 8 pages render live PostgreSQL data with zero hardcoded counts.
3. **Phase 2 — Mutations, Workflows & Audit Trail**
   - Implement PO updates/events, stock adjustments, supplier/AVL edits, template rendering + message dispatch (Mailpit locally, SES/Resend in prod), recommendation apply/dismiss transactions, settings updates, and immutable `audit_logs`.
   - **Exit criterion:** End-to-end flows work persistently across reloads; audit log records every mutation.
4. **Phase 3 — Async Imports, Risk Engine & Realtime SSE**
   - Wire MinIO/S3 file upload, BullMQ streaming CSV/XLSX/JSON parser, staging preview, error CSV export, idempotent commit.
   - Wire deterministic `riskScoring`, `forecasting`, and `mitigation` scanner + nightly snapshot cron + SSE live updates.
   - **Exit criterion:** Uploading a CSV updates POs, recalculates risks/KPIs, pushes SSE alert, and updates the 3D network live.
5. **Phase 4 — Enterprise ERP Connectors & AI Layer**
   - Implement `ErpConnectorAdapter` starting with SAP S/4HANA (or NetSuite) + KMS credential encryption + scheduled sync + webhook callbacks for email delivery tracking.
   - Add optional grounded LLM adapter for rationale polishing and tailored escalation drafting.
   - **Exit criterion:** Automated ERP sync populates staging & audit logs; LLM output passes strict schema validation with deterministic fallback.
6. **Phase 5 — Production Hardening**
   - SSO/OIDC (Entra ID / Okta), Postgres RLS audit, OpenTelemetry dashboards & alerts, load tests on imports/search/topology, backup/restore drills.
