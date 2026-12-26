import React, { useState, useEffect, useCallback } from 'react';
import {
  Building,
  Bell,
  Eye,
  Database,
  Save,
  CheckCircle2,
  Sliders,
  RefreshCw,
  Shield,
  AlertCircle,
} from 'lucide-react';
import { PageHeader } from '../components/common/PageHeader';
import { GlassPanel } from '../components/common/GlassPanel';
import { InsetInput } from '../components/common/InsetInput';
import { NeumorphicButton } from '../components/common/NeumorphicButton';
import { ThemeToggle } from '../components/common/ThemeToggle';
import { StatusBadge } from '../components/common/StatusBadge';
import { api, ApiError, type AuditLogDTO, type ErpConnectionDTO } from '../lib/api';
import { useAuth } from '../context/AuthContext';

export const SettingsPage: React.FC = () => {
  const { hasRole, refreshSummary } = useAuth();
  const isAdmin = hasRole('admin');

  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [companyName, setCompanyName] = useState('');
  const [facilityName, setFacilityName] = useState('');
  const [primaryERP, setPrimaryERP] = useState('sap_s4hana');
  const [criticalDaysThreshold, setCriticalDaysThreshold] = useState('7');
  const [warningDaysThreshold, setWarningDaysThreshold] = useState('14');
  const [notifyCriticalShortage, setNotifyCriticalShortage] = useState(true);
  const [notifyPoDelay, setNotifyPoDelay] = useState(true);
  const [notifyDailyDigest, setNotifyDailyDigest] = useState(false);
  const [ambientGlow, setAmbientGlow] = useState(true);
  const [microAnimations, setMicroAnimations] = useState(true);

  const [erpConnections, setErpConnections] = useState<ErpConnectionDTO[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDTO[]>([]);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    const [settingsRes, erpRes, auditRes] = await Promise.all([
      api.getSettings().catch(() => null),
      api.getErpConnections().catch(() => null),
      isAdmin ? api.getAuditLogs(10).catch(() => null) : Promise.resolve(null),
    ]);
    if (settingsRes) {
      setCompanyName(settingsRes.companyName);
      setFacilityName(settingsRes.primaryFacilityName);
      setPrimaryERP(settingsRes.primaryErpProvider);
      setCriticalDaysThreshold(String(settingsRes.criticalDaysThreshold));
      setWarningDaysThreshold(String(settingsRes.warningDaysThreshold));
      setNotifyCriticalShortage(settingsRes.notifyCriticalShortage);
      setNotifyPoDelay(settingsRes.notifyPoDelay);
      setNotifyDailyDigest(settingsRes.notifyDailyDigest);
      setAmbientGlow(settingsRes.uiAmbientGlow);
      setMicroAnimations(settingsRes.uiMicroAnimations);
    }
    if (erpRes) setErpConnections(erpRes.data);
    if (auditRes) setAuditLogs(auditRes.data);
  }, [isAdmin]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSaveSettings = async () => {
    setIsSaving(true);
    setBanner(null);
    try {
      await api.updateSettings({
        companyName,
        primaryFacilityName: facilityName,
        primaryErpProvider: primaryERP,
        criticalDaysThreshold: Number(criticalDaysThreshold),
        warningDaysThreshold: Number(warningDaysThreshold),
        notifyCriticalShortage,
        notifyPoDelay,
        notifyDailyDigest,
        uiAmbientGlow: ambientGlow,
        uiMicroAnimations: microAnimations,
      });
      await Promise.all([refreshSummary(), loadSettings()]);
      setBanner({ type: 'success', text: 'Preferences saved to database and risk thresholds recalculated.' });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update settings.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSyncErp = async (id: string) => {
    setSyncingId(id);
    setBanner(null);
    try {
      const res = await api.syncErpConnection(id);
      setBanner({ type: res.ok ? 'success' : 'error', text: res.message });
      await loadSettings();
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof ApiError ? err.message : 'ERP sync failed.' });
    } finally {
      setSyncingId(null);
    }
  };

  return (
    <div className="space-y-6 px-4 sm:px-6 lg:px-8 max-w-[1600px] mx-auto">
      <PageHeader
        breadcrumbs={['SupplyShield', 'System Preferences']}
        title="Workspace Configuration & Connectivity"
        subtitle="Configure live risk detection thresholds, ERP connectors, and inspect backend health & audit history."
        actions={
          <NeumorphicButton
            variant="primary"
            size="md"
            isLoading={isSaving}
            disabled={!isAdmin}
            onClick={() => void handleSaveSettings()}
            leftIcon={<Save className="w-4 h-4" />}
          >
            Save Preferences
          </NeumorphicButton>
        }
      />

      {!isAdmin && (
        <div className="p-3 rounded-xl bg-white/[0.04] border border-white/15 text-xs text-white/70">
          Read-only view: sign in as an <strong className="text-white">admin</strong> user to modify workspace settings or trigger ERP syncs.
        </div>
      )}

      {banner && (
        <div className={`p-4 rounded-2xl liquid-glass flex items-center justify-between text-xs border ${banner.type === 'success' ? 'border-[#0FD3F2]/40' : 'border-[#921CC0]/40'}`}>
          <div className="flex items-center gap-2 text-white">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#0FD3F2]" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#921CC0]" />
            )}
            <span>{banner.text}</span>
          </div>
          <button onClick={() => setBanner(null)} className="text-white/70 hover:text-white">Dismiss</button>
        </div>
      )}

      <GlassPanel className="p-6 border border-palette-cyan/20 bg-palette-indigo/10">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-start gap-4">
            <div className="p-3.5 rounded-2xl bg-palette-indigo/30 text-palette-cyan border border-palette-cyan/30 flex-shrink-0">
              <Database className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-palette-cyan">Integration Topology Status</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[#0FD3F2]/15 text-[#0FD3F2] border border-[#0FD3F2]/30 font-semibold">
                  Phase 2: Live Full-Stack API
                </span>
              </div>
              <h3 className="text-base font-semibold text-white">Fastify API Connected • Persistent SQLite + SSE</h3>
              <p className="text-xs text-white/60 mt-1 max-w-2xl leading-relaxed">
                All KPIs, charts, 3D network topology, imports, escalations, and risk calculations are served live by `/api/v1/*` with persistent storage and role-based access control.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 min-w-[240px] text-xs">
            <div className="p-2.5 rounded-xl bg-palette-void/60 border border-[#0FD3F2]/30">
              <span className="text-white/50 block text-[10px]">REST API Gateway</span>
              <span className="font-mono text-[#0FD3F2] font-semibold">Live / Port 4000</span>
            </div>
            <div className="p-2.5 rounded-xl bg-palette-void/60 border border-white/10">
              <span className="text-white/50 block text-[10px]">ERP Adapters</span>
              <span className="font-mono text-white font-semibold">{erpConnections.length} Registered</span>
            </div>
          </div>
        </div>
      </GlassPanel>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <GlassPanel className="p-6 space-y-4">
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Building className="w-4 h-4 text-white/70" />
            Manufacturing Facility Profile
          </h3>
          <div className="space-y-4">
            <InsetInput label="Enterprise Company Name" value={companyName} onChange={(e) => setCompanyName(e.target.value)} disabled={!isAdmin} />
            <InsetInput label="Primary Manufacturing Facility" value={facilityName} onChange={(e) => setFacilityName(e.target.value)} disabled={!isAdmin} />
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider block">Primary ERP Source System</label>
              <select
                value={primaryERP}
                disabled={!isAdmin}
                onChange={(e) => setPrimaryERP(e.target.value)}
                className="w-full rounded-xl px-3.5 py-2.5 text-xs text-white bg-[#0B0B0B] border border-white/15 focus:outline-none"
              >
                <option value="sap_s4hana">SAP S/4HANA (Cloud Edition)</option>
                <option value="oracle_netsuite">Oracle NetSuite Enterprise ERP</option>
                <option value="dynamics_365">Microsoft Dynamics 365 Supply Chain</option>
                <option value="siemens_teamcenter">Siemens Teamcenter PLM</option>
                <option value="csv_manual">Manual CSV / JSON Ingestion</option>
              </select>
            </div>
          </div>
        </GlassPanel>

        <GlassPanel className="p-6 space-y-4">
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Sliders className="w-4 h-4 text-white/70" />
            AI Risk Detection Thresholds
          </h3>
          <div className="space-y-4">
            <InsetInput
              label="Critical Shortage Threshold (Days of Coverage)"
              type="number"
              value={criticalDaysThreshold}
              disabled={!isAdmin}
              onChange={(e) => setCriticalDaysThreshold(e.target.value)}
              helperText="Saving immediately recalculates material buckets and alerts."
            />
            <InsetInput
              label="Warning Buffer Threshold (Days of Coverage)"
              type="number"
              value={warningDaysThreshold}
              disabled={!isAdmin}
              onChange={(e) => setWarningDaysThreshold(e.target.value)}
              helperText="Must be greater than the critical threshold."
            />
          </div>
        </GlassPanel>

        <GlassPanel className="p-6 space-y-4">
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Bell className="w-4 h-4 text-white/70" />
            Alerts &amp; Escalations
          </h3>
          <div className="space-y-3">
            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-white">Emergency Shortage Alerts</p>
                <p className="text-[11px] text-white/60">Alert when coverage drops below {criticalDaysThreshold} days</p>
              </div>
              <input type="checkbox" checked={notifyCriticalShortage} disabled={!isAdmin} onChange={(e) => setNotifyCriticalShortage(e.target.checked)} className="w-4 h-4 accent-[#0FD3F2]" />
            </label>
            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-white">Purchase Order Delay Notifications</p>
                <p className="text-[11px] text-white/60">Alert when carrier ETA slips past 48 hours</p>
              </div>
              <input type="checkbox" checked={notifyPoDelay} disabled={!isAdmin} onChange={(e) => setNotifyPoDelay(e.target.checked)} className="w-4 h-4 accent-[#0FD3F2]" />
            </label>
            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-white">Daily Executive Digest</p>
                <p className="text-[11px] text-white/60">Scheduled morning risk summary</p>
              </div>
              <input type="checkbox" checked={notifyDailyDigest} disabled={!isAdmin} onChange={(e) => setNotifyDailyDigest(e.target.checked)} className="w-4 h-4 accent-[#0FD3F2]" />
            </label>
          </div>
        </GlassPanel>

        <GlassPanel className="p-6 space-y-4">
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Eye className="w-4 h-4 text-white/70" />
            Appearance &amp; Visual Experience
          </h3>
          <div className="space-y-3">
            <div className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10">
              <div>
                <p className="text-xs font-semibold text-white">Interface Theme Mode</p>
                <p className="text-[11px] text-white/60">Switch obsidian dark and ceramic light modes</p>
              </div>
              <ThemeToggle variant="pill" />
            </div>
            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-white">Specular Surface Sheen</p>
                <p className="text-[11px] text-white/60">Dual-pole magenta/cyan specular borders</p>
              </div>
              <input type="checkbox" checked={ambientGlow} disabled={!isAdmin} onChange={(e) => setAmbientGlow(e.target.checked)} className="w-4 h-4 accent-[#0FD3F2]" />
            </label>
            <label className="flex items-center justify-between p-3 rounded-xl bg-white/[0.03] border border-white/10 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-white">Interactive Micro-Animations</p>
                <p className="text-[11px] text-white/60">Hover elevations and telemetry pulses</p>
              </div>
              <input type="checkbox" checked={microAnimations} disabled={!isAdmin} onChange={(e) => setMicroAnimations(e.target.checked)} className="w-4 h-4 accent-[#0FD3F2]" />
            </label>
          </div>
        </GlassPanel>
      </div>

      {/* Live ERP Connections */}
      <GlassPanel className="p-6 space-y-4">
        <h3 className="text-base font-semibold text-white flex items-center gap-2">
          <Database className="w-4 h-4 text-[#0FD3F2]" />
          ERP &amp; PLM Connector Registry
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {erpConnections.map((conn) => (
            <div key={conn.id} className="p-4 rounded-xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">{conn.displayName}</p>
                <p className="text-[10px] font-mono text-white/50 truncate">{conn.baseUrl || 'Not configured'}</p>
                <div className="mt-1.5 flex items-center gap-2">
                  <StatusBadge
                    status={conn.lastSyncStatus === 'success' ? 'on_track' : conn.lastSyncStatus === 'warning' ? 'warning' : 'info'}
                    label={conn.lastSyncStatus || 'idle'}
                    size="sm"
                  />
                </div>
              </div>
              {isAdmin && (
                <NeumorphicButton
                  variant="secondary"
                  size="sm"
                  isLoading={syncingId === conn.id}
                  leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                  onClick={() => void handleSyncErp(conn.id)}
                >
                  Sync
                </NeumorphicButton>
              )}
            </div>
          ))}
        </div>
      </GlassPanel>

      {/* Admin Audit Log */}
      {isAdmin && (
        <GlassPanel className="p-6 space-y-4">
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#0FD3F2]" />
            Recent Audit Logs
          </h3>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-white/50">No state mutations recorded yet.</p>
          ) : (
            <div className="divide-y divide-white/[0.06] text-xs">
              {auditLogs.map((log) => (
                <div key={log.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <span className="font-mono text-[#0FD3F2] font-medium">{log.action}</span>
                    <span className="text-white/50 ml-2">{log.entityType} {log.entityId ?? ''}</span>
                  </div>
                  <div className="text-right font-mono text-[11px] text-white/50">
                    <span>{log.actorEmail ?? 'system'}</span>
                    <span className="ml-2">{log.createdAt.slice(0, 19)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </GlassPanel>
      )}
    </div>
  );
};
