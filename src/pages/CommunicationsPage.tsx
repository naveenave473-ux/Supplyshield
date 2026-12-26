import React, { useState, useEffect, useCallback } from 'react';
import {
  MessageSquareShare,
  Copy,
  Check,
  Send,
  Building2,
  FileText,
  Clock,
  CheckCircle2,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/common/PageHeader';
import { GlassPanel } from '../components/common/GlassPanel';
import { NeumorphicButton } from '../components/common/NeumorphicButton';
import { StatusBadge } from '../components/common/StatusBadge';
import { api, ApiError, type SupplierWithRisk } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import type { CommunicationTemplate, MessageLog, PurchaseOrder } from '../types';

export const CommunicationsPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { liveVersion, hasRole } = useAuth();
  const canSend = hasRole('admin', 'buyer');

  const [suppliers, setSuppliers] = useState<SupplierWithRisk[]>([]);
  const [templates, setTemplates] = useState<CommunicationTemplate[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [selectedPoId, setSelectedPoId] = useState<string>('');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('TMPL-01');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [copied, setCopied] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sendBanner, setSendBanner] = useState<string | null>(null);
  const [sentHistory, setSentHistory] = useState<MessageLog[]>([]);

  const loadStaticOptions = useCallback(async () => {
    const [supRes, tmplRes, poRes, msgRes] = await Promise.all([
      api.getSuppliers({ includeAlternates: true }).catch(() => null),
      api.getTemplates().catch(() => null),
      api.getPurchaseOrders({ page: 1, pageSize: 50 }).catch(() => null),
      api.getMessages().catch(() => null),
    ]);

    if (supRes && supRes.data.length > 0) {
      setSuppliers(supRes.data);
      const paramSup = searchParams.get('supplier');
      const matched = paramSup
        ? supRes.data.find(
            (s) =>
              s.id === paramSup ||
              s.name.toLowerCase().includes(paramSup.toLowerCase())
          )
        : undefined;
      setSelectedSupplierId((prev) => prev || matched?.id || supRes.data[0].id);
    }
    if (tmplRes && tmplRes.data.length > 0) {
      setTemplates(tmplRes.data);
      setSelectedTemplateId((prev) => prev || tmplRes.data[0].id);
    }
    if (poRes) {
      setPurchaseOrders(poRes.data);
      const paramPo = searchParams.get('po');
      if (paramPo) {
        const matchedPo = poRes.data.find((p) => p.poNumber === paramPo || p.id === paramPo);
        if (matchedPo) setSelectedPoId(matchedPo.id);
      }
    }
    if (msgRes) {
      setSentHistory(msgRes.data);
    }
  }, [searchParams]);

  useEffect(() => {
    void loadStaticOptions();
  }, [loadStaticOptions, liveVersion]);

  useEffect(() => {
    if (!selectedSupplierId || !selectedTemplateId) return;
    let cancelled = false;
    api
      .renderTemplate({
        templateId: selectedTemplateId,
        supplierId: selectedSupplierId,
        purchaseOrderId: selectedPoId || undefined,
      })
      .then((res) => {
        if (!cancelled) {
          setSubject(res.subject);
          setBody(res.body);
        }
      })
      .catch(() => {
        // Keep current editor contents on error
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTemplateId, selectedSupplierId, selectedPoId]);

  const activeSupplier = suppliers.find((s) => s.id === selectedSupplierId) ?? suppliers[0];

  const handleCopyToClipboard = async () => {
    const fullText = `To: ${activeSupplier?.contactEmail ?? ''}\nSubject: ${subject}\n\n${body}`;
    try {
      await navigator.clipboard.writeText(fullText);
    } catch {
      // Fallback
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2500);
  };

  const handleSendMessage = async () => {
    if (!activeSupplier) return;
    setIsSending(true);
    try {
      const res = await api.sendMessage({
        supplierId: activeSupplier.id,
        purchaseOrderId: selectedPoId || undefined,
        templateId: selectedTemplateId,
        recipientEmail: activeSupplier.contactEmail,
        subject,
        body,
        sendNow: true,
      });
      setSendBanner(
        `Transmission ${res.id} logged to ${res.recipientEmail} (mode: ${res.dispatchMode}).`
      );
      const msgRes = await api.getMessages();
      setSentHistory(msgRes.data);
      window.setTimeout(() => setSendBanner(null), 5000);
    } catch (err) {
      setSendBanner(err instanceof ApiError ? err.message : 'Failed to send message.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="space-y-6 px-4 sm:px-6 lg:px-8 max-w-[1600px] mx-auto">
      <PageHeader
        breadcrumbs={['SupplyShield', 'Supplier Engagement']}
        title="Supplier Communications & Escalation Hub"
        subtitle="Generate expediting requests, risk notices, and RFQs populated server-side with live DB coverage and PO context."
      />

      {sendBanner && (
        <div className="p-4 rounded-2xl liquid-glass border border-palette-cyan/40 text-white flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-palette-cyan flex-shrink-0" />
            <span className="font-medium">{sendBanner}</span>
          </div>
          <button onClick={() => setSendBanner(null)} className="text-white/70 hover:text-white px-2 py-0.5 rounded border border-white/15">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="space-y-5">
          <GlassPanel className="p-5 space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-palette-cyan flex items-center gap-2">
              <Building2 className="w-4 h-4 text-palette-cyan" />
              Recipient Vendor &amp; PO
            </h4>

            <div>
              <label className="text-[11px] text-white/60 block mb-1">Select Supplier</label>
              <select
                value={selectedSupplierId}
                onChange={(e) => {
                  setSelectedSupplierId(e.target.value);
                  setSelectedPoId('');
                }}
                className="w-full rounded-xl px-3 py-2.5 text-xs text-white bg-[#0B0B0B] border border-white/15 focus:outline-none focus:border-palette-cyan/50"
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id} className="bg-[#0B0B0B] text-white">
                    {s.name} ({s.location})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] text-white/60 block mb-1">Referenced PO (optional)</label>
              <select
                value={selectedPoId}
                onChange={(e) => setSelectedPoId(e.target.value)}
                className="w-full rounded-xl px-3 py-2.5 text-xs text-white bg-[#0B0B0B] border border-white/15 font-mono focus:outline-none focus:border-palette-cyan/50"
              >
                <option value="">Auto-pick highest-risk PO</option>
                {purchaseOrders.map((po) => (
                  <option key={po.id} value={po.id} className="bg-[#0B0B0B] text-white">
                    {po.poNumber} — {po.supplierName}
                  </option>
                ))}
              </select>
            </div>

            {activeSupplier && (
              <div className="p-3.5 rounded-xl bg-palette-indigo/15 border border-white/10 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-white/60">Contact Person:</span>
                  <span className="text-palette-cyan font-medium">{activeSupplier.contactName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-white/60">Direct Email:</span>
                  <span className="text-palette-cerulean font-mono truncate max-w-[160px]">{activeSupplier.contactEmail}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-white/60">Risk Status:</span>
                  <StatusBadge status={activeSupplier.riskLevel} size="sm" />
                </div>
              </div>
            )}
          </GlassPanel>

          <GlassPanel className="p-5 space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-palette-cyan flex items-center gap-2">
              <FileText className="w-4 h-4 text-palette-cyan" />
              Escalation Templates
            </h4>

            <div className="space-y-2">
              {templates.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setSelectedTemplateId(t.id)}
                  className={`w-full text-left p-3.5 rounded-xl border text-xs transition-all duration-150 ${
                    selectedTemplateId === t.id
                      ? 'border-palette-cyan/50 text-white bg-gradient-to-r from-palette-void/70 to-palette-indigo/50'
                      : 'border-white/[0.06] text-white/70 hover:text-white hover:border-palette-cyan/20 hover:bg-white/[0.03]'
                  }`}
                >
                  <p className={`font-semibold ${selectedTemplateId === t.id ? 'text-palette-cyan' : 'text-white'}`}>{t.title}</p>
                  <p className="text-[10px] text-white/50 mt-0.5 line-clamp-1">{t.subject}</p>
                </button>
              ))}
            </div>
          </GlassPanel>
        </div>

        <div className="lg:col-span-2">
          <GlassPanel className="p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-white/10">
              <div>
                <h3 className="text-base font-semibold text-white flex items-center gap-2">
                  <MessageSquareShare className="w-4 h-4 text-palette-cyan" />
                  Official Procurement Transmission
                </h3>
                <p className="text-xs text-white/60">Populated live via `/api/v1/communications/render`</p>
              </div>

              <div className="flex items-center gap-2">
                <NeumorphicButton
                  variant={copied ? 'inset' : 'raised'}
                  size="sm"
                  onClick={() => void handleCopyToClipboard()}
                  leftIcon={copied ? <Check className="w-3.5 h-3.5 text-palette-cyan" /> : <Copy className="w-3.5 h-3.5 text-white/70" />}
                >
                  {copied ? 'Copied' : 'Copy Message'}
                </NeumorphicButton>

                <NeumorphicButton
                  variant="primary"
                  size="sm"
                  disabled={!canSend || !activeSupplier}
                  isLoading={isSending}
                  onClick={() => void handleSendMessage()}
                  leftIcon={<Send className="w-3.5 h-3.5" />}
                >
                  Send Transmission
                </NeumorphicButton>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider block">Subject Line</label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-xl px-4 py-2.5 text-sm text-white bg-white/[0.03] border border-white/15 focus:outline-none focus:border-palette-cyan/60 font-medium"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider block">Message Body</label>
              <textarea
                rows={12}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="w-full rounded-2xl p-4 text-xs font-mono text-white bg-white/[0.03] border border-white/15 focus:outline-none focus:border-palette-cyan/60 leading-relaxed resize-y"
              />
            </div>

            <div className="pt-2 flex items-center justify-between text-[11px] text-white/50">
              <span>Live DB tags substituted server-side</span>
              <span className="font-mono text-palette-cyan">{body.length} characters</span>
            </div>
          </GlassPanel>
        </div>
      </div>

      <GlassPanel className="p-6 space-y-4">
        <h3 className="text-base font-semibold text-white flex items-center gap-2">
          <Clock className="w-4 h-4 text-palette-cyan" />
          Recent Outbound Escalations &amp; Transmissions
        </h3>

        <div className="divide-y divide-white/[0.06]">
          {sentHistory.map((item) => (
            <div key={item.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs hover:bg-white/[0.02] px-2 rounded-xl transition-colors">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-bold text-palette-cyan">{item.id}</span>
                  <span className="text-white font-medium">{item.recipientSupplier}</span>
                  <span className="text-white/50">({item.recipientEmail})</span>
                </div>
                <p className="text-white font-medium mt-1">{item.subject}</p>
                <p className="text-white/60 text-[11px] mt-0.5 line-clamp-1">{item.body}</p>
              </div>

              <div className="flex items-center gap-3 sm:text-right flex-shrink-0">
                <span className="text-[11px] text-white/50 font-mono">{String(item.timestamp).slice(0, 16).replace('T', ' ')}</span>
                <StatusBadge status={item.status === 'sent' ? 'on_track' : 'draft'} label={item.status} size="sm" />
              </div>
            </div>
          ))}
        </div>
      </GlassPanel>
    </div>
  );
};
