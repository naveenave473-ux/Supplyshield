export type NetworkStatus = 'healthy' | 'delayed' | 'critical' | 'mitigation';

export interface NetworkNodeDTO {
  id: string;
  entityId: string;
  name: string;
  role: 'factory' | 'supplier' | 'material';
  status: NetworkStatus;
  location: string;
  country: string;
  leadTime: number;
  riskScore: number;
  position: [number, number, number];
  materialName?: string;
  activePoNumber?: string;
  disruptionSummary?: string;
  financialExposure?: string;
  category?: string;
}

export interface NetworkRouteDTO {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  status: NetworkStatus;
  poNumber: string;
  itemName: string;
  quantity: string;
  estimatedDelayDays: number;
  rootCause: string;
}

export interface LayoutOverride {
  entityType: 'factory' | 'supplier' | 'material';
  entityId: string;
  x: number;
  y: number;
  z: number;
}

/**
 * Deterministic concentric 3D auto-layout (used when no manual override exists):
 * - Factory at origin (0, 0, 0)
 * - Materials on inner ring (radius 4.0)
 * - Suppliers on outer ring (radius 8.0)
 */
export function computeRingPosition(
  index: number,
  total: number,
  radius: number,
  verticalWave = 2.4
): [number, number, number] {
  if (total <= 0) return [0, 0, 0];
  const angle = (index / total) * Math.PI * 2;
  const x = Math.round(Math.cos(angle) * radius * 100) / 100;
  const z = Math.round(Math.sin(angle) * radius * 100) / 100;
  const y = Math.round(Math.sin(angle * 2) * verticalWave * 100) / 100;
  return [x, y, z];
}

/**
 * DAG risk propagation from upstream suppliers -> materials -> central factory.
 * Returns factory inherited risk score & worst upstream status.
 */
export function propagateFactoryRisk(
  nodes: NetworkNodeDTO[],
  routes: NetworkRouteDTO[]
): { factoryRiskScore: number; factoryStatus: NetworkStatus } {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const incomingToFactory = routes.filter((r) => nodeMap.get(r.toNodeId)?.role === 'factory');

  if (incomingToFactory.length === 0) {
    return { factoryRiskScore: 0, factoryStatus: 'healthy' };
  }

  let worstScore = 0;
  let worstStatus: NetworkStatus = 'healthy';
  const severityOrder: Record<NetworkStatus, number> = {
    mitigation: 0,
    healthy: 1,
    delayed: 2,
    critical: 3,
  };

  for (const route of incomingToFactory) {
    const src = nodeMap.get(route.fromNodeId);
    if (!src) continue;
    // Propagate upstream supplier routes feeding into this material too
    const upstreamScores = routes
      .filter((r) => r.toNodeId === src.id && r.status !== 'mitigation')
      .map((r) => nodeMap.get(r.fromNodeId)?.riskScore ?? 0);
    const maxUpstream = upstreamScores.length > 0 ? Math.max(...upstreamScores) : 0;
    const effective = Math.round(Math.max(src.riskScore, maxUpstream * 0.9));

    if (effective > worstScore) worstScore = effective;
    if (severityOrder[route.status] > severityOrder[worstStatus]) {
      worstStatus = route.status;
    }
  }

  return { factoryRiskScore: worstScore, factoryStatus: worstStatus };
}
