import crypto from 'node:crypto';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import {
  computeDaysOfCoverage,
  computeFinancialExposureUsd,
  computeMaterialRisk,
  computePurchaseOrderRisk,
  computeSupplierRisk,
  type GeoRiskLevel,
  type POStatus,
  type ThresholdConfig,
} from '../engine/riskScoring.js';

export interface RecalculationSummary {
  suppliersUpdated: number;
  materialsUpdated: number;
  purchaseOrdersUpdated: number;
  criticalMaterialsCount: number;
  warningMaterialsCount: number;
  totalExposureUsd: number;
}

export function getOrgThresholds(db: DatabaseClient, orgId: string): ThresholdConfig {
  const row = db.raw
    .prepare(
      'SELECT critical_days_threshold, warning_days_threshold, po_delay_alert_hours FROM workspace_settings WHERE organization_id = ?'
    )
    .get(orgId) as
    | {
        critical_days_threshold: number;
        warning_days_threshold: number;
        po_delay_alert_hours: number;
      }
    | undefined;

  return {
    criticalDaysThreshold: row?.critical_days_threshold ?? 7,
    warningDaysThreshold: row?.warning_days_threshold ?? 14,
    poDelayAlertHours: row?.po_delay_alert_hours ?? 48,
  };
}

export function recalculateOrganization(
  db: DatabaseClient,
  orgId: string,
  options: { events?: RealtimeEventHub; emitAlerts?: boolean } = {}
): RecalculationSummary {
  const thresholds = getOrgThresholds(db, orgId);
  const emitAlerts = options.emitAlerts ?? true;

  let suppliersUpdated = 0;
  let materialsUpdated = 0;
  let purchaseOrdersUpdated = 0;
  let criticalMaterialsCount = 0;
  let warningMaterialsCount = 0;
  let totalExposureUsd = 0;

  const newNotifications: Array<{
    id: string;
    title: string;
    description: string;
    type: 'critical' | 'warning';
    linkTo: string;
    entityType: string;
    entityId: string;
  }> = [];

  db.transaction(() => {
    // 1. Recalculate supplier risk scores & levels
    const supplierRows = db.raw
      .prepare(
        `SELECT id, on_time_delivery_rate, quality_score, capacity_utilization,
                geopolitical_risk, financial_stability_rating
         FROM suppliers WHERE organization_id = ?`
      )
      .all(orgId) as Array<{
      id: string;
      on_time_delivery_rate: number;
      quality_score: number;
      capacity_utilization: number;
      geopolitical_risk: GeoRiskLevel;
      financial_stability_rating: string;
    }>;

    const supplierScoreMap = new Map<string, number>();
    const updateSupplier = db.raw.prepare(
      `UPDATE suppliers SET risk_score = ?, risk_level = ?, updated_at = datetime('now') WHERE id = ?`
    );

    for (const s of supplierRows) {
      const { riskScore, riskLevel } = computeSupplierRisk({
        onTimeDeliveryRate: s.on_time_delivery_rate,
        qualityScore: s.quality_score,
        capacityUtilization: s.capacity_utilization,
        geopoliticalRisk: s.geopolitical_risk,
        financialStabilityRating: s.financial_stability_rating,
      });
      supplierScoreMap.set(s.id, riskScore);
      updateSupplier.run(riskScore, riskLevel, s.id);
      suppliersUpdated += 1;
    }

    // 2. Load materials & primary suppliers & alternate counts
    const materialRows = db.raw
      .prepare(
        `SELECT id, sku, name, current_stock, daily_burn_rate, days_of_coverage
         FROM materials WHERE organization_id = ?`
      )
      .all(orgId) as Array<{
      id: string;
      sku: string;
      name: string;
      current_stock: number;
      daily_burn_rate: number;
      days_of_coverage: number | null;
    }>;

    const primaryMap = new Map<string, string>();
    const altCountMap = new Map<string, number>();
    const smRows = db.raw
      .prepare(
        `SELECT sm.material_id, sm.supplier_id, sm.is_primary
         FROM supplier_materials sm
         JOIN suppliers s ON s.id = sm.supplier_id
         WHERE s.organization_id = ?`
      )
      .all(orgId) as Array<{ material_id: string; supplier_id: string; is_primary: number }>;

    for (const sm of smRows) {
      if (sm.is_primary === 1) {
        primaryMap.set(sm.material_id, sm.supplier_id);
      } else {
        altCountMap.set(sm.material_id, (altCountMap.get(sm.material_id) ?? 0) + 1);
      }
    }

    const materialCoverageMap = new Map<string, number | null>();
    for (const m of materialRows) {
      materialCoverageMap.set(m.id, computeDaysOfCoverage(m.current_stock, m.daily_burn_rate));
    }

    // 3. Recalculate purchase orders
    const poRows = db.raw
      .prepare(
        `SELECT id, po_number, supplier_id, material_id, status, expected_delivery_date, revised_delivery_date
         FROM purchase_orders WHERE organization_id = ?`
      )
      .all(orgId) as Array<{
      id: string;
      po_number: string;
      supplier_id: string;
      material_id: string;
      status: POStatus;
      expected_delivery_date: string;
      revised_delivery_date: string;
    }>;

    const worstPoRiskByMat = new Map<string, number>();
    const maxDelayByMat = new Map<string, number>();
    const hasDelayedByMat = new Map<string, boolean>();
    const hasInTransitByMat = new Map<string, boolean>();
    const updatePO = db.raw.prepare(
      `UPDATE purchase_orders SET risk_score = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
    );

    for (const po of poRows) {
      const { delayDays, riskScore, derivedStatus } = computePurchaseOrderRisk({
        expectedDeliveryDate: po.expected_delivery_date,
        revisedDeliveryDate: po.revised_delivery_date,
        currentStatus: po.status,
        materialCoverageDays: materialCoverageMap.get(po.material_id) ?? null,
        supplierRiskScore: supplierScoreMap.get(po.supplier_id) ?? 30,
        thresholds,
      });

      updatePO.run(riskScore, derivedStatus, po.id);
      purchaseOrdersUpdated += 1;

      if (derivedStatus !== 'received' && derivedStatus !== 'cancelled' && derivedStatus !== 'draft') {
        hasInTransitByMat.set(po.material_id, true);
        worstPoRiskByMat.set(
          po.material_id,
          Math.max(worstPoRiskByMat.get(po.material_id) ?? 0, riskScore)
        );
        maxDelayByMat.set(
          po.material_id,
          Math.max(maxDelayByMat.get(po.material_id) ?? 0, delayDays)
        );
        if (derivedStatus === 'delayed' || derivedStatus === 'critical') {
          hasDelayedByMat.set(po.material_id, true);
        }
      }
    }

    // 4. Load daily revenue at risk per material from impacted production lines
    const lineExposureRows = db.raw
      .prepare(
        `SELECT mpl.material_id, SUM(pl.daily_revenue_at_risk_usd) AS daily_risk
         FROM material_production_lines mpl
         JOIN production_lines pl ON pl.id = mpl.production_line_id
         JOIN facilities f ON f.id = pl.facility_id
         WHERE f.organization_id = ?
         GROUP BY mpl.material_id`
      )
      .all(orgId) as Array<{ material_id: string; daily_risk: number }>;

    const lineRiskMap = new Map(lineExposureRows.map((r) => [r.material_id, r.daily_risk ?? 0]));

    // 5. Update materials & compute total exposure
    const updateMaterial = db.raw.prepare(
      `UPDATE materials
       SET days_of_coverage = ?, risk_score = ?, replenishment_status = ?, updated_at = datetime('now')
       WHERE id = ?`
    );

    for (const m of materialRows) {
      const days = materialCoverageMap.get(m.id) ?? null;
      const primarySupplierId = primaryMap.get(m.id);
      const { riskScore, replenishmentStatus } = computeMaterialRisk({
        daysOfCoverage: days,
        worstInboundPoRisk: worstPoRiskByMat.get(m.id) ?? 0,
        primarySupplierRiskScore: primarySupplierId ? (supplierScoreMap.get(primarySupplierId) ?? 20) : 20,
        alternateSuppliersAvailable: altCountMap.get(m.id) ?? 0,
        hasDelayedOrCriticalPo: hasDelayedByMat.get(m.id) ?? false,
        hasInTransitPo: hasInTransitByMat.get(m.id) ?? false,
        thresholds,
      });

      const prevDays = m.days_of_coverage;
      updateMaterial.run(days, riskScore, replenishmentStatus, m.id);
      materialsUpdated += 1;

      if (days !== null && days < thresholds.criticalDaysThreshold) {
        criticalMaterialsCount += 1;
        if (
          emitAlerts &&
          (prevDays === null || prevDays >= thresholds.criticalDaysThreshold)
        ) {
          newNotifications.push({
            id: `NOTIF-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            title: `Critical Coverage Alert: ${m.sku}`,
            description: `${m.name} dropped to ${days} days of coverage (threshold: ${thresholds.criticalDaysThreshold}d).`,
            type: 'critical',
            linkTo: '/inventory-risks',
            entityType: 'material',
            entityId: m.id,
          });
        }
      } else if (days !== null && days <= thresholds.warningDaysThreshold) {
        warningMaterialsCount += 1;
      }

      totalExposureUsd += computeFinancialExposureUsd(
        maxDelayByMat.get(m.id) ?? 0,
        days,
        lineRiskMap.get(m.id) ?? 0,
        thresholds
      );
    }

    // Persist any newly crossed threshold alerts
    if (newNotifications.length > 0) {
      const insertNotif = db.raw.prepare(`
        INSERT INTO notifications (id, organization_id, title, description, type, link_to, entity_type, entity_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const n of newNotifications) {
        insertNotif.run(n.id, orgId, n.title, n.description, n.type, n.linkTo, n.entityType, n.entityId);
      }
    }
  });

  if (options.events) {
    options.events.publish(orgId, 'risk.recalculated', {
      suppliersUpdated,
      materialsUpdated,
      purchaseOrdersUpdated,
      criticalMaterialsCount,
      warningMaterialsCount,
      totalExposureUsd,
    });
    for (const n of newNotifications) {
      options.events.publish(orgId, 'notification.created', { notification: n });
    }
  }

  return {
    suppliersUpdated,
    materialsUpdated,
    purchaseOrdersUpdated,
    criticalMaterialsCount,
    warningMaterialsCount,
    totalExposureUsd,
  };
}
