import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { loadEnv } from '../src/config/env.js';
import { DatabaseClient } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';

describe('SupplyShield API integration', () => {
  let db: DatabaseClient;
  let app: FastifyInstance;
  let adminToken = '';
  let analystToken = '';
  let tempUploadDir = '';

  before(async () => {
    tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supplyshield-uploads-'));
    const env = loadEnv({
      NODE_ENV: 'test',
      SQLITE_PATH: ':memory:',
      UPLOAD_DIR: tempUploadDir,
    });
    db = new DatabaseClient(env.resolvedSqlitePath);
    db.migrate();
    seedDatabase(db);
    ({ app } = await buildApp(env, db));
    await app.ready();

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'elena.rostova@supplyshield.io', password: 'SupplyShield!2026' },
    });
    assert.equal(adminLogin.statusCode, 200);
    adminToken = adminLogin.json().accessToken;

    const analystLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'analyst@supplyshield.io', password: 'SupplyShield!2026' },
    });
    assert.equal(analystLogin.statusCode, 200);
    analystToken = analystLogin.json().accessToken;
  });

  after(async () => {
    await app.close();
    db.close();
    fs.rmSync(tempUploadDir, { recursive: true, force: true });
  });

  it('exposes health, readiness, and protects API routes', async () => {
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(health.statusCode, 200);

    const ready = await app.inject({ method: 'GET', url: '/ready' });
    assert.equal(ready.statusCode, 200);
    assert.equal(ready.json().db, true);

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/overview/summary' });
    assert.equal(unauth.statusCode, 401);
  });

  it('returns live overview KPIs, charts, and 3D network topology', async () => {
    const summary = await app.inject({
      method: 'GET',
      url: '/api/v1/overview/summary',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(summary.statusCode, 200);
    const body = summary.json();
    assert.equal(body.kpis.totalPurchaseOrders, 7);
    assert.equal(body.kpis.totalSpendUsd, 1270360);
    assert.equal(body.kpis.connectedSuppliers, 7);
    assert.ok(body.kpis.activeRecommendations >= 3);

    const charts = await app.inject({
      method: 'GET',
      url: '/api/v1/overview/charts',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(charts.statusCode, 200);
    assert.equal(charts.json().deliveryPerformance.length, 6);
    assert.ok(charts.json().inventoryCoverageDemand.length >= 6);

    const net = await app.inject({
      method: 'GET',
      url: '/api/v1/network/topology?filter=all',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(net.statusCode, 200);
    assert.ok(net.json().nodes.length >= 10);
    assert.ok(net.json().routes.length >= 10);
  });

  it('enforces RBAC on settings & mutations', async () => {
    const denied = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${analystToken}` },
      payload: { criticalDaysThreshold: 10 },
    });
    assert.equal(denied.statusCode, 403);

    const ok = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { criticalDaysThreshold: 6, warningDaysThreshold: 15 },
    });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().criticalDaysThreshold, 6);
  });

  it('paginates purchase orders, searches globally, and renders live coverage in templates', async () => {
    const pos = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders?page=1&pageSize=3&sortBy=totalValue&sortDir=desc',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(pos.statusCode, 200);
    assert.equal(pos.json().data.length, 3);
    assert.equal(pos.json().meta.total, 7);

    const search = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=STM32',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(search.statusCode, 200);
    assert.ok(search.json().materials.length >= 1);

    const rendered = await app.inject({
      method: 'POST',
      url: '/api/v1/communications/render',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { templateId: 'TMPL-01', supplierId: 'SUP-001', purchaseOrderId: 'PO-2026-98214' },
    });
    assert.equal(rendered.statusCode, 200);
    assert.ok(rendered.json().body.includes('4.6 days'));
    assert.ok(!rendered.json().body.includes('{PO_NUMBER}'));
  });

  it('applies recommendation idempotently and stages a draft PO', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/recommendations/REC-001/apply',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'idempotency-key': 'test-apply-rec-001',
      },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().status, 'applied');
    assert.equal(first.json().stagedPurchaseOrder.status, 'draft');

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/recommendations/REC-001/apply',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'idempotency-key': 'test-apply-rec-001',
      },
    });
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().stagedPurchaseOrder.id, first.json().stagedPurchaseOrder.id);
  });

  it('uploads, previews, validates, and commits a CSV import batch', async () => {
    const boundary = '----SupplyShieldTestBoundary';
    const csvContent = [
      'po_number,sku,supplier,quantity,expected_date,tracking_number',
      'PO-2026-99501,MCU-STM32-H743,Kyoto Nano-Silicon Ltd,1500,2027-03-01,TRK-99501',
      'PO-2026-99502,BAD-SKU-999,Kyoto Nano-Silicon Ltd,-5,bad-date,',
    ].join('\n');

    const payload =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="batch.csv"\r\n` +
      `Content-Type: text/csv\r\n\r\n` +
      `${csvContent}\r\n` +
      `--${boundary}--\r\n`;

    const upload = await app.inject({
      method: 'POST',
      url: '/api/v1/imports',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload,
    });
    assert.equal(upload.statusCode, 201);
    const job = upload.json();
    assert.equal(job.rowsProcessed, 2);
    assert.equal(job.validRows, 1);
    assert.equal(job.errorRows, 1);

    const preview = await app.inject({
      method: 'GET',
      url: `/api/v1/imports/${job.id}/rows`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.json().data.length, 2);

    const commit = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/${job.id}/commit`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(commit.statusCode, 200);
    assert.equal(commit.json().committedRows, 1);

    const po = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders/PO-2026-99501',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(po.statusCode, 200);
    assert.equal(po.json().quantity, 1500);
  });

  it('supports SSE stream ticket issuance', async () => {
    const ticketRes = await app.inject({
      method: 'POST',
      url: '/api/v1/events/ticket',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(ticketRes.statusCode, 200);
    assert.ok(ticketRes.json().ticket);
  });
});
