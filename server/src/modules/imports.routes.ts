import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { sha256Hex } from '../lib/crypto.js';
import { writeAuditLog } from '../lib/audit.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import {
  detectColumnMapping,
  parseCsv,
  sanitizeCsvCell,
  validateImportRow,
  type CanonicalColumn,
} from '../engine/csvParser.js';
import { recalculateOrganization } from '../services/recalculate.js';

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(0.1, bytes / 1024).toFixed(1)} KB`;
}

function stageImportRows(
  db: DatabaseClient,
  orgId: string,
  jobId: string,
  rawRows: Array<Record<string, string>>,
  mapping: Partial<Record<CanonicalColumn, string>>
) {
  const knownSkus = new Set(
    (db.raw.prepare('SELECT sku FROM materials WHERE organization_id = ?').all(orgId) as Array<{ sku: string }>).map(
      (r) => r.sku.toUpperCase()
    )
  );
  const supplierLeadTimes = new Map<string, number>();
  const supRows = db.raw
    .prepare('SELECT name, code, lead_time_days FROM suppliers WHERE organization_id = ?')
    .all(orgId) as Array<{ name: string; code: string; lead_time_days: number }>;
  for (const s of supRows) {
    supplierLeadTimes.set(s.name.toLowerCase(), s.lead_time_days);
    supplierLeadTimes.set(s.code.toLowerCase(), s.lead_time_days);
  }

  let validCount = 0;
  let warningCount = 0;
  let errorCount = 0;

  db.transaction(() => {
    db.raw.prepare('DELETE FROM import_job_rows WHERE import_job_id = ?').run(jobId);
    const insertRow = db.raw.prepare(
      `INSERT INTO import_job_rows (import_job_id, row_number, raw_payload, parsed_payload, status, validation_note)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    rawRows.forEach((rawRow, idx) => {
      const validation = validateImportRow(rawRow, mapping, knownSkus, supplierLeadTimes);
      if (validation.status === 'valid') validCount += 1;
      else if (validation.status === 'warning') warningCount += 1;
      else errorCount += 1;

      insertRow.run(
        jobId,
        idx + 1,
        JSON.stringify(rawRow),
        JSON.stringify(validation.parsed),
        validation.status,
        validation.validationNote
      );
    });

    const summary =
      errorCount > 0
        ? `${errorCount} row(s) flagged with validation errors in staging buffer`
        : warningCount > 0
        ? `${warningCount} row(s) passed with warnings`
        : null;

    db.raw
      .prepare(
        `UPDATE import_jobs
         SET status = 'staged', column_mapping_json = ?, rows_processed = ?,
             valid_rows = ?, warning_rows = ?, error_rows = ?, error_summary = ?
         WHERE id = ?`
      )
      .run(JSON.stringify(mapping), rawRows.length, validCount, warningCount, errorCount, summary, jobId);
  });

  return { rowsProcessed: rawRows.length, validRows: validCount, warningRows: warningCount, errorRows: errorCount };
}

function loadRawRowsFromJob(job: { file_name: string; storage_path: string }): {
  headers: string[];
  rows: Array<Record<string, string>>;
} {
  const content = fs.readFileSync(job.storage_path, 'utf8');
  const ext = path.extname(job.file_name).toLowerCase();
  if (ext === '.json') {
    const parsed = JSON.parse(content) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed as { rows?: unknown[] }).rows;
    if (!Array.isArray(list)) {
      throw badRequest('JSON upload must be an array of row objects or { "rows": [...] }.');
    }
    const rows = list.map((item) => {
      const out: Record<string, string> = {};
      if (item && typeof item === 'object') {
        for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
          out[k] = String(v ?? '');
        }
      }
      return out;
    });
    const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    return { headers, rows };
  }
  return parseCsv(content);
}

export function registerImportRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/imports', { preHandler: [authenticate] }, async (req) => {
    const rows = db.raw
      .prepare(
        `SELECT id, code, file_name, file_size_bytes, source_label, status,
                rows_processed, valid_rows, warning_rows, error_rows, error_summary, created_at
         FROM import_jobs WHERE organization_id = ? ORDER BY created_at DESC`
      )
      .all(req.authUser!.orgId) as Array<Record<string, unknown>>;

    return {
      data: rows.map((r) => ({
        id: r.id,
        code: r.code,
        fileName: r.file_name,
        rowsProcessed: r.rows_processed,
        validRows: r.valid_rows,
        warningRows: r.warning_rows,
        errorRows: r.error_rows,
        status: r.status === 'staged' ? 'warning' : r.status,
        jobStatus: r.status,
        importedAt: String(r.created_at ?? '').replace('T', ' ').slice(0, 19),
        fileSize: formatFileSize(Number(r.file_size_bytes ?? 0)),
        source: r.source_label,
        errorSummary: r.error_summary ?? undefined,
      })),
    };
  });

  app.post(
    '/api/v1/imports',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req, reply) => {
      const part = await req.file();
      if (!part) throw badRequest('Multipart file field is required.');

      const safeBaseName = path.basename(part.filename).replace(/[^a-zA-Z0-9._-]/g, '_');
      const ext = path.extname(safeBaseName).toLowerCase();

      if (ext === '.xlsx') {
        throw unprocessable(
          'XLSX binary parsing requires the optional exceljs worker adapter. Please upload .csv or .json in local mode.'
        );
      }
      if (ext !== '.csv' && ext !== '.json') {
        throw badRequest('Unsupported file type. Allowed formats: .csv, .json (and .xlsx in worker mode).');
      }

      const buffer = await part.toBuffer();
      if (buffer.length === 0) throw badRequest('Uploaded file is empty.');

      const orgId = req.authUser!.orgId;
      const checksum = sha256Hex(buffer);
      const id = `IMP-${new Date().getFullYear()}-${crypto.randomInt(2000, 9999)}`;
      fs.mkdirSync(env.resolvedUploadDir, { recursive: true });
      const storagePath = path.join(env.resolvedUploadDir, `${id}-${safeBaseName}`);
      fs.writeFileSync(storagePath, buffer);

      db.raw
        .prepare(
          `INSERT INTO import_jobs (
             id, organization_id, uploaded_by_user_id, code, file_name, file_size_bytes,
             mime_type, sha256_checksum, storage_path, source_label, status
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Direct Web Upload', 'validating')`
        )
        .run(id, orgId, req.authUser!.id, id, safeBaseName, buffer.length, part.mimetype, checksum, storagePath);

      const { headers, rows } = loadRawRowsFromJob({ file_name: safeBaseName, storage_path: storagePath });
      const mapping = detectColumnMapping(headers);
      const counts = stageImportRows(db, orgId, id, rows, mapping);

      events.publish(orgId, 'import.progress', { importJobId: id, status: 'staged', ...counts });
      reply.code(201);
      return {
        id,
        fileName: safeBaseName,
        status: 'staged',
        headers,
        columnMapping: mapping,
        ...counts,
      };
    }
  );

  app.get('/api/v1/imports/:id', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const job = db.raw
      .prepare('SELECT * FROM import_jobs WHERE id = ? AND organization_id = ?')
      .get(id, req.authUser!.orgId) as Record<string, unknown> | undefined;
    if (!job) throw notFound('Import job not found.');

    return {
      id: job.id,
      fileName: job.file_name,
      fileSize: formatFileSize(Number(job.file_size_bytes ?? 0)),
      source: job.source_label,
      status: job.status,
      columnMapping: job.column_mapping_json ? JSON.parse(String(job.column_mapping_json)) : {},
      rowsProcessed: job.rows_processed,
      validRows: job.valid_rows,
      warningRows: job.warning_rows,
      errorRows: job.error_rows,
      errorSummary: job.error_summary ?? undefined,
      importedAt: job.created_at,
      committedAt: job.committed_at ?? undefined,
    };
  });

  app.get('/api/v1/imports/:id/rows', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const q = z
      .object({
        status: z.enum(['all', 'valid', 'warning', 'error']).default('all'),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query);

    const job = db.raw
      .prepare('SELECT id FROM import_jobs WHERE id = ? AND organization_id = ?')
      .get(id, req.authUser!.orgId);
    if (!job) throw notFound('Import job not found.');

    const whereStatus = q.status === 'all' ? '' : 'AND status = ?';
    const baseParams = q.status === 'all' ? [id] : [id, q.status];
    const total = (
      db.raw.prepare(`SELECT COUNT(*) AS cnt FROM import_job_rows WHERE import_job_id = ? ${whereStatus}`).get(...baseParams) as { cnt: number }
    ).cnt;

    const rows = db.raw
      .prepare(
        `SELECT row_number, parsed_payload, status, validation_note
         FROM import_job_rows WHERE import_job_id = ? ${whereStatus}
         ORDER BY row_number ASC LIMIT ? OFFSET ?`
      )
      .all(...baseParams, q.pageSize, (q.page - 1) * q.pageSize) as Array<{
      row_number: number;
      parsed_payload: string;
      status: string;
      validation_note: string | null;
    }>;

    return {
      data: rows.map((r) => {
        const parsed = JSON.parse(r.parsed_payload) as Record<string, unknown>;
        return {
          rowNumber: r.row_number,
          ...parsed,
          status: r.status,
          validationNote: r.validation_note ?? undefined,
        };
      }),
      meta: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.max(1, Math.ceil(total / q.pageSize)) },
    };
  });

  app.patch(
    '/api/v1/imports/:id/mapping',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = z.object({ columnMapping: z.record(z.string(), z.string()) }).parse(req.body);
      const orgId = req.authUser!.orgId;

      const job = db.raw
        .prepare('SELECT id, file_name, storage_path, status FROM import_jobs WHERE id = ? AND organization_id = ?')
        .get(id, orgId) as { id: string; file_name: string; storage_path: string; status: string } | undefined;
      if (!job) throw notFound('Import job not found.');
      if (job.status !== 'staged') throw badRequest('Column mapping can only be updated while job is staged.');

      const { rows } = loadRawRowsFromJob(job);
      const counts = stageImportRows(db, orgId, id, rows, body.columnMapping as Partial<Record<CanonicalColumn, string>>);
      return { ok: true, id, columnMapping: body.columnMapping, ...counts };
    }
  );

  app.post(
    '/api/v1/imports/:id/commit',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const orgId = req.authUser!.orgId;
      const idemKey = req.headers['idempotency-key'] as string | undefined;

      const cached = db.checkIdempotency<Record<string, unknown>>(orgId, `import.commit:${id}`, idemKey);
      if (cached) return cached;

      const job = db.raw
        .prepare('SELECT * FROM import_jobs WHERE id = ? AND organization_id = ?')
        .get(id, orgId) as Record<string, unknown> | undefined;
      if (!job) throw notFound('Import job not found.');
      if (job.status !== 'staged') {
        throw badRequest(`Import job cannot be committed from status "${job.status}".`);
      }

      const defaultFacility = db.raw
        .prepare('SELECT id FROM facilities WHERE organization_id = ? ORDER BY is_primary DESC LIMIT 1')
        .get(orgId) as { id: string };

      const stagedRows = db.raw
        .prepare(
          `SELECT parsed_payload, status FROM import_job_rows
           WHERE import_job_id = ? AND status IN ('valid','warning') ORDER BY row_number ASC`
        )
        .all(id) as Array<{ parsed_payload: string; status: string }>;

      let committedRows = 0;
      let skippedRows = 0;

      let response: Record<string, unknown> = {};
      db.transaction(() => {
        for (const row of stagedRows) {
          const p = JSON.parse(row.parsed_payload) as {
            poNumber: string;
            sku: string;
            supplier: string;
            quantity: number;
            expectedDate: string;
            unitPrice?: number;
            carrier?: string;
            trackingNumber?: string;
            facilityCode?: string;
          };

          const mat = db.raw
            .prepare('SELECT id, unit, unit_cost_usd FROM materials WHERE organization_id = ? AND upper(sku) = upper(?)')
            .get(orgId, p.sku) as { id: string; unit: string; unit_cost_usd: number } | undefined;

          const sup = db.raw
            .prepare(
              'SELECT id FROM suppliers WHERE organization_id = ? AND (lower(name) = lower(?) OR lower(code) = lower(?))'
            )
            .get(orgId, p.supplier, p.supplier) as { id: string } | undefined;

          if (!mat || !sup) {
            skippedRows += 1;
            continue;
          }

          const unitPrice = p.unitPrice ?? mat.unit_cost_usd;
          const totalValue = Math.round(p.quantity * unitPrice * 100) / 100;
          const existingPo = db.raw
            .prepare('SELECT id FROM purchase_orders WHERE organization_id = ? AND po_number = ?')
            .get(orgId, p.poNumber) as { id: string } | undefined;

          if (existingPo) {
            db.raw
              .prepare(
                `UPDATE purchase_orders
                 SET quantity = ?, unit_price_usd = ?, total_value_usd = ?,
                     expected_delivery_date = ?, revised_delivery_date = ?,
                     carrier = COALESCE(?, carrier), tracking_number = COALESCE(?, tracking_number),
                     updated_at = datetime('now')
                 WHERE id = ?`
              )
              .run(p.quantity, unitPrice, totalValue, p.expectedDate, p.expectedDate, p.carrier ?? null, p.trackingNumber ?? null, existingPo.id);
          } else {
            const poId = `PO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
            db.raw
              .prepare(
                `INSERT INTO purchase_orders (
                   id, organization_id, facility_id, supplier_id, material_id,
                   po_number, quantity, unit, unit_price_usd, total_value_usd,
                   status, order_date, expected_delivery_date, revised_delivery_date,
                   carrier, tracking_number, source_system
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'on_track', ?, ?, ?, ?, ?, 'csv_manual')`
              )
              .run(
                poId, orgId, defaultFacility.id, sup.id, mat.id,
                p.poNumber, p.quantity, mat.unit, unitPrice, totalValue,
                new Date().toISOString().slice(0, 10), p.expectedDate, p.expectedDate,
                p.carrier ?? null, p.trackingNumber ?? null
              );
          }
          committedRows += 1;
        }

        const finalStatus = Number(job.error_rows) > 0 || skippedRows > 0 ? 'warning' : 'success';
        db.raw
          .prepare(
            `UPDATE import_jobs
             SET status = ?, committed_at = datetime('now'),
                 error_summary = COALESCE(error_summary, CASE WHEN ? > 0 THEN ? || ' row(s) skipped (unknown supplier/material)' ELSE NULL END)
             WHERE id = ?`
          )
          .run(finalStatus, skippedRows, skippedRows, id);

        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'import.committed',
          entityType: 'import_job',
          entityId: id,
          afterState: { committedRows, skippedRows, status: finalStatus },
          requestId: req.id,
        });

        response = { ok: true, id, status: finalStatus, committedRows, skippedRows };
        db.saveIdempotency(orgId, `import.commit:${id}`, idemKey, response);
      });

      recalculateOrganization(db, orgId, { events, emitAlerts: true });
      events.publish(orgId, 'import.progress', { importJobId: id, ...response });
      return response;
    }
  );

  app.get(
    '/api/v1/imports/:id/errors/export',
    { preHandler: [authenticate, requireRole('admin', 'buyer')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const job = db.raw
        .prepare('SELECT id, file_name FROM import_jobs WHERE id = ? AND organization_id = ?')
        .get(id, req.authUser!.orgId) as { id: string; file_name: string } | undefined;
      if (!job) throw notFound('Import job not found.');

      const rows = db.raw
        .prepare(
          `SELECT row_number, status, validation_note, raw_payload
           FROM import_job_rows WHERE import_job_id = ? AND status IN ('error','warning')
           ORDER BY row_number ASC`
        )
        .all(id) as Array<{
        row_number: number;
        status: string;
        validation_note: string | null;
        raw_payload: string;
      }>;

      const lines = [
        'row_number,status,validation_note,raw_payload',
        ...rows.map((r) =>
          [r.row_number, r.status, r.validation_note ?? '', r.raw_payload].map(sanitizeCsvCell).join(',')
        ),
      ];

      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${id}-issues.csv"`)
        .send(lines.join('\n'));
    }
  );
}
