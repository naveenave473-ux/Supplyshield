import type { FastifyInstance } from 'fastify';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { diffDaysIso, roundTo } from '../engine/riskScoring.js';
import { simulateInventoryDepletion } from '../engine/forecasting.js';
import { getOrgThresholds, recalculateOrganization } from '../services/recalculate.js';

export function registerOverviewRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/overview/summary', { preHandler: [authenticate] }, async (req) => {
    const orgId = req.authUser!.orgId;
    const thresholds = getOrgThresholds(db, orgId);

    const poRows = db.raw
      .prepare(
        `SELECT po.id, po.po_number, po.status, po.total_value_usd,
                po.expected_delivery_date, po.revised_delivery_date,
                s.name AS supplier_name
         FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id
         WHERE po.organization_id = ? AND po.status != 'cancelled'`
      )
      .all(orgId) as Array<{
      id: string;
      po_number: string;
      status: string;
      total_value_usd: number;
      expected_delivery_date: string;
      revised_delivery_date: string;
      supplier_name: string;
    }>;

    const totalOrders = poRows.length;
    const openOrders = poRows.filter((p) => p.status !== 'received' && p.status !== 'draft').length;
    const totalSpendUsd = Math.round(poRows.reduce((sum, p) => sum + p.total_value_usd, 0));
    const delayedOnlyCount = poRows.filter((p) => p.status === 'delayed').length;
    const criticalPoCount = poRows.filter((p) => p.status === 'critical').length;
    const delayedOrCritical = poRows.filter((p) => p.status === 'delayed' || p.status === 'critical');
    const avgSlippageDays =
      delayedOrCritical.length > 0
        ? roundTo(
            delayedOrCritical.reduce(
              (sum, p) => sum + Math.max(0, diffDaysIso(p.expected_delivery_date, p.revised_delivery_date)),
              0
            ) / delayedOrCritical.length,
            1
          )
        : 0;

    const matCounts = db.raw
      .prepare(
        `SELECT
           COUNT(*) AS total_skus,
           SUM(CASE WHEN days_of_coverage IS NOT NULL AND days_of_coverage < ? THEN 1 ELSE 0 END) AS critical_count,
           SUM(CASE WHEN days_of_coverage IS NOT NULL AND days_of_coverage >= ? AND days_of_coverage <= ? THEN 1 ELSE 0 END) AS warning_count,
           SUM(CASE WHEN replenishment_status IN ('shortage','delayed') THEN 1 ELSE 0 END) AS at_risk_status_count
         FROM materials WHERE organization_id = ?`
      )
      .get(
        thresholds.criticalDaysThreshold,
        thresholds.criticalDaysThreshold,
        thresholds.warningDaysThreshold,
        orgId
      ) as {
      total_skus: number;
      critical_count: number;
      warning_count: number;
      at_risk_status_count: number;
    };

    const supplierCount = (
      db.raw
        .prepare('SELECT COUNT(*) AS cnt FROM suppliers WHERE organization_id = ? AND is_alternate_only = 0')
        .get(orgId) as { cnt: number }
    ).cnt;

    const recSummary = db.raw
      .prepare(
        `SELECT COUNT(*) AS active_count, COALESCE(SUM(potential_savings_usd), 0) AS total_savings
         FROM recommendations WHERE organization_id = ? AND status = 'active'`
      )
      .get(orgId) as { active_count: number; total_savings: number };

    const topRec = db.raw
      .prepare(
        `SELECT r.id, r.code, r.title, r.confidence, r.potential_savings_usd,
                r.lead_time_improvement_days, r.capacity_available_label,
                s.name AS recommended_supplier_name, m.name AS material_name
         FROM recommendations r
         JOIN suppliers s ON s.id = r.recommended_supplier_id
         JOIN materials m ON m.id = r.material_id
         WHERE r.organization_id = ? AND r.status = 'active'
         ORDER BY r.impact_score DESC LIMIT 1`
      )
      .get(orgId) as Record<string, unknown> | undefined;

    const latestExposureRow = db.raw
      .prepare(
        `SELECT exposure_value_usd FROM daily_risk_metrics
         WHERE organization_id = ? AND period_kind = 'week'
         ORDER BY sort_order DESC LIMIT 1`
      )
      .get(orgId) as { exposure_value_usd: number } | undefined;

    const upcomingDeliveries = poRows
      .filter((p) => p.status !== 'received' && p.status !== 'draft')
      .sort((a, b) => a.revised_delivery_date.localeCompare(b.revised_delivery_date))
      .slice(0, 4)
      .map((p) => ({
        id: p.id,
        poNumber: p.po_number,
        supplierName: p.supplier_name,
        status: p.status,
        revisedDeliveryDate: p.revised_delivery_date,
        totalValue: p.total_value_usd,
      }));

    const highestRiskSuppliers = db.raw
      .prepare(
        `SELECT id, name, risk_level, risk_score, on_time_delivery_rate, lead_time_days
         FROM suppliers
         WHERE organization_id = ? AND is_alternate_only = 0 AND risk_level IN ('critical','high')
         ORDER BY risk_score DESC LIMIT 3`
      )
      .all(orgId)
      .map((s) => {
        const row = s as Record<string, unknown>;
        return {
          id: row.id,
          name: row.name,
          riskLevel: row.risk_level,
          riskScore: row.risk_score,
          onTimeDeliveryRate: row.on_time_delivery_rate,
          leadTimeDays: row.lead_time_days,
        };
      });

    return {
      kpis: {
        totalPurchaseOrders: totalOrders,
        openPurchaseOrders: openOrders,
        totalSpendUsd,
        atRiskMaterials: matCounts.critical_count + matCounts.warning_count,
        criticalMaterials: matCounts.critical_count,
        warningMaterials: matCounts.warning_count,
        delayedDeliveries: delayedOnlyCount,
        criticalDeliveries: criticalPoCount,
        delayedOrCriticalCount: delayedOrCritical.length,
        avgSlippageDays,
        estimatedExposureUsd: Math.round(latestExposureRow?.exposure_value_usd ?? 0),
        connectedSuppliers: supplierCount,
        monitoredSkus: matCounts.total_skus,
        activeRecommendations: recSummary.active_count,
        totalProtectedValueUsd: Math.round(recSummary.total_savings),
      },
      badges: {
        purchaseOrdersDelayed: delayedOnlyCount,
        purchaseOrdersCritical: criticalPoCount,
        inventoryStatus: matCounts.critical_count > 0 ? 'Critical' : matCounts.warning_count > 0 ? 'Warning' : 'Healthy',
        monitoredSuppliers: supplierCount,
        activePlans: recSummary.active_count,
      },
      topRecommendation: topRec
        ? {
            id: topRec.id,
            code: topRec.code,
            title: topRec.title,
            confidence: topRec.confidence,
            potentialSavings: topRec.potential_savings_usd,
            leadTimeImprovementDays: topRec.lead_time_improvement_days,
            capacityAvailable: topRec.capacity_available_label,
            recommendedSupplier: topRec.recommended_supplier_name,
            materialName: topRec.material_name,
          }
        : null,
      upcomingDeliveries,
      highestRiskSuppliers,
      thresholds,
      integrityPct: 99.8,
    };
  });

  app.get('/api/v1/overview/charts', { preHandler: [authenticate] }, async (req) => {
    const orgId = req.authUser!.orgId;

    const deliveryPerformance = db.raw
      .prepare(
        `SELECT period_label AS month, on_time_rate_pct AS onTime, delayed_rate_pct AS delayed
         FROM daily_risk_metrics
         WHERE organization_id = ? AND period_kind = 'month'
         ORDER BY sort_order ASC`
      )
      .all(orgId)
      .map((r) => {
        const row = r as { month: string; onTime: number; delayed: number };
        const sla = (
          db.raw
            .prepare('SELECT sla_on_time_target_pct FROM workspace_settings WHERE organization_id = ?')
            .get(orgId) as { sla_on_time_target_pct: number } | undefined
        )?.sla_on_time_target_pct ?? 95;
        return { month: row.month, onTime: row.onTime, delayed: row.delayed, target: sla };
      });

    const riskBuckets = db.raw
      .prepare(
        `SELECT risk_level, COUNT(*) AS cnt
         FROM suppliers
         WHERE organization_id = ? AND is_alternate_only = 0
         GROUP BY risk_level`
      )
      .all(orgId) as Array<{ risk_level: string; cnt: number }>;

    const totalSup = Math.max(1, riskBuckets.reduce((sum, r) => sum + r.cnt, 0));
    const countFor = (lvl: string) => riskBuckets.find((r) => r.risk_level === lvl)?.cnt ?? 0;

    const supplierRiskDistribution = [
      { name: 'Low Risk', value: Math.round((countFor('low') / totalSup) * 100), count: countFor('low'), color: '#0FD3F2' },
      { name: 'Medium Risk', value: Math.round((countFor('medium') / totalSup) * 100), count: countFor('medium'), color: '#007CB8' },
      { name: 'High Risk', value: Math.round((countFor('high') / totalSup) * 100), count: countFor('high'), color: '#4C128A' },
      { name: 'Critical Risk', value: Math.round((countFor('critical') / totalSup) * 100), count: countFor('critical'), color: '#921CC0' },
    ];

    const aggStock = db.raw
      .prepare(
        `SELECT COALESCE(SUM(current_stock), 0) AS stock,
                COALESCE(SUM(daily_burn_rate), 0) AS burn,
                COALESCE(SUM(safety_stock), 0) AS safety
         FROM materials WHERE organization_id = ? AND sku != 'CAP-MLCC-100UF-0805'`
      )
      .get(orgId) as { stock: number; burn: number; safety: number };

    const sim = simulateInventoryDepletion({
      initialStock: aggStock.stock,
      dailyBurnRate: aggStock.burn,
      safetyThreshold: aggStock.safety,
      days: 30,
      sampleEvery: 5,
    });

    const shortageExposureTrend = db.raw
      .prepare(
        `SELECT period_label AS week, exposure_value_usd AS exposureValue,
                mitigated_value_usd AS mitigatedValue, at_risk_items_count AS atRiskItems
         FROM daily_risk_metrics
         WHERE organization_id = ? AND period_kind = 'week'
         ORDER BY sort_order ASC`
      )
      .all(orgId);

    const riskSparkline = db.raw
      .prepare(
        `SELECT period_label AS day, avg_risk_score AS val
         FROM daily_risk_metrics
         WHERE organization_id = ? AND period_kind = 'day'
         ORDER BY sort_order ASC`
      )
      .all(orgId);

    return {
      deliveryPerformance,
      supplierRiskDistribution,
      inventoryCoverageDemand: sim.points,
      shortageExposureTrend,
      riskSparkline,
    };
  });

  app.post(
    '/api/v1/overview/refresh',
    { preHandler: [authenticate, requireRole('admin', 'buyer', 'analyst')] },
    async (req) => {
      const summary = recalculateOrganization(db, req.authUser!.orgId, { events, emitAlerts: true });
      return { ok: true, summary, refreshedAt: new Date().toISOString() };
    }
  );
}
