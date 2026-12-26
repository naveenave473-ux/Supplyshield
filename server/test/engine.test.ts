import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCoverageBucket,
  computeDaysOfCoverage,
  computeMaterialRisk,
  computePurchaseOrderRisk,
  computeSupplierRisk,
  detectSpikeAnomaly,
} from '../src/engine/riskScoring.js';
import { simulateInventoryDepletion } from '../src/engine/forecasting.js';
import { rankAlternateSuppliers } from '../src/engine/mitigation.js';
import {
  detectColumnMapping,
  parseCsv,
  sanitizeCsvCell,
  validateImportRow,
} from '../src/engine/csvParser.js';
import { renderTemplateText } from '../src/engine/templateRenderer.js';
import { computeRingPosition, propagateFactoryRisk } from '../src/engine/networkGraph.js';

const thresholds = { criticalDaysThreshold: 7, warningDaysThreshold: 14, poDelayAlertHours: 48 };

describe('riskScoring engine', () => {
  it('computes days of coverage and buckets accurately', () => {
    assert.equal(computeDaysOfCoverage(1420, 310), 4.6);
    assert.equal(computeDaysOfCoverage(500, 0), null);
    assert.equal(classifyCoverageBucket(4.6, thresholds), 'critical');
    assert.equal(classifyCoverageBucket(9.4, thresholds), 'warning');
    assert.equal(classifyCoverageBucket(33.5, thresholds), 'healthy');
  });

  it('scores critical vs healthy suppliers appropriately', () => {
    const risky = computeSupplierRisk({
      onTimeDeliveryRate: 64,
      qualityScore: 89.5,
      capacityUtilization: 98.2,
      geopoliticalRisk: 'high',
      financialStabilityRating: 'BBB',
    });
    const healthy = computeSupplierRisk({
      onTimeDeliveryRate: 96,
      qualityScore: 99,
      capacityUtilization: 72,
      geopoliticalRisk: 'low',
      financialStabilityRating: 'AAA',
    });
    assert.ok(risky.riskScore >= 70);
    assert.ok(healthy.riskScore < 20);
    assert.equal(healthy.riskLevel, 'low');
  });

  it('escalates delayed POs and computes material risk', () => {
    const po = computePurchaseOrderRisk({
      expectedDeliveryDate: '2026-10-18',
      revisedDeliveryDate: '2026-11-04',
      currentStatus: 'on_track',
      materialCoverageDays: 4.6,
      supplierRiskScore: 80,
      thresholds,
    });
    assert.equal(po.delayDays, 17);
    assert.equal(po.derivedStatus, 'critical');

    const mat = computeMaterialRisk({
      daysOfCoverage: 4.6,
      worstInboundPoRisk: po.riskScore,
      primarySupplierRiskScore: 80,
      alternateSuppliersAvailable: 1,
      hasDelayedOrCriticalPo: true,
      hasInTransitPo: true,
      thresholds,
    });
    assert.ok(mat.riskScore >= 75);
    assert.equal(mat.replenishmentStatus, 'shortage');
  });

  it('detects statistical spike anomalies', () => {
    const normal = detectSpikeAnomaly([100, 102, 98, 101, 99, 100], 103);
    const spike = detectSpikeAnomaly([100, 102, 98, 101, 99, 100], 180);
    assert.equal(normal.isAnomaly, false);
    assert.equal(spike.isAnomaly, true);
    assert.ok(spike.zScore > 2.5);
  });
});

describe('forecasting & mitigation engines', () => {
  it('simulates depletion and detects stockout day', () => {
    const result = simulateInventoryDepletion({
      initialStock: 1000,
      dailyBurnRate: 200,
      safetyThreshold: 500,
      days: 10,
      referenceDate: '2026-10-01',
    });
    assert.equal(result.safetyBreachDay, 3);
    assert.equal(result.stockoutDay, 5);
  });

  it('ranks faster, compatible alternates higher via MCDA', () => {
    const ranked = rankAlternateSuppliers(
      {
        materialId: 'MAT-3301',
        materialSku: 'MCU-STM32-H743',
        materialName: 'STM32 MCU',
        currentSupplierId: 'SUP-001',
        currentSupplierName: 'Kyoto Nano-Silicon Ltd',
        currentLeadTimeDays: 45,
        currentUnitCostUsd: 14.8,
        delayDays: 17,
        daysOfCoverage: 4.6,
        exposureUsd: 340000,
      },
      [
        {
          supplierId: 'SUP-ALT-01',
          supplierName: 'Alps Alpine Semi',
          supplierLocation: 'Osaka',
          supplierRiskScore: 15,
          leadTimeDays: 6,
          quotedUnitPriceUsd: 15.2,
          compatibilityScore: 98.4,
          standbyCapacityUnits: 14000,
          standbyCapacityLabel: '14,000 units on standby',
          amlReference: 'AML #8841',
        },
        {
          supplierId: 'SUP-ALT-BAD',
          supplierName: 'Incompatible Vendor',
          supplierLocation: 'Nowhere',
          supplierRiskScore: 40,
          leadTimeDays: 5,
          quotedUnitPriceUsd: 10,
          compatibilityScore: 70,
          standbyCapacityUnits: 5000,
          standbyCapacityLabel: '5,000 units',
        },
      ]
    );
    assert.equal(ranked.length, 1);
    assert.equal(ranked[0].candidate.supplierId, 'SUP-ALT-01');
    assert.equal(ranked[0].leadTimeImprovementDays, 39);
    assert.ok(ranked[0].potentialSavingsUsd > 100000);
  });
});

describe('csvParser, templates, and networkGraph', () => {
  it('parses RFC-4180 CSV, fuzzy-maps headers, validates rows, and sanitizes exports', () => {
    const csv = `\uFEFFPO_NUM,Part_Number,Vendor_Name,Qty,ETA\nPO-2026-99001,MCU-STM32-H743,"Kyoto Nano-Silicon Ltd",5000,2027-02-01\nPO-2026-99002,UNKNOWN-SKU,"Bad Vendor",-10,invalid`;
    const parsed = parseCsv(csv);
    assert.equal(parsed.rows.length, 2);

    const mapping = detectColumnMapping(parsed.headers);
    assert.equal(mapping.po_number, 'PO_NUM');
    assert.equal(mapping.sku, 'Part_Number');
    assert.equal(mapping.supplier, 'Vendor_Name');
    assert.equal(mapping.quantity, 'Qty');
    assert.equal(mapping.expected_date, 'ETA');

    const r1 = validateImportRow(parsed.rows[0], mapping, new Set(['MCU-STM32-H743']), new Map([['kyoto nano-silicon ltd', 45]]), '2026-11-01');
    const r2 = validateImportRow(parsed.rows[1], mapping, new Set(['MCU-STM32-H743']), new Map(), '2026-11-01');
    assert.equal(r1.status, 'warning'); // valid data, missing tracking code
    assert.equal(r2.status, 'error');
    assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  });

  it('interpolates template placeholders safely', () => {
    const rendered = renderTemplateText('PO {PO_NUMBER} covers {DAYS_COVERAGE} days.', {
      SUPPLIER_CONTACT: 'Kenji',
      SUPPLIER_NAME: 'Kyoto',
      PO_NUMBER: 'PO-1',
      ITEM_NAME: 'MCU',
      QUANTITY: '100',
      UNIT: 'pcs',
      EXPECTED_DATE: '2026-10-18',
      REVISED_DATE: '2026-11-04',
      DESTINATION_FACILITY: 'Detroit',
      DAYS_COVERAGE: '4.6',
      TOTAL_VALUE: '$100',
      SKU: 'SKU-1',
    });
    assert.equal(rendered, 'PO PO-1 covers 4.6 days.');
  });

  it('computes ring layout and propagates upstream critical risk to factory', () => {
    const pos = computeRingPosition(0, 4, 8, 2);
    assert.equal(pos[0], 8);
    assert.equal(pos[2], 0);

    const propagated = propagateFactoryRisk(
      [
        { id: 'f', entityId: 'f', name: 'F', role: 'factory', status: 'healthy', location: '', country: '', leadTime: 0, riskScore: 0, position: [0, 0, 0] },
        { id: 'm', entityId: 'm', name: 'M', role: 'material', status: 'critical', location: '', country: '', leadTime: 10, riskScore: 92, position: [1, 0, 0] },
        { id: 's', entityId: 's', name: 'S', role: 'supplier', status: 'critical', location: '', country: '', leadTime: 20, riskScore: 88, position: [2, 0, 0] },
      ],
      [
        { id: 'r1', fromNodeId: 's', toNodeId: 'm', status: 'critical', poNumber: 'PO-1', itemName: 'M', quantity: '1', estimatedDelayDays: 10, rootCause: '' },
        { id: 'r2', fromNodeId: 'm', toNodeId: 'f', status: 'critical', poNumber: 'PO-1', itemName: 'M', quantity: '1', estimatedDelayDays: 10, rootCause: '' },
      ]
    );
    assert.equal(propagated.factoryStatus, 'critical');
    assert.equal(propagated.factoryRiskScore, 92);
  });
});
