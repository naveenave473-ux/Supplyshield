import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import { createAuthenticateHook, requireRole } from '../middleware/auth.js';
import { writeAuditLog } from '../lib/audit.js';
import {
  computeRingPosition,
  propagateFactoryRisk,
  type NetworkNodeDTO,
  type NetworkRouteDTO,
  type NetworkStatus,
} from '../engine/networkGraph.js';
import { diffDaysIso } from '../engine/riskScoring.js';

const updateLayoutsSchema = z.object({
  facilityId: z.string().min(1),
  layouts: z.array(
    z.object({
      entityType: z.enum(['factory', 'supplier', 'material']),
      entityId: z.string().min(1),
      position: z.tuple([z.number(), z.number(), z.number()]),
    })
  ),
});

function mapPoStatusToNetwork(status: string): NetworkStatus {
  if (status === 'critical') return 'critical';
  if (status === 'delayed') return 'delayed';
  return 'healthy';
}

function mapMaterialStatusToNetwork(status: string): NetworkStatus {
  if (status === 'shortage') return 'critical';
  if (status === 'delayed') return 'delayed';
  return 'healthy';
}

export function registerNetworkRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/network/topology', { preHandler: [authenticate] }, async (req) => {
    const query = z
      .object({
        facilityId: z.string().optional(),
        filter: z.enum(['all', 'at-risk', 'healthy']).default('all'),
      })
      .parse(req.query);

    const orgId = req.authUser!.orgId;
    const facility = query.facilityId
      ? (db.raw
          .prepare('SELECT id, name, city, country FROM facilities WHERE id = ? AND organization_id = ?')
          .get(query.facilityId, orgId) as { id: string; name: string; city: string; country: string } | undefined)
      : (db.raw
          .prepare(
            'SELECT id, name, city, country FROM facilities WHERE organization_id = ? ORDER BY is_primary DESC LIMIT 1'
          )
          .get(orgId) as { id: string; name: string; city: string; country: string } | undefined);

    if (!facility) {
      return { nodes: [], routes: [], counts: { totalNodes: 0, totalRoutes: 0, atRiskRoutes: 0, healthyRoutes: 0 } };
    }

    const layoutRows = db.raw
      .prepare('SELECT entity_type, entity_id, pos_x, pos_y, pos_z FROM network_node_layouts WHERE facility_id = ?')
      .all(facility.id) as Array<{
      entity_type: string;
      entity_id: string;
      pos_x: number;
      pos_y: number;
      pos_z: number;
    }>;

    const layoutMap = new Map<string, [number, number, number]>(
      layoutRows.map((l) => [`${l.entity_type}:${l.entity_id}`, [l.pos_x, l.pos_y, l.pos_z]])
    );

    const materials = db.raw
      .prepare(
        `SELECT id, sku, name, category, risk_score, lead_time_days, days_of_coverage, replenishment_status, current_stock, unit
         FROM materials WHERE organization_id = ?`
      )
      .all(orgId) as Array<{
      id: string;
      sku: string;
      name: string;
      category: string;
      risk_score: number;
      lead_time_days: number;
      days_of_coverage: number | null;
      replenishment_status: string;
      current_stock: number;
      unit: string;
    }>;

    const suppliers = db.raw
      .prepare(
        `SELECT id, name, category, risk_level, risk_score, lead_time_days, location, country, is_alternate_only
         FROM suppliers WHERE organization_id = ?`
      )
      .all(orgId) as Array<{
      id: string;
      name: string;
      category: string;
      risk_level: string;
      risk_score: number;
      lead_time_days: number;
      location: string;
      country: string;
      is_alternate_only: number;
    }>;

    const pos = db.raw
      .prepare(
        `SELECT id, po_number, supplier_id, material_id, quantity, unit, status,
                expected_delivery_date, revised_delivery_date, delay_reason, total_value_usd
         FROM purchase_orders WHERE organization_id = ? AND status NOT IN ('cancelled','draft')`
      )
      .all(orgId) as Array<{
      id: string;
      po_number: string;
      supplier_id: string;
      material_id: string;
      quantity: number;
      unit: string;
      status: string;
      expected_delivery_date: string;
      revised_delivery_date: string;
      delay_reason: string | null;
      total_value_usd: number;
    }>;

    const activeRecs = db.raw
      .prepare(
        `SELECT r.code, r.material_id, r.recommended_supplier_id, r.lead_time_improvement_days,
                r.capacity_available_label, r.potential_savings_usd, m.name AS material_name
         FROM recommendations r
         JOIN materials m ON m.id = r.material_id
         WHERE r.organization_id = ? AND r.status = 'active'`
      )
      .all(orgId) as Array<{
      code: string;
      material_id: string;
      recommended_supplier_id: string;
      lead_time_improvement_days: number;
      capacity_available_label: string;
      potential_savings_usd: number;
      material_name: string;
    }>;

    const matMap = new Map(materials.map((m) => [m.id, m]));
    const supMap = new Map(suppliers.map((s) => [s.id, s]));
    const poByMaterial = new Map(pos.map((p) => [p.material_id, p]));
    const poBySupplier = new Map(pos.map((p) => [p.supplier_id, p]));
    const mitigationSupplierIds = new Set(activeRecs.map((r) => r.recommended_supplier_id));

    const nodes: NetworkNodeDTO[] = [];
    const routes: NetworkRouteDTO[] = [];

    const factoryNode: NetworkNodeDTO = {
      id: `factory-${facility.id}`,
      entityId: facility.id,
      name: facility.name,
      role: 'factory',
      status: 'healthy',
      location: facility.city,
      country: facility.country,
      leadTime: 0,
      riskScore: 0,
      position: layoutMap.get(`factory:${facility.id}`) ?? [0, 0, 0],
      category: 'Final Assembly Facility',
    };
    nodes.push(factoryNode);

    materials.forEach((m, idx) => {
      const po = poByMaterial.get(m.id);
      nodes.push({
        id: `mat-${m.id}`,
        entityId: m.id,
        name: m.name,
        role: 'material',
        status: mapMaterialStatusToNetwork(m.replenishment_status),
        location: po ? 'In-Transit' : 'On-Hand Buffer',
        country: 'Global',
        leadTime: m.lead_time_days,
        riskScore: m.risk_score,
        position: layoutMap.get(`material:${m.id}`) ?? computeRingPosition(idx, materials.length, 4.0, 1.8),
        materialName: m.sku,
        activePoNumber: po?.po_number,
        disruptionSummary:
          m.days_of_coverage !== null
            ? `${m.days_of_coverage} days remaining inventory buffer (${m.current_stock.toLocaleString()} ${m.unit}).`
            : `Stock on hand: ${m.current_stock.toLocaleString()} ${m.unit}`,
        category: m.category,
      });
    });

    const visibleSuppliers = suppliers.filter(
      (s) => s.is_alternate_only === 0 || mitigationSupplierIds.has(s.id)
    );

    visibleSuppliers.forEach((s, idx) => {
      const isMit = s.is_alternate_only === 1;
      const po = poBySupplier.get(s.id);
      const rec = activeRecs.find((r) => r.recommended_supplier_id === s.id);
      const mat = po ? matMap.get(po.material_id) : rec ? matMap.get(rec.material_id) : undefined;
      nodes.push({
        id: `supp-${s.id}`,
        entityId: s.id,
        name: isMit ? `${s.name} (AI Mitigation Alt)` : s.name,
        role: 'supplier',
        status: isMit
          ? 'mitigation'
          : s.risk_level === 'critical'
          ? 'critical'
          : s.risk_level === 'high' || s.risk_level === 'medium'
          ? 'delayed'
          : 'healthy',
        location: s.location,
        country: s.country,
        leadTime: s.lead_time_days,
        riskScore: s.risk_score,
        position: layoutMap.get(`supplier:${s.id}`) ?? computeRingPosition(idx, visibleSuppliers.length, 8.2, 3.0),
        materialName: mat?.name,
        activePoNumber: isMit ? `PROPOSED-${rec?.code ?? 'MIT'}` : po?.po_number,
        disruptionSummary: isMit && rec
          ? `AI mitigation: ${rec.capacity_available_label}. Saves ${rec.lead_time_improvement_days} days lead time.`
          : po?.delay_reason ?? 'Operating within SLA tolerance.',
        financialExposure: isMit && rec
          ? `+$${rec.potential_savings_usd.toLocaleString()} protected value`
          : po
          ? `$${po.total_value_usd.toLocaleString()} PO value`
          : '$0',
        category: isMit ? 'Expedited AI Alternative' : s.category,
      });
    });

    // Routes from Suppliers -> Materials -> Factory
    for (const po of pos) {
      const mat = matMap.get(po.material_id);
      const sup = supMap.get(po.supplier_id);
      if (!mat || !sup) continue;

      const delayDays = Math.max(0, diffDaysIso(po.expected_delivery_date, po.revised_delivery_date));
      const status = mapPoStatusToNetwork(po.status);
      const qtyLabel = `${po.quantity.toLocaleString()} ${po.unit}`;

      routes.push({
        id: `route-${sup.id}-${mat.id}-${po.id}`,
        fromNodeId: `supp-${sup.id}`,
        toNodeId: `mat-${mat.id}`,
        status,
        poNumber: po.po_number,
        itemName: mat.name,
        quantity: qtyLabel,
        estimatedDelayDays: delayDays,
        rootCause: po.delay_reason ?? 'On track per carrier SLA schedule',
      });

      routes.push({
        id: `route-${mat.id}-factory-${po.id}`,
        fromNodeId: `mat-${mat.id}`,
        toNodeId: factoryNode.id,
        status,
        poNumber: po.po_number,
        itemName: mat.name,
        quantity: qtyLabel,
        estimatedDelayDays: delayDays,
        rootCause:
          mat.days_of_coverage !== null
            ? `Buffer coverage: ${mat.days_of_coverage} days remaining`
            : 'Healthy stock coverage',
      });
    }

    // Proposed AI mitigation routes
    for (const rec of activeRecs) {
      if (!supMap.has(rec.recommended_supplier_id) || !matMap.has(rec.material_id)) continue;
      routes.push({
        id: `route-mit-${rec.code}`,
        fromNodeId: `supp-${rec.recommended_supplier_id}`,
        toNodeId: `mat-${rec.material_id}`,
        status: 'mitigation',
        poNumber: `PROPOSED-${rec.code}`,
        itemName: rec.material_name,
        quantity: rec.capacity_available_label,
        estimatedDelayDays: -rec.lead_time_improvement_days,
        rootCause: `AI sourcing plan protects $${rec.potential_savings_usd.toLocaleString()} exposure`,
      });
    }

    // Propagate worst upstream risk into central factory node
    const propagated = propagateFactoryRisk(nodes, routes);
    factoryNode.riskScore = propagated.factoryRiskScore;
    factoryNode.status = propagated.factoryStatus;
    factoryNode.disruptionSummary =
      propagated.factoryStatus === 'critical'
        ? 'One or more critical upstream material routes risk production line stoppage.'
        : 'All monitored inbound lanes within tolerance.';

    const allAtRiskRoutes = routes.filter((r) => r.status === 'critical' || r.status === 'delayed').length;
    const allHealthyRoutes = routes.filter((r) => r.status === 'healthy' || r.status === 'mitigation').length;

    const filteredNodes =
      query.filter === 'all'
        ? nodes
        : query.filter === 'at-risk'
        ? nodes.filter((n) => n.role === 'factory' || n.status === 'critical' || n.status === 'delayed')
        : nodes.filter((n) => n.role === 'factory' || n.status === 'healthy' || n.status === 'mitigation');

    const filteredRoutes =
      query.filter === 'all'
        ? routes
        : query.filter === 'at-risk'
        ? routes.filter((r) => r.status === 'critical' || r.status === 'delayed')
        : routes.filter((r) => r.status === 'healthy' || r.status === 'mitigation');

    return {
      facility: { id: facility.id, name: facility.name },
      nodes: filteredNodes,
      routes: filteredRoutes,
      counts: {
        totalNodes: nodes.length,
        totalRoutes: routes.length,
        atRiskRoutes: allAtRiskRoutes,
        healthyRoutes: allHealthyRoutes,
      },
    };
  });

  app.patch(
    '/api/v1/network/layouts',
    { preHandler: [authenticate, requireRole('admin')] },
    async (req) => {
      const body = updateLayoutsSchema.parse(req.body);
      const orgId = req.authUser!.orgId;

      db.transaction(() => {
        const upsert = db.raw.prepare(`
          INSERT INTO network_node_layouts (facility_id, entity_type, entity_id, pos_x, pos_y, pos_z)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (facility_id, entity_type, entity_id)
          DO UPDATE SET pos_x = excluded.pos_x, pos_y = excluded.pos_y, pos_z = excluded.pos_z
        `);
        for (const item of body.layouts) {
          upsert.run(body.facilityId, item.entityType, item.entityId, ...item.position);
        }
        writeAuditLog(db, {
          organizationId: orgId,
          actorUserId: req.authUser!.id,
          action: 'network.layouts_updated',
          entityType: 'facility',
          entityId: body.facilityId,
          afterState: { count: body.layouts.length },
          requestId: req.id,
        });
      });

      return { ok: true, updated: body.layouts.length };
    }
  );
}
