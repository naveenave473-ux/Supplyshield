import React, { useState, useEffect, useCallback } from 'react';
import {
  Sparkles,
  ArrowRight,
  CheckCircle2,
  Clock,
  Send,
  DollarSign,
  FileCheck,
  ShieldCheck,
  TrendingDown,
  RefreshCw,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/common/PageHeader';
import { GlassPanel } from '../components/common/GlassPanel';
import { GlassCard } from '../components/common/GlassCard';
import { NeumorphicButton } from '../components/common/NeumorphicButton';
import { api, ApiError, type RecommendationMeta } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Recommendation } from '../types';

export const RecommendationsPage: React.FC = () => {
  const navigate = useNavigate();
  const { liveVersion, hasRole, refreshSummary } = useAuth();
  const canAction = hasRole('admin', 'buyer');
  const canScan = hasRole('admin', 'buyer', 'analyst');

  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [meta, setMeta] = useState<RecommendationMeta>({
    activeCount: 0,
    totalProtectedValue: 0,
    avgLeadTimeSavedDays: 0,
  });
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);

  const loadRecommendations = useCallback(async () => {
    try {
      const res = await api.getRecommendations();
      setRecommendations(res.data);
      setMeta(res.meta);
    } catch {
      // Keep previous list on transient error
    }
  }, []);

  useEffect(() => {
    void loadRecommendations();
  }, [loadRecommendations, liveVersion]);

  const handleScan = async () => {
    setIsScanning(true);
    try {
      const res = await api.scanRecommendations();
      setActionFeedback(
        res.createdRecommendations.length > 0
          ? `MCDA scan generated ${res.createdRecommendations.length} new sourcing plan(s).`
          : `Scanned ${res.scannedMaterials} at-risk material(s); all eligible plans are already active.`
      );
      await loadRecommendations();
    } catch (err) {
      setActionFeedback(err instanceof ApiError ? err.message : 'Scan failed.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleApplyRecommendation = async (rec: Recommendation) => {
    try {
      const res = await api.applyRecommendation(rec.id);
      setActionFeedback(
        `Applied plan for "${rec.targetMaterialName}". Staged draft ${res.stagedPurchaseOrder.poNumber} ($${res.stagedPurchaseOrder.totalValue.toLocaleString()}) in Purchase Orders.`
      );
      await Promise.all([loadRecommendations(), refreshSummary()]);
    } catch (err) {
      setActionFeedback(err instanceof ApiError ? err.message : 'Failed to apply recommendation.');
    }
  };

  const handleDismiss = async (recId: string) => {
    try {
      await api.dismissRecommendation(recId, 'Dismissed by procurement operator');
      await Promise.all([loadRecommendations(), refreshSummary()]);
    } catch (err) {
      setActionFeedback(err instanceof ApiError ? err.message : 'Failed to dismiss plan.');
    }
  };

  return (
    <div className="space-y-8 max-w-7xl mx-auto px-4 sm:px-6">
      <PageHeader
        breadcrumbs={['SupplyShield AI', 'Autonomous Mitigation Engine']}
        title="Sourcing Recommendations & Mitigation Plans"
        subtitle="Ranked alternative supplier sourcing plans computed by the backend MCDA engine over Approved Vendor List (AVL) data."
        actions={
          canScan ? (
            <NeumorphicButton
              variant="secondary"
              size="md"
              isLoading={isScanning}
              leftIcon={<RefreshCw className="w-4 h-4" />}
              onClick={() => void handleScan()}
            >
              Run Mitigation Scan
            </NeumorphicButton>
          ) : undefined
        }
      />

      {actionFeedback && (
        <div className="p-4 rounded-2xl liquid-glass border border-palette-cyan/40 text-white flex items-center justify-between text-xs shadow-glow-cyan/20">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-palette-cyan flex-shrink-0" />
            <span className="font-medium text-sm text-white">{actionFeedback}</span>
          </div>
          <button
            onClick={() => setActionFeedback(null)}
            className="text-white/70 hover:text-white font-medium px-3 py-1 rounded-lg bg-palette-cyan/10 border border-palette-cyan/30"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
        <GlassCard className="p-5 flex items-center gap-4">
          <div className="p-3.5 rounded-2xl bg-palette-indigo/30 text-palette-cyan border border-palette-cyan/30">
            <Sparkles className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-white/60 block">
              Active AI Mitigation Plans
            </span>
            <span className="font-mono text-2xl font-bold text-palette-cyan mt-0.5 block">
              {meta.activeCount} Ready
            </span>
          </div>
        </GlassCard>

        <GlassCard className="p-5 flex items-center gap-4">
          <div className="p-3.5 rounded-2xl bg-palette-royal/20 text-palette-magenta border border-palette-magenta/30">
            <DollarSign className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-white/60 block">
              Protected Factory Stoppage Value
            </span>
            <span className="font-mono text-2xl font-bold bg-gradient-to-r from-palette-magenta to-palette-cerulean bg-clip-text text-transparent mt-0.5 block">
              ${meta.totalProtectedValue.toLocaleString()} Total
            </span>
          </div>
        </GlassCard>

        <GlassCard className="p-5 flex items-center gap-4">
          <div className="p-3.5 rounded-2xl bg-palette-cobalt/20 text-palette-cerulean border border-palette-cerulean/30">
            <Clock className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-white/60 block">
              Average Lead Time Saved
            </span>
            <span className="font-mono text-2xl font-bold text-palette-cerulean mt-0.5 block">
              {meta.avgLeadTimeSavedDays} Days
            </span>
          </div>
        </GlassCard>
      </div>

      <div className="space-y-6">
        {recommendations.map((rec) => {
          const isApplied = rec.status === 'applied';
          if (rec.status === 'dismissed') return null;

          return (
            <GlassPanel
              key={rec.id}
              className={`p-6 sm:p-8 transition-all duration-300 ${
                isApplied ? 'border-palette-cyan/40 bg-palette-indigo/10' : 'border-white/10 hover:border-palette-cyan/30'
              }`}
            >
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-8">
                <div className="flex-1 space-y-6">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="text-xs font-mono font-bold px-2.5 py-1 rounded-md bg-palette-midnight/80 text-palette-cyan border border-palette-cyan/30">
                      {rec.id}
                    </span>
                    <span className="text-xs font-mono text-white/70 px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10">
                      Target SKU: {rec.targetMaterialSku}
                    </span>
                    <span className="text-xs font-mono font-medium px-2.5 py-1 rounded-md bg-palette-indigo/30 text-palette-cyan border border-palette-cyan/20 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-palette-cyan" />
                      Confidence: {rec.confidence}%
                    </span>
                    {isApplied && (
                      <span className="text-xs font-mono font-semibold px-3 py-1 rounded-full bg-gradient-to-r from-palette-cyan via-palette-cerulean to-palette-magenta text-white">
                        APPLIED TO WORKSPACE
                      </span>
                    )}
                  </div>

                  <h3 className="text-xl sm:text-2xl font-semibold text-white tracking-tight leading-snug">
                    {rec.title}
                  </h3>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                    <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-white/60 block">Compatibility</span>
                      <span className="font-mono font-bold text-base sm:text-lg text-palette-cyan mt-1 block">{rec.compatibilityScore}% Spec Match</span>
                    </div>
                    <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-white/60 block">Lead Time Delta</span>
                      <span className="font-mono font-bold text-base sm:text-lg text-palette-cyan mt-1 flex items-center gap-1">
                        <TrendingDown className="w-4 h-4 text-palette-cyan" />
                        -{rec.leadTimeImprovementDays} Days
                      </span>
                    </div>
                    <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-white/60 block">Unit Price Variance</span>
                      <span className={`font-mono font-bold text-base sm:text-lg mt-1 block ${rec.costVariancePercent <= 0 ? 'text-palette-cyan' : 'text-palette-magenta'}`}>
                        {rec.costVariancePercent > 0 ? '+' : ''}
                        {rec.costVariancePercent}%
                      </span>
                    </div>
                    <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-white/60 block">Capacity Buffer</span>
                      <span className="font-mono font-bold text-base sm:text-lg text-white mt-1 block">{rec.capacityAvailable}</span>
                    </div>
                  </div>

                  <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
                    <div>
                      <span className="text-white/50 block text-[11px] font-semibold uppercase tracking-wider mb-0.5">Current Sourcing Bottleneck</span>
                      <span className="text-palette-magenta font-semibold text-sm">{rec.currentSupplier}</span>
                    </div>
                    <div className="flex items-center justify-center p-2 rounded-full bg-palette-indigo/40 border border-palette-cyan/20">
                      <ArrowRight className="w-4 h-4 text-palette-cyan" />
                    </div>
                    <div>
                      <span className="text-white/50 block text-[11px] font-semibold uppercase tracking-wider mb-0.5">Recommended Alternative</span>
                      <span className="text-palette-cyan font-semibold text-sm">{rec.recommendedSupplier}</span>
                    </div>
                  </div>

                  <div className="space-y-3 pt-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-white/80 block">
                      Recommendation Rationale &amp; Verification
                    </span>
                    <ul className="space-y-2 text-xs">
                      {rec.rationale.map((point, idx) => (
                        <li key={idx} className="flex items-start gap-3 p-3 rounded-xl bg-white/[0.02] border border-white/[0.06]">
                          <CheckCircle2 className="w-4 h-4 text-palette-cyan flex-shrink-0 mt-0.5" />
                          <span className="leading-relaxed text-white/80 text-xs sm:text-sm">{point}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="flex flex-col gap-3 min-w-[220px] w-full lg:w-auto border-t lg:border-t-0 lg:border-l border-white/10 pt-6 lg:pt-0 lg:pl-8 justify-center">
                  <div className="p-4 rounded-2xl bg-palette-midnight/60 border border-palette-cyan/30 text-center mb-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-palette-cyan/80 block">
                      Protected Stoppage Value
                    </span>
                    <span className="font-mono text-xl sm:text-2xl font-bold bg-gradient-to-r from-palette-cyan via-palette-cerulean to-palette-magenta bg-clip-text text-transparent mt-1 block">
                      +${rec.potentialSavings.toLocaleString()}
                    </span>
                  </div>

                  {!isApplied ? (
                    <>
                      <NeumorphicButton
                        variant="primary"
                        size="md"
                        disabled={!canAction}
                        onClick={() => void handleApplyRecommendation(rec)}
                        className="w-full text-sm font-semibold"
                      >
                        Apply Sourcing Plan
                      </NeumorphicButton>

                      <NeumorphicButton
                        variant="raised"
                        size="md"
                        onClick={() => navigate(`/communications?supplier=${encodeURIComponent(rec.recommendedSupplierId)}`)}
                        leftIcon={<Send className="w-4 h-4 text-white/70" />}
                        className="w-full text-xs font-medium"
                      >
                        Contact Supplier
                      </NeumorphicButton>

                      {canAction && (
                        <button
                          onClick={() => void handleDismiss(rec.id)}
                          className="w-full text-xs font-medium text-white/60 hover:text-white hover:bg-white/[0.06] rounded-xl py-2.5 transition-all"
                        >
                          Dismiss Plan
                        </button>
                      )}
                    </>
                  ) : (
                    <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/20 text-center shadow-lg">
                      <FileCheck className="w-8 h-8 text-white mx-auto mb-1.5" />
                      <span className="text-sm font-semibold text-white block">Plan Active</span>
                      <span className="text-xs text-white/60">Staged as draft PO</span>
                    </div>
                  )}
                </div>
              </div>
            </GlassPanel>
          );
        })}
      </div>
    </div>
  );
};
