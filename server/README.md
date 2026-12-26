# SupplyShield AI — Backend API (`server/`)

Fastify + TypeScript + Zod modular monolith implementing the SupplyShield AI blueprint ([BACKEND_BLUEPRINT.md](../BACKEND_BLUEPRINT.md)).

- **Local dev database:** Built-in Node 24 `node:sqlite` (`server/data/supplyshield.db`) — zero Docker or C++ compilation required.
- **Production schema & stack:** PostgreSQL 16 DDL in [src/db/postgres/schema.sql](./src/db/postgres/schema.sql) and `../docker-compose.yml` (PostgreSQL 16, Redis 7, MinIO, Mailpit).

## Quick Start

```powershell
cd server
npm.cmd install
npm.cmd run dev
```

The server listens on `http://localhost:4000` (Vite dev proxy in `../vite.config.ts` forwards `/api` automatically).

## Demo Seed Accounts

All seeded users share password `SupplyShield!2026`:
- **Admin:** `elena.rostova@supplyshield.io`
- **Buyer:** `buyer@supplyshield.io`
- **Analyst:** `analyst@supplyshield.io`

## Scripts

- `npm.cmd run dev` — Start API server with watch reload (`tsx watch`)
- `npm.cmd run build` — Compile TypeScript to `dist/`
- `npm.cmd run start` — Run compiled server (`dist/server.js`)
- `npm.cmd run seed` — Run idempotent DB seed manually
- `npm.cmd run typecheck` — Strict TypeScript check
- `npm.cmd test` — Run unit + API integration tests (`node --test`)
