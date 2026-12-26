import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { DatabaseClient } from './database.js';
import { hashPassword } from '../lib/crypto.js';
import { loadEnv } from '../config/env.js';
import { recalculateOrganization } from '../services/recalculate.js';

export const DEFAULT_ORG_ID = 'org-nexus-dynamics';

export function seedDatabase(db: DatabaseClient): { seeded: boolean } {
  const existing = db.raw
    .prepare('SELECT id FROM organizations WHERE id = ?')
    .get(DEFAULT_ORG_ID) as { id: string } | undefined;

  if (existing) {
    return { seeded: false };
  }

  db.transaction(() => {
    // 1. Organization
    db.raw
      .prepare('INSERT INTO organizations (id, name, slug) VALUES (?, ?, ?)')
      .run(DEFAULT_ORG_ID, 'Nexus Dynamics Advanced Manufacturing', 'nexus-dynamics');

    // 2. Users (matches Header.tsx persona + buyer/analyst roles)
    const demoPassHash = hashPassword('SupplyShield!2026');
    const insertUser = db.raw.prepare(`
      INSERT INTO users (id, organization_id, email, full_name, title, role, password_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertUser.run(
      'usr-elena',
      DEFAULT_ORG_ID,
      'elena.rostova@supplyshield.io',
      'Dr. Elena Rostova',
      'VP Procurement',
      'admin',
      demoPassHash
    );
    insertUser.run(
      'usr-buyer',
      DEFAULT_ORG_ID,
      'buyer@supplyshield.io',
      'Marcus Chen',
      'Senior Strategic Buyer',
      'buyer',
      demoPassHash
    );
    insertUser.run(
      'usr-analyst',
      DEFAULT_ORG_ID,
      'analyst@supplyshield.io',
      'Priya Nair',
      'Supply Risk Analyst',
      'analyst',
      demoPassHash
    );

    // 3. Facilities & Production Lines
    const insertFacility = db.raw.prepare(`
      INSERT INTO facilities (id, organization_id, code, name, city, country, timezone, downtime_cost_per_day_usd, is_primary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertFacility.run('fac-detroit', DEFAULT_ORG_ID, 'DET-ALPHA', 'Assembly Plant Alpha - Detroit, MI', 'Detroit, MI', 'USA', 'America/Detroit', 28000, 1);
    insertFacility.run('fac-austin', DEFAULT_ORG_ID, 'AUS-MACH', 'Advanced Machining Center - Austin, TX', 'Austin, TX', 'USA', 'America/Chicago', 16000, 0);
    insertFacility.run('fac-sanjose', DEFAULT_ORG_ID, 'SJC-HUB', 'Robotics Integration Hub - San Jose, CA', 'San Jose, CA', 'USA', 'America/Los_Angeles', 22000, 0);
    insertFacility.run('fac-huntsville', DEFAULT_ORG_ID, 'HSV-DEF', 'Defense Assembly Division - Huntsville, AL', 'Huntsville, AL', 'USA', 'America/Chicago', 30000, 0);
    insertFacility.run('fac-dallas', DEFAULT_ORG_ID, 'DAL-TEL', 'Telecom Systems Plant - Dallas, TX', 'Dallas, TX', 'USA', 'America/Chicago', 19000, 0);

    const insertLine = db.raw.prepare(`
      INSERT INTO production_lines (id, facility_id, name, daily_revenue_at_risk_usd)
      VALUES (?, ?, ?, ?)
    `);
    insertLine.run('line-1', 'fac-detroit', 'Line 1 (Robotics Core)', 14000);
    insertLine.run('line-2', 'fac-dallas', 'Line 2 (Telecom Backbone Rack)', 12000);
    insertLine.run('line-3', 'fac-detroit', 'Line 3 (Power Electronics)', 9000);
    insertLine.run('line-4', 'fac-detroit', 'Line 4 (Automotive ECU)', 16000);
    insertLine.run('line-cnc2', 'fac-austin', 'Precision CNC Cell 2', 8500);
    insertLine.run('line-def3', 'fac-huntsville', 'Defense Assembly Cell 3', 18000);

    // 4. Workspace Settings
    db.raw
      .prepare(`
        INSERT INTO workspace_settings (
          organization_id, company_name, primary_facility_name, primary_erp_provider,
          critical_days_threshold, warning_days_threshold, po_delay_alert_hours,
          sla_on_time_target_pct, notify_critical_shortage, notify_po_delay,
          notify_daily_digest, ui_theme_default, ui_ambient_glow, ui_micro_animations
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        DEFAULT_ORG_ID,
        'Nexus Dynamics Advanced Manufacturing',
        'Detroit Assembly Plant Alpha',
        'sap_s4hana',
        7,
        14,
        48,
        95,
        1,
        1,
        0,
        'dark',
        1,
        1
      );

    // 5. Suppliers (7 primary/active + 3 standby AVL alternates)
    const insertSupplier = db.raw.prepare(`
      INSERT INTO suppliers (
        id, organization_id, code, name, tier, category,
        on_time_delivery_rate, quality_score, risk_level, risk_score,
        lead_time_days, total_spend_usd, location, country,
        contact_name, contact_email, capacity_utilization,
        financial_stability_rating, geopolitical_risk, is_alternate_only
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const suppliers: Array<unknown[]> = [
      ['SUP-001', DEFAULT_ORG_ID, 'KYOTO-JP', 'Kyoto Nano-Silicon Ltd', 1, 'Semiconductors', 72.4, 94.2, 'critical', 86, 45, 1420000, 'Kyoto Prefecture', 'Japan', 'Kenji Takahashi', 'k.takahashi@kyoto-nanosilicon.co.jp', 96.5, 'A-', 'medium', 0],
      ['SUP-002', DEFAULT_ORG_ID, 'TITAN-DE', 'Titan Aerospace Metallurgy', 1, 'Raw Metals', 81.0, 98.8, 'high', 61, 28, 890000, 'Duisburg', 'Germany', 'Ingrid Schneider', 'i.schneider@titan-metallurgy.de', 88.0, 'AA', 'low', 0],
      ['SUP-003', DEFAULT_ORG_ID, 'PREC-US', 'Precision Actuation Corp', 1, 'Electromechanical', 95.8, 99.1, 'low', 18, 14, 1650000, 'Boulder, CO', 'United States', 'Marcus Vance', 'marcus.vance@precisionactuation.com', 74.0, 'AAA', 'low', 0],
      ['SUP-004', DEFAULT_ORG_ID, 'RHEIN-DE', 'Rheinmetall Components GmbH', 2, 'Structural Composites', 93.5, 97.4, 'low', 24, 21, 740000, 'Düsseldorf', 'Germany', 'Dieter Koch', 'd.koch@rheinmetall-components.com', 82.0, 'AAA', 'low', 0],
      ['SUP-005', DEFAULT_ORG_ID, 'APEX-TW', 'Apex Microelectronics Inc', 2, 'Passive Electronics', 79.2, 91.0, 'medium', 54, 32, 580000, 'Hsinchu Science Park', 'Taiwan', 'Chen Wei-Lun', 'wl.chen@apex-microelectronics.tw', 92.0, 'BBB+', 'high', 0],
      ['SUP-006', DEFAULT_ORG_ID, 'VECT-SG', 'Vectron Dynamics Inc', 1, 'Photonics & Telecom', 64.0, 89.5, 'critical', 88, 52, 1120000, 'Jurong East', 'Singapore', 'Rachel Tan', 'rachel.tan@vectrondynamics.sg', 98.2, 'BBB', 'low', 0],
      ['SUP-007', DEFAULT_ORG_ID, 'FOX-CN', 'Foxconn Advanced Components', 2, 'Mechanical Hardware', 96.2, 96.8, 'low', 20, 18, 1950000, 'Shenzhen', 'China', 'Li Ming', 'li.ming@foxconn-adv.com', 78.5, 'AA', 'medium', 0],
      // Standby AVL alternates matching mockRecommendations
      ['SUP-ALT-01', DEFAULT_ORG_ID, 'ALPS-JP', 'Alps Alpine Semi', 1, 'Semiconductors', 96.4, 98.2, 'low', 15, 6, 320000, 'Sendai / Osaka', 'Japan', 'Haruka Sato', 'h.sato@alpsalpine-semi.jp', 68.0, 'AA', 'low', 1],
      ['SUP-ALT-02', DEFAULT_ORG_ID, 'LUM-US', 'Lumentum Commercial Ops', 1, 'Photonics & Telecom', 94.8, 99.0, 'low', 19, 28, 410000, 'San Jose, CA', 'United States', 'Daniel Ortiz', 'd.ortiz@lumentum.com', 71.0, 'A+', 'low', 1],
      ['SUP-ALT-03', DEFAULT_ORG_ID, 'TDK-US', 'TDK Electronics NA', 1, 'Passive Electronics', 95.1, 98.6, 'low', 17, 18, 280000, 'Greensboro, NC', 'United States', 'Sarah Kim', 's.kim@tdk-na.com', 66.0, 'AA', 'low', 1],
    ];
    for (const row of suppliers) {
      insertSupplier.run(...(row as Parameters<typeof insertSupplier.run>));
    }

    // 6. Materials (6 from mockMaterialRisks + MAT-4412 referenced by PO-2026-98099)
    const insertMaterial = db.raw.prepare(`
      INSERT INTO materials (
        id, organization_id, sku, external_code, name, category, unit, unit_cost_usd,
        min_required_stock, safety_stock, current_stock, daily_burn_rate, days_of_coverage,
        replenishment_status, risk_score, lead_time_days, last_audit_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const materials: Array<unknown[]> = [
      ['MAT-3301', DEFAULT_ORG_ID, 'MCU-STM32-H743', 'MAT-3301', 'STM32 Microcontroller Unit 48MHz', 'Semiconductors', 'pcs', 14.8, 4000, 2500, 1420, 310, 4.6, 'shortage', 94, 45, '2026-10-16'],
      ['MAT-9180', DEFAULT_ORG_ID, 'OPT-QSFP28-100G', 'MAT-9180', 'Optical Transceiver Module 100G QSFP28', 'Photonics & Telecom', 'units', 185.0, 600, 350, 180, 32, 5.6, 'delayed', 91, 52, '2026-10-18'],
      ['MAT-2109', DEFAULT_ORG_ID, 'CAP-MLCC-100UF-0805', 'MAT-2109', 'Multi-Layer Ceramic Capacitors 100uF', 'Passive Electronics', 'pcs', 0.95, 35000, 20000, 18400, 1950, 9.4, 'delayed', 78, 32, '2026-10-15'],
      ['MAT-1084', DEFAULT_ORG_ID, 'TI-BILLET-GR5-450', 'MAT-1084', 'Ti-6Al-4V Grade 5 Titanium Billets', 'Raw Metals', 'kg', 220.0, 300, 150, 160, 14, 11.4, 'in_transit', 62, 28, '2026-10-19'],
      ['MAT-5542', DEFAULT_ORG_ID, 'ACT-BLDC-24V-HD', 'MAT-5542', 'Brushless DC Servo Actuator 24V', 'Electromechanical', 'units', 310.5, 500, 300, 940, 28, 33.5, 'healthy', 19, 14, '2026-10-17'],
      ['MAT-7709', DEFAULT_ORG_ID, 'CER-ARMOR-B4C-12', 'MAT-7709', 'Hardened Armor Grade Ceramic Plate', 'Structural Composites', 'sq.ft', 75.0, 2500, 1500, 4800, 115, 41.7, 'healthy', 14, 21, '2026-10-14'],
      ['MAT-4412', DEFAULT_ORG_ID, 'ENC-CNC-ALU-4412', 'MAT-4412', 'CNC Anodized Aluminum Enclosure Chassis', 'Mechanical Hardware', 'pcs', 28.5, 2200, 1400, 6800, 180, 37.8, 'healthy', 12, 18, '2026-10-19'],
    ];
    for (const row of materials) {
      insertMaterial.run(...(row as Parameters<typeof insertMaterial.run>));
    }

    // 7. AVL Supplier <-> Material Links
    const insertSM = db.raw.prepare(`
      INSERT INTO supplier_materials (
        id, supplier_id, material_id, is_primary, aml_reference,
        quoted_unit_price_usd, lead_time_days, compatibility_score, standby_capacity_label, standby_capacity_units
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const smLinks: Array<unknown[]> = [
      // Primary links
      ['sm-1', 'SUP-001', 'MAT-3301', 1, 'AML #1001', 14.8, 45, 100.0, 'At 96.5% capacity', 2000],
      ['sm-2', 'SUP-006', 'MAT-9180', 1, 'AML #1006', 185.0, 52, 100.0, 'At 98.2% capacity', 200],
      ['sm-3', 'SUP-005', 'MAT-2109', 1, 'AML #1005', 0.95, 32, 100.0, 'Customs audit hold', 8000],
      ['sm-4', 'SUP-002', 'MAT-1084', 1, 'AML #1002', 220.0, 28, 100.0, '450 kg in port', 450],
      ['sm-5', 'SUP-003', 'MAT-5542', 1, 'AML #1003', 310.5, 14, 100.0, '1,200 units', 1200],
      ['sm-6', 'SUP-004', 'MAT-7709', 1, 'AML #1004', 75.0, 21, 100.0, '4,000 sq.ft', 4000],
      ['sm-7', 'SUP-007', 'MAT-4412', 1, 'AML #1007', 28.5, 18, 100.0, '10,000 pcs', 10000],
      // Alternate AVL links (powers MCDA recommendation scanner!)
      ['sm-alt-1', 'SUP-ALT-01', 'MAT-3301', 0, 'AML #8841', 15.2, 6, 98.4, '14,000 units on standby', 14000],
      ['sm-alt-2', 'SUP-005', 'MAT-3301', 0, 'AML #8842', 15.65, 22, 92.0, '4,500 units regional', 4500],
      ['sm-alt-3', 'SUP-ALT-02', 'MAT-9180', 0, 'AML #7420', 177.23, 28, 100.0, '2,500 units/month', 2500],
      ['sm-alt-4', 'SUP-ALT-03', 'MAT-2109', 0, 'AML #7701', 0.9358, 18, 99.2, '120,000 pcs in regional DC', 120000],
      ['sm-alt-5', 'SUP-004', 'MAT-1084', 0, 'AML #6105', 228.0, 21, 95.0, '500 kg alloy buffer', 500],
      ['sm-alt-6', 'SUP-007', 'MAT-5542', 0, 'AML #6201', 318.0, 22, 94.0, '600 units', 600],
    ];
    for (const row of smLinks) {
      insertSM.run(...(row as Parameters<typeof insertSM.run>));
    }

    // 8. Material -> Production Line impacts
    const insertMPL = db.raw.prepare(
      'INSERT INTO material_production_lines (material_id, production_line_id, daily_usage) VALUES (?, ?, ?)'
    );
    insertMPL.run('MAT-3301', 'line-1', 160);
    insertMPL.run('MAT-3301', 'line-4', 150);
    insertMPL.run('MAT-9180', 'line-2', 32);
    insertMPL.run('MAT-2109', 'line-1', 650);
    insertMPL.run('MAT-2109', 'line-3', 700);
    insertMPL.run('MAT-2109', 'line-4', 600);
    insertMPL.run('MAT-1084', 'line-cnc2', 14);
    insertMPL.run('MAT-5542', 'line-1', 28);
    insertMPL.run('MAT-7709', 'line-def3', 115);
    insertMPL.run('MAT-4412', 'line-1', 180);

    // 9. Purchase Orders (exact match to mockPurchaseOrders)
    const insertPO = db.raw.prepare(`
      INSERT INTO purchase_orders (
        id, organization_id, facility_id, supplier_id, material_id,
        po_number, quantity, unit, unit_price_usd, total_value_usd,
        status, order_date, expected_delivery_date, revised_delivery_date,
        risk_score, delivery_progress, carrier, tracking_number, delay_reason, source_system
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const pos: Array<unknown[]> = [
      ['PO-98214', DEFAULT_ORG_ID, 'fac-detroit', 'SUP-001', 'MAT-3301', 'PO-2026-98214', 12500, 'pcs', 14.8, 185000, 'critical', '2026-09-12', '2026-10-18', '2026-11-04', 89, 35, 'Nippon Cargo Air', 'NCA-9921-8840', 'Silicon ingot defect at Tier-2 foundry in Kumamoto', 'sap_s4hana'],
      ['PO-98203', DEFAULT_ORG_ID, 'fac-austin', 'SUP-002', 'MAT-1084', 'PO-2026-98203', 450, 'kg', 220.0, 99000, 'delayed', '2026-09-28', '2026-10-22', '2026-10-29', 68, 70, 'Maersk Line Intermodal', 'MSKU-881903-2', 'Port congestion at Rotterdam terminal gate 4', 'sap_s4hana'],
      ['PO-98188', DEFAULT_ORG_ID, 'fac-sanjose', 'SUP-003', 'MAT-5542', 'PO-2026-98188', 820, 'units', 310.5, 254610, 'on_track', '2026-10-02', '2026-10-28', '2026-10-28', 22, 85, 'FedEx Freight Priority', 'FXF-102948-US', null, 'sap_s4hana'],
      ['PO-98175', DEFAULT_ORG_ID, 'fac-huntsville', 'SUP-004', 'MAT-7709', 'PO-2026-98175', 3200, 'sq.ft', 75.0, 240000, 'on_track', '2026-09-18', '2026-10-25', '2026-10-25', 18, 90, 'DHL Global Forwarding', 'DHL-DE-778210', null, 'sap_s4hana'],
      ['PO-98150', DEFAULT_ORG_ID, 'fac-detroit', 'SUP-005', 'MAT-2109', 'PO-2026-98150', 50000, 'pcs', 0.95, 47500, 'delayed', '2026-09-05', '2026-10-15', '2026-10-26', 74, 60, 'Kuehne + Nagel Logistics', 'KN-99210-AIR', 'Customs clearance audit on dual-use compliance', 'sap_s4hana'],
      ['PO-98122', DEFAULT_ORG_ID, 'fac-dallas', 'SUP-006', 'MAT-9180', 'PO-2026-98122', 1400, 'units', 185.0, 259000, 'critical', '2026-08-30', '2026-10-10', '2026-11-12', 92, 20, 'UPS Supply Chain Freight', '1Z-992-881-A2', 'Subcomponent laser diode assembly yield failure', 'sap_s4hana'],
      ['PO-98099', DEFAULT_ORG_ID, 'fac-detroit', 'SUP-007', 'MAT-4412', 'PO-2026-98099', 6500, 'pcs', 28.5, 185250, 'received', '2026-09-01', '2026-10-12', '2026-10-12', 8, 100, 'Expeditors Ocean', 'EXP-882190-OC', null, 'sap_s4hana'],
    ];
    for (const row of pos) {
      insertPO.run(...(row as Parameters<typeof insertPO.run>));
    }

    // 10. Shipment Events
    const insertEvent = db.raw.prepare(`
      INSERT INTO po_shipment_events (id, purchase_order_id, event_type, location, progress_pct, eta_revision, note, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertEvent.run('evt-1', 'PO-98214', 'quality_hold', 'Kumamoto Foundry, JP', 35, '2026-11-04', 'Tier-2 silicon ingot defect triggered rework batch', '2026-10-16T08:15:00Z');
    insertEvent.run('evt-2', 'PO-98203', 'port_delay', 'Rotterdam Terminal Gate 4, NL', 70, '2026-10-29', 'Vessel unloading queued +7 days', '2026-10-18T14:30:00Z');
    insertEvent.run('evt-3', 'PO-98150', 'customs_hold', 'Taipei / LAX Gateway', 60, '2026-10-26', 'Dual-use compliance inspection underway', '2026-10-17T11:00:00Z');
    insertEvent.run('evt-4', 'PO-98122', 'yield_failure', 'Jurong East Fab, SG', 20, '2026-11-12', 'DFB laser diode subcomponent assembly failed thermal test', '2026-10-15T06:45:00Z');
    insertEvent.run('evt-5', 'PO-98099', 'delivered', 'Detroit Assembly Plant Alpha', 100, '2026-10-12', 'Dock receipt signed; zero variance', '2026-10-12T16:10:00Z');

    // 11. 3D Digital Twin Layout Overrides (preserves cinematic spaced positions)
    const insertLayout = db.raw.prepare(`
      INSERT INTO network_node_layouts (facility_id, entity_type, entity_id, pos_x, pos_y, pos_z)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertLayout.run('fac-detroit', 'factory', 'fac-detroit', 0, 0, 0);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-001', -7.5, 3.2, 1.8);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-006', -6.2, -3.8, -2.5);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-002', 3.4, 5.8, -2.2);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-005', 7.2, -2.4, 2.6);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-003', -4.8, 5.2, -3.5);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-004', 5.2, -5.2, -1.8);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-007', 6.4, 2.6, 3.2);
    insertLayout.run('fac-detroit', 'supplier', 'SUP-ALT-01', -1.8, 6.2, 3.8);
    insertLayout.run('fac-detroit', 'material', 'MAT-3301', -3.8, 1.6, 0.9);
    insertLayout.run('fac-detroit', 'material', 'MAT-9180', -3.1, -1.9, -1.2);
    insertLayout.run('fac-detroit', 'material', 'MAT-1084', 1.8, 2.9, -1.1);
    insertLayout.run('fac-detroit', 'material', 'MAT-2109', 3.6, -1.2, 1.3);
    insertLayout.run('fac-detroit', 'material', 'MAT-5542', -2.4, 2.6, -1.7);
    insertLayout.run('fac-detroit', 'material', 'MAT-7709', 2.6, -2.6, -0.9);
    insertLayout.run('fac-detroit', 'material', 'MAT-4412', 3.2, 1.3, 1.6);

    // 12. Recommendations
    const insertRec = db.raw.prepare(`
      INSERT INTO recommendations (
        id, organization_id, code, material_id, current_supplier_id, recommended_supplier_id,
        title, current_supplier_summary, rationale_json, impact_score, cost_variance_percent,
        lead_time_improvement_days, compatibility_score, capacity_available_label,
        status, confidence, potential_savings_usd, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertRec.run(
      'REC-001', DEFAULT_ORG_ID, 'REC-001', 'MAT-3301', 'SUP-001', 'SUP-ALT-01',
      'Switch Secondary Sourcing for STM32 MCU to Alps Semiconductor',
      'Kyoto Nano-Silicon Ltd (96% utilized, 17-day delay)',
      JSON.stringify([
        'Kyoto Nano-Silicon is experiencing Tier-2 ingot yields issues extending lead time by 17 days.',
        'Alps Alpine holds 14,000 pre-certified units ready in Osaka warehouse with 98.4% spec compatibility.',
        'Lead time reduction from 45 days down to 6 days via direct domestic transit.',
        'Unit price variance is +$0.40/unit (+2.7%), mitigating a shutdown risk valued at $340,000.',
      ]),
      96, 2.7, 39, 98.4, '14,000 units on standby', 'active', 94, 312000, '2026-10-19T12:00:00Z'
    );
    insertRec.run(
      'REC-002', DEFAULT_ORG_ID, 'REC-002', 'MAT-9180', 'SUP-006', 'SUP-ALT-02',
      'Route Optical Transceiver Demand to Lumentum Advanced Optical',
      'Vectron Dynamics Inc (Subcomponent failure)',
      JSON.stringify([
        'Vectron Dynamics is stalled with 33-day delivery slippage.',
        'Lumentum has passed military & industrial thermal cycling certification.',
        'Enables domestic air freight bypassing Pacific shipping bottleneck.',
        'Delivers -4.2% unit price benefit through pre-negotiated tier volume pricing.',
      ]),
      92, -4.2, 24, 100.0, '2,500 units/month', 'active', 91, 145000, '2026-10-18T12:00:00Z'
    );
    insertRec.run(
      'REC-003', DEFAULT_ORG_ID, 'REC-003', 'MAT-2109', 'SUP-005', 'SUP-ALT-03',
      'Consolidate MLCC Capacitor Batch with TDK Electronics North America',
      'Apex Microelectronics Inc (Customs audit hold)',
      JSON.stringify([
        'Avoids 11-day customs audit hold on cross-strait shipments.',
        'Fully qualified alternate on ERP approved manufacturer list (AML #7701).',
        'Guarantees 12-day inventory coverage buffer during Q4 peak ramp.',
      ]),
      84, -1.5, 14, 99.2, '120,000 pcs in regional DC', 'active', 88, 58000, '2026-10-17T12:00:00Z'
    );

    // 13. Historical Chart Metrics (Monthly OTD, Weekly Exposure, Daily Sparkline)
    const insertMetric = db.raw.prepare(`
      INSERT INTO daily_risk_metrics (
        id, organization_id, period_kind, period_label, sort_order,
        on_time_rate_pct, delayed_rate_pct, avg_risk_score, at_risk_items_count,
        exposure_value_usd, mitigated_value_usd
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const months: Array<[string, number, number]> = [
      ['May', 94, 6], ['Jun', 91, 9], ['Jul', 87, 13],
      ['Aug', 82, 18], ['Sep', 78, 22], ['Oct (Current)', 73, 27],
    ];
    months.forEach(([label, onTime, delayed], idx) => {
      insertMetric.run(`m-${idx}`, DEFAULT_ORG_ID, 'month', label, idx, onTime, delayed, 40 + idx * 7, 4 + idx * 2, 0, 0);
    });

    const weeks: Array<[string, number, number, number]> = [
      ['W38', 185000, 45000, 4], ['W39', 240000, 62000, 6], ['W40', 310000, 98000, 8],
      ['W41', 490000, 140000, 11], ['W42 (Current)', 647500, 210000, 14],
    ];
    weeks.forEach(([label, exp, mit, items], idx) => {
      insertMetric.run(`w-${idx}`, DEFAULT_ORG_ID, 'week', label, idx, 0, 0, 0, items, exp, mit);
    });

    const days: Array<[string, number]> = [
      ['M', 32], ['T', 45], ['W', 58], ['T ', 52], ['F', 78], ['S', 68], ['S ', 84],
    ];
    days.forEach(([label, val], idx) => {
      insertMetric.run(`d-${idx}`, DEFAULT_ORG_ID, 'day', label, idx, 0, 0, val, 0, 0, 0);
    });

    // 14. Import History
    const insertImport = db.raw.prepare(`
      INSERT INTO import_jobs (
        id, organization_id, uploaded_by_user_id, code, file_name, file_size_bytes,
        mime_type, sha256_checksum, storage_path, source_label, status,
        rows_processed, valid_rows, warning_rows, error_rows, error_summary, created_at, committed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertImport.run('IMP-2026-1082', DEFAULT_ORG_ID, 'usr-elena', 'IMP-2026-1082', 'SAP_S4HANA_PO_EXTRACT_20261019.csv', 421888, 'text/csv', 'seed-sha-1082', 'seed/1082.csv', 'SAP S/4HANA ERP Connector', 'warning', 1420, 1412, 0, 8, '8 rows skipped due to missing carrier tracking codes in line items', '2026-10-19T18:34:10Z', '2026-10-19T18:34:15Z');
    insertImport.run('IMP-2026-1077', DEFAULT_ORG_ID, 'usr-elena', 'IMP-2026-1077', 'ORACLE_NETSUITE_INVENTORY_SNAPSHOT.csv', 1258291, 'text/csv', 'seed-sha-1077', 'seed/1077.csv', 'Oracle NetSuite API', 'success', 3840, 3840, 0, 0, null, '2026-10-17T09:12:44Z', '2026-10-17T09:12:50Z');
    insertImport.run('IMP-2026-1065', DEFAULT_ORG_ID, 'usr-elena', 'IMP-2026-1065', 'SUPPLIER_SCORECARD_Q3_REVISED.xlsx', 96256, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'seed-sha-1065', 'seed/1065.xlsx', 'Direct Upload', 'success', 48, 48, 0, 0, null, '2026-10-12T14:05:12Z', '2026-10-12T14:05:15Z');
    insertImport.run('IMP-2026-1051', DEFAULT_ORG_ID, 'usr-elena', 'IMP-2026-1051', 'BOM_ROBOTICS_ALPHA_V3_RAW.csv', 192512, 'text/csv', 'seed-sha-1051', 'seed/1051.csv', 'Siemens Teamcenter PLM', 'warning', 620, 588, 0, 32, '32 items flagged with obsolete revision tags', '2026-10-08T11:22:01Z', '2026-10-08T11:22:06Z');

    // 15. Communication Templates (fixes missing newline before item 3 in TMPL-01)
    const insertTmpl = db.raw.prepare(`
      INSERT INTO communication_templates (id, organization_id, code, title, category, subject, body)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertTmpl.run(
      'TMPL-01', DEFAULT_ORG_ID, 'TMPL-01', 'Expedite Critical Delivery Request', 'expedite',
      'URGENT: Expedite Delivery Request for {PO_NUMBER} - {ITEM_NAME}',
      `Dear {SUPPLIER_CONTACT},

We are contacting you regarding Purchase Order {PO_NUMBER} for {ITEM_NAME} (Quantity: {QUANTITY} {UNIT}), currently scheduled for delivery on {EXPECTED_DATE}.

Our automated intelligence system indicates potential delay factors with this shipment. This material directly feeds our active production line at {DESTINATION_FACILITY}, where factory safety stock will deplete in {DAYS_COVERAGE} days.

Please provide urgent confirmation on:
1. Current dispatch milestone and confirmed carrier tracking details.
2. Feasibility of expediting via priority air freight (we are prepared to discuss express freight allowances).
3. Earliest guaranteed dock date at our facility.

Given the critical production impact, we request your response within 4 business hours.

Best regards,
Procurement Risk Operations
SupplyShield Command Center`
    );
    insertTmpl.run(
      'TMPL-02', DEFAULT_ORG_ID, 'TMPL-02', 'Supply Chain Risk Warning & Contingency Notice', 'risk_warning',
      'Supply Disruption Notice & Sourcing Contingency - {ITEM_NAME}',
      `Dear {SUPPLIER_CONTACT},

As part of SupplyShield's continuous supplier risk monitoring, we have flagged critical delivery variance on {PO_NUMBER}.

Your reported revised delivery date of {REVISED_DATE} exceeds our contracted tolerance threshold and creates an estimated production exposure of {TOTAL_VALUE}.

Please be advised that we are evaluating qualified secondary suppliers on our Approved Vendor List (AVL) to split allocation unless immediate recovery milestones can be verified by 17:00 EST today.

Please confirm your recovery schedule immediately.

Sincerely,
Global Strategic Sourcing Group`
    );
    insertTmpl.run(
      'TMPL-03', DEFAULT_ORG_ID, 'TMPL-03', 'Tier-2 Production Capacity Audit Request', 'audit_request',
      'Capacity Utilization & Raw Material Buffer Verification: {SUPPLIER_NAME}',
      `Dear {SUPPLIER_CONTACT},

To ensure continuity of our mutual supply agreements for Q4/Q1, SupplyShield requires an updated capacity verification for {SUPPLIER_NAME}.

Please provide:
1. Current factory utilization rate at your primary manufacturing facility.
2. Safety stock levels for precursor subcomponents and raw ingots.
3. Any regional geopolitical or logistics bottlenecks impacting lead times over 30 days.

Thank you for your partnership in maintaining transparent supply resilience.

Best regards,
Supplier Quality & Assurance Team`
    );
    insertTmpl.run(
      'TMPL-04', DEFAULT_ORG_ID, 'TMPL-04', 'Material Allocation & Spot-Buy Sourcing Inquiry', 'allocation_check',
      'Immediate Availability & Spot Allocation Inquiry: {ITEM_NAME}',
      `Dear Sales Operations Team,

SupplyShield is evaluating immediate spot capacity for {ITEM_NAME} (Target Specification SKU: {SKU}).

We have an immediate demand requirement for {QUANTITY} {UNIT} with preferred delivery within 10 business days to our facility.

Please confirm:
1. Available spot inventory in your regional distribution centers.
2. Quoted spot unit price for immediate purchase order release.
3. Certificate of Conformance (CoC) and lead-time guarantee.

We look forward to your prompt response.

Regards,
Strategic Procurement Lead`
    );

    // 16. Message Logs
    const insertMsg = db.raw.prepare(`
      INSERT INTO message_logs (
        id, organization_id, sent_by_user_id, supplier_id, purchase_order_id, template_id,
        code, recipient_supplier, recipient_email, subject, body, template_type, status, sent_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMsg.run('MSG-8821', DEFAULT_ORG_ID, 'usr-elena', 'SUP-002', 'PO-98203', 'TMPL-01', 'MSG-8821', 'Titan Aerospace Metallurgy', 'i.schneider@titan-metallurgy.de', 'URGENT: Expedite Delivery Request for PO-2026-98203', 'Automated notice generated for Titanium Billets port congestion recovery.', 'Expedite Request', 'sent', '2026-10-19T10:24:00Z', '2026-10-19T10:24:00Z');
    insertMsg.run('MSG-8819', DEFAULT_ORG_ID, 'usr-elena', 'SUP-005', 'PO-98150', 'TMPL-02', 'MSG-8819', 'Apex Microelectronics Inc', 'wl.chen@apex-microelectronics.tw', 'Supply Disruption Notice & Sourcing Contingency - MLCC', 'Notice regarding customs clearance delay and AML alternative review.', 'Risk Warning', 'sent', '2026-10-18T16:15:00Z', '2026-10-18T16:15:00Z');

    // 17. Notifications (mark 2 already read by Elena)
    const insertNotif = db.raw.prepare(`
      INSERT INTO notifications (id, organization_id, title, description, type, link_to, entity_type, entity_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertNotif.run('NOTIF-01', DEFAULT_ORG_ID, 'Severe Delay: STM32 Microcontrollers', 'PO-2026-98214 delayed by 17 days. Plant Alpha production at risk in 4.6 days.', 'critical', '/purchase-orders', 'purchase_order', 'PO-98214', '2026-10-19T18:20:00Z');
    insertNotif.run('NOTIF-02', DEFAULT_ORG_ID, 'AI Mitigation Plan Generated', 'High confidence recommendation available for MAT-3301 with Alps Alpine.', 'warning', '/recommendations', 'recommendation', 'REC-001', '2026-10-19T17:52:00Z');
    insertNotif.run('NOTIF-03', DEFAULT_ORG_ID, 'Port Clearance Delay: Rotterdam', 'PO-2026-98203 Titanium Billets updated with revised delivery Oct 29.', 'warning', '/purchase-orders', 'purchase_order', 'PO-98203', '2026-10-19T16:10:00Z');
    insertNotif.run('NOTIF-04', DEFAULT_ORG_ID, 'Inventory Audit Completed', '3,840 materials synchronized with Oracle NetSuite without variances.', 'success', '/inventory-risks', 'import_job', 'IMP-2026-1077', '2026-10-18T09:15:00Z');

    db.raw
      .prepare('INSERT INTO notification_reads (notification_id, user_id) VALUES (?, ?)')
      .run('NOTIF-03', 'usr-elena');
    db.raw
      .prepare('INSERT INTO notification_reads (notification_id, user_id) VALUES (?, ?)')
      .run('NOTIF-04', 'usr-elena');

    // 18. ERP Connections (staging adapters, secrets unset by default)
    const insertErp = db.raw.prepare(`
      INSERT INTO erp_connections (id, organization_id, provider, display_name, base_url, sync_interval_min, is_enabled, last_sync_at, last_sync_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertErp.run('erp-sap', DEFAULT_ORG_ID, 'sap_s4hana', 'SAP S/4HANA (Cloud Edition)', 'https://erp-sandbox.example.internal/sap/opu/odata4', 30, 1, '2026-10-19T18:34:10Z', 'warning');
    insertErp.run('erp-netsuite', DEFAULT_ORG_ID, 'oracle_netsuite', 'Oracle NetSuite Enterprise ERP', 'https://netsuite-sandbox.example.internal/services/rest', 60, 1, '2026-10-17T09:12:44Z', 'success');
    insertErp.run('erp-d365', DEFAULT_ORG_ID, 'dynamics_365', 'Microsoft Dynamics 365 Supply Chain', null, 60, 0, null, 'not_configured');
    insertErp.run('erp-plm', DEFAULT_ORG_ID, 'siemens_teamcenter', 'Siemens Teamcenter PLM', null, 120, 0, '2026-10-08T11:22:01Z', 'warning');
  });

  // Compute live risk scores deterministically so seeded rows match engine math
  recalculateOrganization(db, DEFAULT_ORG_ID, { emitAlerts: false });

  return { seeded: true };
}

// Allow direct CLI execution: `npm run seed`
const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const env = loadEnv();
  const db = new DatabaseClient(env.resolvedSqlitePath);
  db.migrate();
  const result = seedDatabase(db);
  db.close();
  console.log(
    result.seeded
      ? `Seeded SupplyShield database at ${env.resolvedSqlitePath}`
      : `Database already seeded at ${env.resolvedSqlitePath}`
  );
}
