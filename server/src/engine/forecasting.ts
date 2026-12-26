import { diffDaysIso, roundTo } from './riskScoring.js';

export interface ScheduledReceipt {
  expectedDate: string; // YYYY-MM-DD (use revisedDeliveryDate)
  quantity: number;
}

export interface DepletionPoint {
  day: string;
  dayIndex: number;
  currentStock: number;
  projectedDemand: number;
  safetyThreshold: number;
  scheduledReceipt: number;
}

export interface DepletionSimulationResult {
  points: DepletionPoint[];
  stockoutDay: number | null;
  safetyBreachDay: number | null;
}

/**
 * Discrete-event forward inventory simulation:
 * S[t] = max(0, S[t-1] - b + R[t])
 */
export function simulateInventoryDepletion(params: {
  initialStock: number;
  dailyBurnRate: number;
  safetyThreshold: number;
  scheduledReceipts?: ScheduledReceipt[];
  days?: number;
  sampleEvery?: number;
  referenceDate?: string;
}): DepletionSimulationResult {
  const days = params.days ?? 30;
  const sampleEvery = params.sampleEvery ?? 1;
  const referenceDate = params.referenceDate ?? new Date().toISOString().slice(0, 10);

  const receiptsByDay = new Map<number, number>();
  for (const r of params.scheduledReceipts ?? []) {
    const offset = diffDaysIso(referenceDate, r.expectedDate);
    if (offset >= 1 && offset <= days) {
      receiptsByDay.set(offset, (receiptsByDay.get(offset) ?? 0) + r.quantity);
    }
  }

  let stock = Math.max(0, params.initialStock);
  let cumulativeDemand = 0;
  let stockoutDay: number | null = stock <= 0 ? 0 : null;
  let safetyBreachDay: number | null = stock < params.safetyThreshold ? 0 : null;

  const points: DepletionPoint[] = [];
  for (let d = 0; d <= days; d += 1) {
    const receipt = d === 0 ? 0 : (receiptsByDay.get(d) ?? 0);
    if (d > 0) {
      stock = Math.max(0, stock - params.dailyBurnRate + receipt);
      cumulativeDemand += params.dailyBurnRate;
    }

    if (stockoutDay === null && stock <= 0) stockoutDay = d;
    if (safetyBreachDay === null && stock < params.safetyThreshold) safetyBreachDay = d;

    if (d === 0 || d === days || d % sampleEvery === 0) {
      points.push({
        day: d === 0 ? 'Day 1' : `Day ${d}`,
        dayIndex: d,
        currentStock: Math.round(stock),
        projectedDemand: Math.round(
          d === 0 ? Math.max(params.dailyBurnRate * 10, params.safetyThreshold * 1.1) : cumulativeDemand + params.safetyThreshold * 0.6
        ),
        safetyThreshold: roundTo(params.safetyThreshold, 0),
        scheduledReceipt: Math.round(receipt),
      });
    }
  }

  return { points, stockoutDay, safetyBreachDay };
}
