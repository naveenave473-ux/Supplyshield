export interface ParsedCsvData {
  headers: string[];
  rows: Array<Record<string, string>>;
}

export type CanonicalColumn =
  | 'po_number'
  | 'sku'
  | 'supplier'
  | 'quantity'
  | 'expected_date'
  | 'unit_price'
  | 'carrier'
  | 'tracking_number'
  | 'facility_code';

const COLUMN_ALIASES: Record<CanonicalColumn, string[]> = {
  po_number: ['po_number', 'ponumber', 'po', 'po_num', 'purchase_order', 'order_number', 'ebeln'],
  sku: ['sku', 'material_sku', 'item_code', 'part_number', 'matnr', 'material'],
  supplier: ['supplier', 'supplier_name', 'vendor', 'vendor_name', 'supplier_code', 'lifnr'],
  quantity: ['quantity', 'qty', 'order_qty', 'menge', 'units'],
  expected_date: ['expected_date', 'expected_delivery_date', 'eta', 'dock_date', 'delivery_date', 'eindt'],
  unit_price: ['unit_price', 'price', 'unit_cost', 'netpr'],
  carrier: ['carrier', 'freight_carrier', 'shipping_carrier'],
  tracking_number: ['tracking_number', 'tracking', 'waybill', 'awb'],
  facility_code: ['facility_code', 'plant', 'facility', 'werks'],
};

/**
 * RFC-4180 CSV parser supporting quoted fields, escaped quotes (""), CRLF/LF, and UTF-8 BOM.
 */
export function parseCsv(content: string): ParsedCsvData {
  const cleaned = content.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      records.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    records.push(row);
  }

  const nonEmpty = records.filter((r) => r.some((cell) => cell.length > 0));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };

  const headers = nonEmpty[0];
  const rows = nonEmpty.slice(1).map((cells) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cells[idx] ?? '';
    });
    return obj;
  });

  return { headers, rows };
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);

  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

/**
 * Auto-detect canonical column mappings using exact alias match + Levenshtein fuzzy match.
 */
export function detectColumnMapping(headers: string[]): Partial<Record<CanonicalColumn, string>> {
  const mapping: Partial<Record<CanonicalColumn, string>> = {};
  const usedHeaders = new Set<string>();

  for (const canonical of Object.keys(COLUMN_ALIASES) as CanonicalColumn[]) {
    const aliases = COLUMN_ALIASES[canonical];
    let bestHeader: string | null = null;
    let bestScore = 0;

    for (const header of headers) {
      if (usedHeaders.has(header)) continue;
      const norm = normalizeHeader(header);
      for (const alias of aliases) {
        if (norm === alias) {
          bestHeader = header;
          bestScore = 1;
          break;
        }
        const score = similarity(norm, alias);
        if (score > bestScore && score >= 0.72) {
          bestHeader = header;
          bestScore = score;
        }
      }
      if (bestScore === 1) break;
    }

    if (bestHeader) {
      mapping[canonical] = bestHeader;
      usedHeaders.add(bestHeader);
    }
  }

  return mapping;
}

export interface StagedRowValidation {
  status: 'valid' | 'warning' | 'error';
  validationNote: string | null;
  parsed: {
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
}

export function validateImportRow(
  raw: Record<string, string>,
  mapping: Partial<Record<CanonicalColumn, string>>,
  knownSkus: Set<string>,
  supplierLeadTimes: Map<string, number>,
  referenceDate = new Date().toISOString().slice(0, 10)
): StagedRowValidation {
  const pick = (key: CanonicalColumn): string => {
    const col = mapping[key];
    return col ? String(raw[col] ?? '').trim() : String(raw[key] ?? '').trim();
  };

  const poNumber = pick('po_number');
  const sku = pick('sku');
  const supplier = pick('supplier');
  const qtyRaw = pick('quantity');
  const expectedDate = pick('expected_date');
  const unitPriceRaw = pick('unit_price');
  const carrier = pick('carrier') || undefined;
  const trackingNumber = pick('tracking_number') || undefined;
  const facilityCode = pick('facility_code') || undefined;

  const quantity = Number(qtyRaw.replace(/,/g, ''));
  const unitPrice = unitPriceRaw ? Number(unitPriceRaw.replace(/[$,]/g, '')) : undefined;

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!poNumber) errors.push('Missing po_number');
  if (!sku) errors.push('Missing sku');
  if (!supplier) errors.push('Missing supplier');
  if (!Number.isFinite(quantity) || quantity <= 0) {
    errors.push('Quantity must be a positive number');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDate) || Number.isNaN(Date.parse(expectedDate))) {
    errors.push('Invalid expected_date (expected YYYY-MM-DD)');
  }
  if (sku && knownSkus.size > 0 && !knownSkus.has(sku.toUpperCase())) {
    errors.push(`SKU "${sku}" is not registered in catalog`);
  }

  if (errors.length === 0) {
    const matchedLead = supplierLeadTimes.get(supplier.toLowerCase());
    if (matchedLead !== undefined) {
      const daysOut = Math.round(
        (Date.parse(`${expectedDate}T00:00:00Z`) - Date.parse(`${referenceDate}T00:00:00Z`)) /
          86_400_000
      );
      if (daysOut >= 0 && daysOut < matchedLead) {
        warnings.push(`Lead time (${daysOut}d) under threshold (${matchedLead}d) for supplier`);
      }
    }
    if (!trackingNumber) {
      warnings.push('Missing carrier tracking code');
    }
  }

  return {
    status: errors.length > 0 ? 'error' : warnings.length > 0 ? 'warning' : 'valid',
    validationNote: errors.length > 0 ? errors.join('; ') : warnings.length > 0 ? warnings.join('; ') : null,
    parsed: {
      poNumber,
      sku,
      supplier,
      quantity: Number.isFinite(quantity) ? quantity : 0,
      expectedDate,
      unitPrice: unitPrice !== undefined && Number.isFinite(unitPrice) && unitPrice >= 0 ? unitPrice : undefined,
      carrier,
      trackingNumber,
      facilityCode,
    },
  };
}

/**
 * Neutralize Excel/CSV formula injection when exporting CSV error reports.
 */
export function sanitizeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
