export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type GeoRiskLevel = 'low' | 'medium' | 'high';
export type POStatus = 'draft' | 'on_track' | 'delayed' | 'critical' | 'received' | 'cancelled';
export type ReplenishmentStatus = 'in_transit' | 'delayed' | 'shortage' | 'healthy';

export interface ThresholdConfig {
  criticalDaysThreshold: number;
  warningDaysThreshold: number;
  poDelayAlertHours: number;
}

export function clamp(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function roundTo(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(fromIso.slice(0, 10) + 'T00:00:00Z');
  const toMs = Date.parse(toIso.slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function computeDaysOfCoverage(currentStock: number, dailyBurnRate: number): number | null {
  if (dailyBurnRate <= 0) return null;
  if (currentStock <= 0) return 0;
  return roundTo(currentStock / dailyBurnRate, 1);
}

export function classifyCoverageBucket(
  daysOfCoverage: number | null,
  thresholds: ThresholdConfig
): 'critical' | 'warning' | 'healthy' {
  if (daysOfCoverage === null) return 'healthy';
  if (daysOfCoverage < thresholds.criticalDaysThreshold) return 'critical';
  if (daysOfCoverage <= thresholds.warningDaysThreshold) return 'warning';
  return 'healthy';
}

function geoRiskPoints(geo: GeoRiskLevel): number {
  if (geo === 'high') return 85;
  if (geo === 'medium') return 45;
  return 10;
}

function financialRatingPoints(rating: string): number {
  const norm = rating.trim().toUpperCase();
  if (norm.startsWith('AAA')) return 5;
  if (norm.startsWith('AA')) return 12;
  if (norm.startsWith('A')) return 25;
  if (norm.startsWith('BBB')) return 50;
  if (norm.startsWith('BB')) return 70;
  if (norm.startsWith('B')) return 85;
  return 95;
}

export function mapScoreToRiskLevel(score: number): RiskLevel {
  if (score >= 75) return 'critical';
  if (score >= 55) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

export interface SupplierScoreInput {
  onTimeDeliveryRate: number;
  qualityScore: number;
  capacityUtilization: number;
  geopoliticalRisk: GeoRiskLevel;
  financialStabilityRating: string;
}

/**
 * Weighted linear supplier risk model (0-100):
 * 35% OTD miss + 25% capacity overload (>70%) + 20% quality deficit
 * + 15% geopolitical risk + 5% financial stability risk.
 */
export function computeSupplierRisk(input: SupplierScoreInput): {
  riskScore: number;
  riskLevel: RiskLevel;
} {
  const otdRisk = clamp(100 - input.onTimeDeliveryRate) * 2.2;
  const capacityRisk = clamp((input.capacityUtilization - 70) * 3.33);
  const qualityRisk = clamp((100 - input.qualityScore) * 4.0);
  const geoRisk = geoRiskPoints(input.geopoliticalRisk);
  const finRisk = financialRatingPoints(input.financialStabilityRating);

  const weighted =
    0.35 * clamp(otdRisk) +
    0.25 * capacityRisk +
    0.20 * qualityRisk +
    0.15 * geoRisk +
    0.05 * finRisk;

  const riskScore = Math.round(clamp(weighted));
  return { riskScore, riskLevel: mapScoreToRiskLevel(riskScore) };
}

export function computeCoverageUrgency(
  daysOfCoverage: number | null,
  thresholds: ThresholdConfig
): number {
  if (daysOfCoverage === null) return 0;
  if (daysOfCoverage <= 0) return 100;
  if (daysOfCoverage < thresholds.criticalDaysThreshold) {
    const ratio = daysOfCoverage / Math.max(0.5, thresholds.criticalDaysThreshold);
    return clamp(100 - ratio * 22);
  }
  if (daysOfCoverage <= thresholds.warningDaysThreshold) {
    const span = Math.max(1, thresholds.warningDaysThreshold - thresholds.criticalDaysThreshold);
    const ratio = (daysOfCoverage - thresholds.criticalDaysThreshold) / span;
    return clamp(75 - ratio * 35);
  }
  const extra = daysOfCoverage - thresholds.warningDaysThreshold;
  return clamp(35 - extra * 1.1, 5, 35);
}

export interface MaterialRiskInput {
  daysOfCoverage: number | null;
  worstInboundPoRisk: number;
  primarySupplierRiskScore: number;
  alternateSuppliersAvailable: number;
  hasDelayedOrCriticalPo: boolean;
  hasInTransitPo: boolean;
  thresholds: ThresholdConfig;
}

/**
 * Material composite risk model (0-100):
 * 45% coverage urgency + 25% worst inbound PO risk + 20% primary supplier risk
 * + 10% single-source penalty.
 */
export function computeMaterialRisk(input: MaterialRiskInput): {
  riskScore: number;
  replenishmentStatus: ReplenishmentStatus;
} {
  const coverageUrgency = computeCoverageUrgency(input.daysOfCoverage, input.thresholds);
  const singleSourcePenalty =
    input.alternateSuppliersAvailable <= 0
      ? 100
      : input.alternateSuppliersAvailable === 1
      ? 50
      : 10;

  const weighted =
    0.45 * coverageUrgency +
    0.25 * clamp(input.worstInboundPoRisk) +
    0.20 * clamp(input.primarySupplierRiskScore) +
    0.10 * singleSourcePenalty;

  const riskScore = Math.round(clamp(weighted));
  const bucket = classifyCoverageBucket(input.daysOfCoverage, input.thresholds);

  let replenishmentStatus: ReplenishmentStatus = 'healthy';
  if (bucket === 'critical' && (input.hasDelayedOrCriticalPo || (input.daysOfCoverage ?? 99) < 5)) {
    replenishmentStatus = input.hasDelayedOrCriticalPo && (input.daysOfCoverage ?? 99) >= 5
      ? 'delayed'
      : 'shortage';
  } else if (input.hasDelayedOrCriticalPo) {
    replenishmentStatus = 'delayed';
  } else if (bucket === 'warning' && input.hasInTransitPo) {
    replenishmentStatus = 'in_transit';
  } else if (bucket === 'warning') {
    replenishmentStatus = 'delayed';
  }

  return { riskScore, replenishmentStatus };
}

export interface PurchaseOrderRiskInput {
  expectedDeliveryDate: string;
  revisedDeliveryDate: string;
  currentStatus: POStatus;
  materialCoverageDays: number | null;
  supplierRiskScore: number;
  thresholds: ThresholdConfig;
}

export function computePurchaseOrderRisk(input: PurchaseOrderRiskInput): {
  delayDays: number;
  riskScore: number;
  derivedStatus: POStatus;
} {
  if (input.currentStatus === 'received' || input.currentStatus === 'cancelled') {
    return { delayDays: 0, riskScore: 8, derivedStatus: input.currentStatus };
  }
  if (input.currentStatus === 'draft') {
    return { delayDays: 0, riskScore: 15, derivedStatus: 'draft' };
  }

  const delayDays = Math.max(0, diffDaysIso(input.expectedDeliveryDate, input.revisedDeliveryDate));
  const delayFactor = clamp(delayDays * 5.2);
  const coverageFactor = computeCoverageUrgency(input.materialCoverageDays, input.thresholds);
  const weighted =
    0.40 * delayFactor +
    0.35 * coverageFactor +
    0.25 * clamp(input.supplierRiskScore);

  const riskScore = Math.round(clamp(weighted));
  const alertDays = Math.max(1, input.thresholds.poDelayAlertHours / 24);

  let derivedStatus: POStatus = 'on_track';
  if (riskScore >= 80 || delayDays >= 14) {
    derivedStatus = 'critical';
  } else if (delayDays >= alertDays || riskScore >= 50) {
    derivedStatus = 'delayed';
  }

  return { delayDays, riskScore, derivedStatus };
}

export function computeFinancialExposureUsd(
  delayDays: number,
  daysOfCoverage: number | null,
  impactedDailyRevenueAtRiskUsd: number,
  thresholds: ThresholdConfig
): number {
  if (impactedDailyRevenueAtRiskUsd <= 0) return 0;
  if (delayDays <= 0 && (daysOfCoverage === null || daysOfCoverage > thresholds.warningDaysThreshold)) {
    return 0;
  }
  const bufferDays = daysOfCoverage ?? thresholds.warningDaysThreshold;
  const shortfallDays = Math.max(
    0,
    delayDays > 0 ? delayDays - Math.max(0, bufferDays - thresholds.criticalDaysThreshold) : 0
  );
  const effectiveDays = Math.max(
    shortfallDays,
    bufferDays < thresholds.criticalDaysThreshold ? thresholds.criticalDaysThreshold - bufferDays : 0
  );
  return Math.round(clamp(effectiveDays, 0, 30) * impactedDailyRevenueAtRiskUsd);
}

/**
 * Statistical anomaly check using Z-score & EWMA baseline.
 * Flags sudden spikes in daily burn rate or supplier lead time without ML cold-start.
 */
export function detectSpikeAnomaly(
  history: number[],
  latestValue: number,
  zThreshold = 2.5
): { isAnomaly: boolean; zScore: number; ewma: number } {
  if (history.length < 3) {
    return { isAnomaly: false, zScore: 0, ewma: latestValue };
  }
  const mean = history.reduce((sum, v) => sum + v, 0) / history.length;
  const variance = history.reduce((sum, v) => sum + (v - mean) ** 2, 0) / history.length;
  const stdDev = Math.sqrt(variance);
  const alpha = 0.3;
  let ewma = history[0];
  for (let i = 1; i < history.length; i += 1) {
    ewma = alpha * history[i] + (1 - alpha) * ewma;
  }
  const zScore = stdDev > 0 ? (latestValue - mean) / stdDev : 0;
  return {
    isAnomaly: Math.abs(zScore) >= zThreshold,
    zScore: roundTo(zScore, 2),
    ewma: roundTo(ewma, 2),
  };
}
