import { clamp, roundTo } from './riskScoring.js';

export interface AlternateCandidate {
  supplierId: string;
  supplierName: string;
  supplierLocation: string;
  supplierRiskScore: number;
  leadTimeDays: number;
  quotedUnitPriceUsd: number;
  compatibilityScore: number;
  standbyCapacityUnits: number;
  standbyCapacityLabel: string;
  amlReference?: string | null;
}

export interface PrimarySourcingContext {
  materialId: string;
  materialSku: string;
  materialName: string;
  currentSupplierId: string;
  currentSupplierName: string;
  currentLeadTimeDays: number;
  currentUnitCostUsd: number;
  delayDays: number;
  daysOfCoverage: number | null;
  exposureUsd: number;
}

export interface RankedMitigationCandidate {
  candidate: AlternateCandidate;
  impactScore: number;
  confidence: number;
  costVariancePercent: number;
  leadTimeImprovementDays: number;
  potentialSavingsUsd: number;
  rationale: string[];
}

/**
 * Multi-Criteria Decision Analysis (MCDA) scorer for alternate AVL suppliers.
 * Filters hard constraints (compatibility >= 90%, positive capacity) then computes
 * weighted normalized utility over lead-time reduction, cost variance, spec match,
 * standby capacity, and supplier risk.
 */
export function rankAlternateSuppliers(
  context: PrimarySourcingContext,
  candidates: AlternateCandidate[]
): RankedMitigationCandidate[] {
  const eligible = candidates.filter(
    (c) =>
      c.supplierId !== context.currentSupplierId &&
      c.compatibilityScore >= 90 &&
      c.standbyCapacityUnits > 0
  );

  if (eligible.length === 0) return [];

  return eligible
    .map((c) => {
      const leadTimeImprovementDays = Math.max(0, context.currentLeadTimeDays - c.leadTimeDays);
      const costVariancePercent =
        context.currentUnitCostUsd > 0
          ? roundTo(((c.quotedUnitPriceUsd - context.currentUnitCostUsd) / context.currentUnitCostUsd) * 100, 1)
          : 0;

      // Normalized utility criteria (0-100)
      const leadUtility = clamp((leadTimeImprovementDays / Math.max(1, context.currentLeadTimeDays)) * 120);
      const costUtility = clamp(70 - costVariancePercent * 4.5);
      const compatUtility = clamp((c.compatibilityScore - 85) * 6.67);
      const safetyUtility = clamp(100 - c.supplierRiskScore);
      const capacityUtility = clamp(Math.log10(Math.max(10, c.standbyCapacityUnits)) * 22);

      const impactScore = Math.round(
        clamp(
          0.35 * leadUtility +
            0.20 * costUtility +
            0.20 * compatUtility +
            0.15 * safetyUtility +
            0.10 * capacityUtility
        )
      );

      const confidence = Math.round(
        clamp(0.45 * c.compatibilityScore + 0.35 * safetyUtility + 0.20 * (c.amlReference ? 95 : 70))
      );

      const savingsRatio = clamp(0.45 + leadUtility / 220, 0.35, 0.92);
      const potentialSavingsUsd = Math.round(
        Math.max(context.exposureUsd * savingsRatio, Math.max(1, leadTimeImprovementDays) * 4500)
      );

      const rationale: string[] = [
        `${context.currentSupplierName} is showing ${context.delayDays > 0 ? `${context.delayDays}-day delivery slippage` : 'elevated shortage risk'}${context.daysOfCoverage !== null ? ` with ${context.daysOfCoverage} days of coverage remaining.` : '.'}`,
        `${c.supplierName} (${c.supplierLocation}) reports ${c.standbyCapacityLabel} with ${c.compatibilityScore}% spec compatibility${c.amlReference ? ` on ${c.amlReference}` : ''}.`,
        `Lead time improvement of ${leadTimeImprovementDays} days (${context.currentLeadTimeDays}d → ${c.leadTimeDays}d).`,
        `Estimated unit price variance is ${costVariancePercent > 0 ? '+' : ''}${costVariancePercent}% while protecting approximately $${potentialSavingsUsd.toLocaleString()} in production exposure.`,
      ];

      return {
        candidate: c,
        impactScore,
        confidence,
        costVariancePercent,
        leadTimeImprovementDays,
        potentialSavingsUsd,
        rationale,
      };
    })
    .sort((a, b) => b.impactScore - a.impactScore);
}
