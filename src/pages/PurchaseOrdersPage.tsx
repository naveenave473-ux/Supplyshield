import React, { useState, useEffect, useCallback } from 'react';
import { Search, Truck, AlertTriangle, Send, Sparkles, Clock } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/common/PageHeader';
import { GlassPanel } from '../components/common/GlassPanel';
import { GlassTable, Column } from '../components/common/GlassTable';
import { StatusBadge } from '../components/common/StatusBadge';
import { InsetInput } from '../components/common/InsetInput';
import { NeumorphicButton } from '../components/common/NeumorphicButton';
import { ModalDrawer } from '../components/common/ModalDrawer';
import { api, type PurchaseOrderDetail } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { PurchaseOrder, POStatus } from '../types';

export const PurchaseOrdersPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { liveVersion, hasRole } = useAuth();
  const canEdit = hasRole('admin', 'buyer');

  const [searchQuery, setSearchQuery] = useState(searchParams.get('search') || '');
  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);
  const [statusFilter, setStatusFilter] = useState<'all' | POStatus>('all');
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [totalOrders, setTotalOrders] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [selectedPO, setSelectedPO] = useState<PurchaseOrderDetail | null>(null);
  const [sortColumn, setSortColumn] = useState<string>('orderDate');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [currentPage, setCurrentPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editStatus, setEditStatus] = useState<POStatus>('on_track');
  const [editEta, setEditEta] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const pageSize = 5;

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchQuery), 220);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  const loadOrders = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getPurchaseOrders({
        status: statusFilter,
        search: debouncedSearch,
        page: currentPage,
        pageSize,
        sortBy: sortColumn,
        sortDir: sortDirection,
      });
      setOrders(res.data);
      setTotalOrders(res.meta.total);
      setTotalPages(res.meta.totalPages);
      setStatusCounts(res.meta.statusCounts);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load purchase orders.');
    } finally {
      setIsLoading(false);
    }
  }, [statusFilter, debouncedSearch, currentPage, sortColumn, sortDirection]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders, liveVersion]);

  const handleOpenDetail = async (po: PurchaseOrder) => {
    setEditStatus(po.status);
    setEditEta(po.revisedDeliveryDate);
    setSelectedPO({ ...po, shipmentEvents: [] });
    try {
      const detail = await api.getPurchaseOrderDetail(po.id);
      setSelectedPO(detail);
      setEditStatus(detail.status);
      setEditEta(detail.revisedDeliveryDate);
    } catch {
      // Keep base PO data if detail request fails
    }
  };

  const handleSavePO = async () => {
    if (!selectedPO) return;
    setIsSaving(true);
    try {
      const updated = await api.updatePurchaseOrder(selectedPO.id, {
        status: editStatus,
        revisedDeliveryDate: editEta,
      });
      setSelectedPO({ ...selectedPO, ...updated });
      await loadOrders();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update purchase order.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSort = (colKey: string) => {
    if (sortColumn === colKey) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortColumn(colKey);
      setSortDirection('asc');
    }
    setCurrentPage(1);
  };

  const statusTabs: Array<{ id: 'all' | POStatus; label: string; count: number }> = [
    { id: 'all', label: 'All Orders', count: statusCounts.all ?? 0 },
    { id: 'critical', label: 'Critical', count: statusCounts.critical ?? 0 },
    { id: 'delayed', label: 'Delayed', count: statusCounts.delayed ?? 0 },
    { id: 'on_track', label: 'On Track', count: statusCounts.on_track ?? 0 },
    { id: 'draft', label: 'Drafts', count: statusCounts.draft ?? 0 },
    { id: 'received', label: 'Received', count: statusCounts.received ?? 0 },
  ];

  const columns: Column<PurchaseOrder>[] = [
    {
      key: 'poNumber',
      header: 'PO Number / Item',
      sortable: true,
      render: (po) => (
        <div>
          <span className="font-mono font-medium text-xs text-white block">{po.poNumber}</span>
          <span className="text-xs text-white/70 truncate max-w-[200px] block font-normal">{po.itemName}</span>
          <span className="text-[10px] text-white/40 font-mono">{po.itemCode}</span>
        </div>
      ),
    },
    {
      key: 'supplierName',
      header: 'Supplier',
      sortable: true,
      render: (po) => <span className="text-xs text-white font-normal block">{po.supplierName}</span>,
    },
    {
      key: 'quantity',
      header: 'Quantity',
      sortable: true,
      render: (po) => (
        <span className="font-mono text-xs text-white">
          {po.quantity.toLocaleString()} <span className="text-white/50">{po.unit}</span>
        </span>
      ),
    },
    {
      key: 'totalValue',
      header: 'Value ($)',
      sortable: true,
      render: (po) => (
        <span className="font-mono text-xs font-medium text-white">${po.totalValue.toLocaleString()}</span>
      ),
    },
    {
      key: 'revisedDeliveryDate',
      header: 'Dock ETA',
      sortable: true,
      render: (po) => {
        const isDelayed = po.status === 'delayed' || po.status === 'critical';
        return (
          <div className="font-mono text-xs">
            <span className={isDelayed ? (po.status === 'critical' ? 'text-[#921CC0] font-medium' : 'text-[#007CB8] font-medium') : 'text-[#0FD3F2]'}>
              {po.revisedDeliveryDate}
            </span>
            {isDelayed && (
              <span className="text-[10px] text-white/40 block line-through">{po.expectedDeliveryDate}</span>
            )}
          </div>
        );
      },
    },
    {
      key: 'deliveryProgress',
      header: 'Fulfillment',
      render: (po) => (
        <div className="space-y-1 min-w-[90px]">
          <div className="flex justify-between text-[11px] font-mono">
            <span className="text-white/80">{po.deliveryProgress}%</span>
          </div>
          <div className="h-1.5 w-full bg-black/60 rounded-full overflow-hidden border border-white/10">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                po.status === 'critical'
                  ? 'bg-[#921CC0] shadow-[0_0_8px_rgba(146,28,192,0.6)]'
                  : po.status === 'delayed'
                  ? 'bg-[#007CB8] shadow-[0_0_8px_rgba(0,124,184,0.6)]'
                  : 'bg-[#0FD3F2] shadow-[0_0_8px_rgba(15,211,242,0.6)]'
              }`}
              style={{ width: `${po.deliveryProgress}%` }}
            />
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      render: (po) => <StatusBadge status={po.status} size="sm" />,
    },
  ];

  return (
    <div className="space-y-6 px-4 sm:px-6 lg:px-8 max-w-[1600px] mx-auto">
      <PageHeader
        breadcrumbs={['SupplyShield', 'Procurement Orders']}
        title="Purchase Orders Intelligence"
        subtitle="Real-time tracking of active shipments, delivery deviations, and carrier milestone telemetries."
      />

      {errorMsg && (
        <div className="p-3 rounded-xl bg-[#921CC0]/15 border border-[#921CC0]/40 text-xs text-white">
          {errorMsg}
        </div>
      )}

      <GlassPanel className="p-4 flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-black/40 border border-white/10 overflow-x-auto w-full md:w-auto">
          {statusTabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setStatusFilter(tab.id);
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all duration-150 flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                statusFilter === tab.id
                  ? 'bg-gradient-to-r from-[#0FD3F2] to-[#007CB8] text-[#06040A] font-bold shadow-[0_2px_12px_rgba(15,211,242,0.4)]'
                  : 'text-white/65 hover:text-[#0FD3F2]'
              }`}
            >
              <span>{tab.label}</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                statusFilter === tab.id ? 'bg-black/20 text-[#06040A]' : 'bg-white/10 text-white/70'
              }`}>
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="w-full md:w-80">
          <InsetInput
            placeholder="Filter by PO, item, or supplier..."
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            onClear={() => {
              setSearchQuery('');
              setCurrentPage(1);
            }}
            leftIcon={<Search className="w-4 h-4" />}
          />
        </div>
      </GlassPanel>

      <div className="space-y-4">
        <GlassTable
          columns={columns}
          data={orders}
          keyExtractor={(po) => po.id}
          sortColumn={sortColumn}
          sortDirection={sortDirection}
          onSort={handleSort}
          onRowClick={(po) => void handleOpenDetail(po)}
          emptyMessage={isLoading ? 'Loading live purchase orders...' : 'No purchase orders match your filter criteria.'}
        />

        <div className="flex items-center justify-between px-2 text-xs text-white/60">
          <span>
            Showing {totalOrders === 0 ? 0 : (currentPage - 1) * pageSize + 1} to{' '}
            {Math.min(currentPage * pageSize, totalOrders)} of {totalOrders} orders
          </span>

          <div className="flex items-center gap-2">
            <NeumorphicButton
              variant="secondary"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => p - 1)}
            >
              Previous
            </NeumorphicButton>
            <span className="font-mono text-white px-2">
              Page {currentPage} of {totalPages}
            </span>
            <NeumorphicButton
              variant="secondary"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => p + 1)}
            >
              Next
            </NeumorphicButton>
          </div>
        </div>
      </div>

      <ModalDrawer
        isOpen={!!selectedPO}
        onClose={() => setSelectedPO(null)}
        title={selectedPO?.poNumber || 'Purchase Order Details'}
        subtitle={`Supplier: ${selectedPO?.supplierName} • Destination: ${selectedPO?.destinationFacility}`}
        width="max-w-2xl"
        footer={
          <>
            <NeumorphicButton variant="ghost" size="md" onClick={() => setSelectedPO(null)}>
              Close
            </NeumorphicButton>
            <NeumorphicButton
              variant="primary"
              size="md"
              leftIcon={<Send className="w-4 h-4" />}
              onClick={() => {
                if (selectedPO) {
                  navigate(`/communications?supplier=${encodeURIComponent(selectedPO.supplierName)}&po=${selectedPO.poNumber}`);
                }
              }}
            >
              Expedite In Communications
            </NeumorphicButton>
          </>
        }
      >
        {selectedPO && (
          <div className="space-y-6">
            <div
              className={`p-4 rounded-2xl border flex items-start gap-3 ${
                selectedPO.status === 'critical'
                  ? 'bg-[#FF6B6B]/10 border-[#FF6B6B]/30 text-[#FF6B6B]'
                  : selectedPO.status === 'delayed'
                  ? 'bg-[#E5A53D]/10 border-[#E5A53D]/30 text-[#E5A53D]'
                  : 'bg-[#3DD598]/10 border-[#3DD598]/30 text-[#3DD598]'
              }`}
            >
              <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <div>
                <div className="flex items-center gap-2 font-medium text-sm text-white">
                  <span>Status:</span>
                  <StatusBadge status={selectedPO.status} size="sm" />
                </div>
                {selectedPO.delayReason ? (
                  <p className="text-xs mt-1 text-white/90 leading-relaxed">
                    <strong>Identified Delay Root Cause:</strong> {selectedPO.delayReason}
                  </p>
                ) : (
                  <p className="text-xs mt-1 text-white/80">
                    All transit waypoints are progressing according to SLA schedule.
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="p-3.5 rounded-xl bg-black/40 border border-white/10">
                <span className="text-[11px] text-white/50 uppercase tracking-wider block">Material Item</span>
                <span className="font-medium text-sm text-white mt-1 block">{selectedPO.itemName}</span>
                <span className="text-xs font-mono text-white/40">{selectedPO.itemCode}</span>
              </div>

              <div className="p-3.5 rounded-xl bg-black/40 border border-white/10">
                <span className="text-[11px] text-white/50 uppercase tracking-wider block">Total Order Value</span>
                <span className="font-medium text-base font-mono text-white mt-1 block">
                  ${selectedPO.totalValue.toLocaleString()}
                </span>
                <span className="text-xs text-white/60">
                  {selectedPO.quantity.toLocaleString()} {selectedPO.unit} @ ${selectedPO.unitPrice}/{selectedPO.unit}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-black/40 border border-white/10">
                <span className="text-[11px] text-white/50 uppercase tracking-wider block">Original Dock Date</span>
                <span className="font-mono text-sm text-white mt-1 block">{selectedPO.expectedDeliveryDate}</span>
              </div>

              <div className="p-3.5 rounded-xl bg-black/40 border border-white/10">
                <span className="text-[11px] text-white/50 uppercase tracking-wider block">Revised Expected Dock</span>
                <span className="font-mono text-sm font-medium mt-1 block text-white">
                  {selectedPO.revisedDeliveryDate}
                </span>
              </div>
            </div>

            {canEdit && (
              <div className="p-4 rounded-2xl liquid-glass border border-[#0FD3F2]/25 space-y-3">
                <h4 className="text-xs font-mono uppercase tracking-wider text-[#0FD3F2]">
                  Update PO ETA / Status (Buyer/Admin)
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as POStatus)}
                    className="rounded-xl px-3 py-2 text-xs text-white bg-[#0B0B0B] border border-white/15"
                  >
                    <option value="draft">Draft</option>
                    <option value="on_track">On Track</option>
                    <option value="delayed">Delayed</option>
                    <option value="critical">Critical</option>
                    <option value="received">Received</option>
                  </select>
                  <input
                    type="date"
                    value={editEta}
                    onChange={(e) => setEditEta(e.target.value)}
                    className="rounded-xl px-3 py-2 text-xs text-white bg-[#0B0B0B] border border-white/15 font-mono"
                  />
                </div>
                <NeumorphicButton variant="primary" size="sm" isLoading={isSaving} onClick={() => void handleSavePO()}>
                  Save & Recalculate Risks
                </NeumorphicButton>
              </div>
            )}

            <div className="p-4 rounded-2xl liquid-glass space-y-3">
              <h4 className="text-xs font-medium uppercase tracking-wider text-white flex items-center gap-2">
                <Truck className="w-4 h-4 text-white/80" />
                Freight Carrier Telemetry
              </h4>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-white/50 block">Freight Carrier</span>
                  <span className="font-medium text-white">{selectedPO.carrier || 'TBD'}</span>
                </div>
                <div>
                  <span className="text-white/50 block">Tracking Waybill #</span>
                  <span className="font-mono text-white font-medium">{selectedPO.trackingNumber || 'Pending'}</span>
                </div>
              </div>

              <div className="pt-2">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-white/60">Transit Milestone Completion</span>
                  <span className="font-mono text-white">{selectedPO.deliveryProgress}%</span>
                </div>
                <div className="h-2 w-full bg-black/60 rounded-full overflow-hidden border border-white/10">
                  <div
                    className="h-full rounded-full bg-white transition-all duration-500 shadow-[0_0_8px_rgba(255,255,255,0.6)]"
                    style={{ width: `${selectedPO.deliveryProgress}%` }}
                  />
                </div>
              </div>

              {selectedPO.shipmentEvents.length > 0 && (
                <div className="pt-3 border-t border-white/[0.08] space-y-2">
                  <span className="text-[10px] font-mono uppercase text-white/50 flex items-center gap-1.5">
                    <Clock className="w-3 h-3" /> Event History
                  </span>
                  {selectedPO.shipmentEvents.map((ev) => (
                    <div key={ev.id} className="p-2.5 rounded-xl bg-black/40 border border-white/10 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[#0FD3F2] uppercase text-[10px]">{ev.eventType}</span>
                        <span className="font-mono text-[10px] text-white/40">{ev.occurredAt.slice(0, 16).replace('T', ' ')}</span>
                      </div>
                      {ev.location && <p className="text-white/70 text-[11px]">{ev.location}</p>}
                      {ev.note && <p className="text-white/85 text-[11px] mt-0.5">{ev.note}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 rounded-2xl liquid-glass border border-white/20 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Sparkles className="w-5 h-5 text-white/80" />
                <div>
                  <h5 className="text-xs font-medium text-white">AI Alternate Sourcing Available</h5>
                  <p className="text-[11px] text-white/60">Mitigate delivery gap with pre-screened alternative vendor.</p>
                </div>
              </div>
              <NeumorphicButton variant="primary" size="sm" onClick={() => navigate('/recommendations')}>
                View Alternate
              </NeumorphicButton>
            </div>
          </div>
        )}
      </ModalDrawer>
    </div>
  );
};
