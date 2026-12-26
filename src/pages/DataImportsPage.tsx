import React, { useState, useEffect, useCallback } from 'react';
import { UploadCloud, FileSpreadsheet, CheckCircle2, Database, Info, Download, AlertCircle } from 'lucide-react';
import { PageHeader } from '../components/common/PageHeader';
import { GlassPanel } from '../components/common/GlassPanel';
import { GlassCard } from '../components/common/GlassCard';
import { NeumorphicButton } from '../components/common/NeumorphicButton';
import { GlassTable, Column } from '../components/common/GlassTable';
import { StatusBadge } from '../components/common/StatusBadge';
import { api, ApiError, type ImportJobSummary, type ImportRowDTO } from '../lib/api';
import { useAuth } from '../context/AuthContext';

export const DataImportsPage: React.FC = () => {
  const { liveVersion, hasRole, refreshSummary } = useAuth();
  const canImport = hasRole('admin', 'buyer');

  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [activeJob, setActiveJob] = useState<{
    id: string;
    fileName: string;
    rowsProcessed: number;
    validRows: number;
    warningRows: number;
    errorRows: number;
  } | null>(null);
  const [stagedRows, setStagedRows] = useState<ImportRowDTO[]>([]);
  const [importHistory, setImportHistory] = useState<ImportJobSummary[]>([]);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      const res = await api.getImports();
      setImportHistory(res.data);
    } catch {
      // Keep previous list on transient failure
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, liveVersion]);

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (!canImport) {
      setBanner({ type: 'error', text: 'Only admin or buyer roles can upload import batches.' });
      return;
    }
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      void uploadFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canImport) {
      setBanner({ type: 'error', text: 'Only admin or buyer roles can upload import batches.' });
      return;
    }
    if (e.target.files && e.target.files[0]) {
      void uploadFile(e.target.files[0]);
    }
  };

  const uploadFile = async (file: File) => {
    setBanner(null);
    setIsProcessing(true);
    try {
      const job = await api.uploadImportFile(file);
      setActiveJob(job);
      const rowsRes = await api.getImportRows(job.id);
      setStagedRows(rowsRes.data);
      await loadHistory();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to upload import file.';
      setBanner({ type: 'error', text: msg });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCommitImport = async () => {
    if (!activeJob) return;
    setIsCommitting(true);
    setBanner(null);
    try {
      const result = await api.commitImport(activeJob.id);
      setBanner({
        type: 'success',
        text: `Committed ${result.committedRows} row(s) from "${activeJob.fileName}" (${result.skippedRows} skipped). Risk engine recalculated.`,
      });
      setActiveJob(null);
      setStagedRows([]);
      await Promise.all([loadHistory(), refreshSummary()]);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to commit import job.',
      });
    } finally {
      setIsCommitting(false);
    }
  };

  const handleDownloadErrors = async (jobId: string) => {
    try {
      const csvText = await api.downloadImportErrorsCsv(jobId);
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${jobId}-issues.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to export error CSV.',
      });
    }
  };

  const handleLoadSampleCSV = () => {
    const sampleCsv = [
      'po_number,sku,supplier,quantity,expected_date,tracking_number',
      'PO-2026-98301,MCU-STM32-H743,Kyoto Nano-Silicon Ltd,5000,2027-02-15,TRK-SAP-98301',
      'PO-2026-98302,TI-BILLET-GR5-450,Titan Aerospace Metallurgy,250,2027-02-20,TRK-SAP-98302',
      'PO-2026-98303,OPT-QSFP28-100G,Vectron Dynamics Inc,600,2027-01-05,',
      'PO-2026-98304,CAP-UNKNOWN-99,Apex Microelectronics Inc,-100,2027-03-01,',
    ].join('\n');
    const sampleFile = new File([sampleCsv], 'SAP_S4HANA_PO_EXTRACT_DEMO.csv', { type: 'text/csv' });
    void uploadFile(sampleFile);
  };

  const previewColumns: Column<ImportRowDTO>[] = [
    {
      key: 'poNumber',
      header: 'PO Number',
      render: (r) => <span className="font-mono font-bold text-white text-xs">{r.poNumber || '—'}</span>,
    },
    {
      key: 'sku',
      header: 'SKU Code',
      render: (r) => <span className="font-mono text-xs text-white/70">{r.sku || '—'}</span>,
    },
    {
      key: 'supplier',
      header: 'Supplier',
      render: (r) => <span className="text-xs text-white">{r.supplier || '—'}</span>,
    },
    {
      key: 'quantity',
      header: 'Quantity',
      render: (r) => (
        <span className={`font-mono text-xs ${r.quantity <= 0 ? 'text-[#921CC0] font-bold' : 'text-white'}`}>
          {r.quantity.toLocaleString()}
        </span>
      ),
    },
    {
      key: 'expectedDate',
      header: 'Expected Dock Date',
      render: (r) => <span className="font-mono text-xs text-white/70">{r.expectedDate || '—'}</span>,
    },
    {
      key: 'status',
      header: 'Validation',
      render: (r) => (
        <div>
          <StatusBadge status={r.status === 'valid' ? 'healthy' : r.status === 'error' ? 'critical' : 'warning'} size="sm" label={r.status} />
          {r.validationNote && (
            <p className="text-[10px] text-white/65 mt-0.5 line-clamp-2">{r.validationNote}</p>
          )}
        </div>
      ),
    },
  ];

  const historyColumns: Column<ImportJobSummary>[] = [
    {
      key: 'fileName',
      header: 'File Name',
      render: (item) => (
        <div>
          <span className="font-mono text-xs font-semibold text-white block">{item.fileName}</span>
          <span className="text-[10px] text-white/40 font-mono">{item.id}</span>
        </div>
      ),
    },
    {
      key: 'source',
      header: 'Source / Connector',
      render: (item) => <span className="text-xs text-white/70">{item.source}</span>,
    },
    {
      key: 'rowsProcessed',
      header: 'Records',
      render: (item) => (
        <span className="font-mono text-xs text-white">
          {item.rowsProcessed.toLocaleString()} rows
          {item.errorRows > 0 && <span className="text-[#921CC0] ml-1">({item.errorRows} err)</span>}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Result',
      render: (item) => <StatusBadge status={item.status} size="sm" />,
    },
    {
      key: 'importedAt',
      header: 'Import Timestamp',
      render: (item) => <span className="font-mono text-xs text-white/50">{item.importedAt}</span>,
    },
  ];

  return (
    <div className="space-y-8 px-4 sm:px-6 lg:px-8 max-w-[1600px] mx-auto">
      <PageHeader
        breadcrumbs={['SupplyShield', 'Data Ingestion']}
        title="Data Imports & ERP Integration"
        subtitle="Upload purchase order CSV/JSON batches with real-time schema mapping, row-level validation, and atomic commit."
      />

      <div className="p-4 rounded-2xl liquid-glass border border-white/10 flex items-start gap-3">
        <Info className="w-5 h-5 text-[#0FD3F2] flex-shrink-0 mt-0.5" />
        <div className="text-xs text-white/70 leading-relaxed">
          <strong className="text-white">Live Server Validation Active:</strong> Uploaded `.csv` and `.json` files are parsed server-side with fuzzy header detection, staged in SQLite, and committed atomically to live POs &amp; risk scoring. (`.xlsx` binary parsing requires the optional `exceljs` worker adapter.)
        </div>
      </div>

      {banner && (
        <div
          className={`p-4 rounded-2xl liquid-glass flex items-center justify-between text-xs ${
            banner.type === 'success' ? 'border border-palette-cyan/40 text-white' : 'border border-[#921CC0]/50 text-white'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-palette-cyan flex-shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#921CC0] flex-shrink-0" />
            )}
            <span className="font-medium">{banner.text}</span>
          </div>
          <button onClick={() => setBanner(null)} className="text-white/70 hover:text-white px-2 py-0.5 rounded border border-white/15">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleFileDrop}
            className={`relative rounded-3xl p-10 text-center liquid-glass transition-all duration-300 border-2 border-dashed ${
              isDragging
                ? 'border-palette-cyan bg-palette-indigo/30 shadow-glow-cyan'
                : 'border-palette-cyan/25 hover:border-palette-cyan/50 bg-palette-void/40'
            }`}
          >
            <input
              type="file"
              accept=".csv,.json,.xlsx"
              onChange={handleFileSelect}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              id="file-upload"
              disabled={!canImport || isProcessing}
            />

            <div className="mx-auto w-16 h-16 rounded-2xl bg-palette-indigo/30 text-palette-cyan flex items-center justify-center border border-palette-cyan/30 mb-4">
              <UploadCloud className="w-8 h-8 text-palette-cyan" />
            </div>

            <h3 className="text-lg font-semibold text-white mb-1">
              Drag &amp; Drop your procurement files here
            </h3>
            <p className="text-xs text-white/60 max-w-md mx-auto mb-6">
              Upload `.csv` or `.json` PO extracts. Headers like `PO_NUM`, `Part_Number`, `Vendor`, `Qty`, and `ETA` are auto-mapped.
            </p>

            <div className="flex items-center justify-center gap-3">
              <NeumorphicButton variant="primary" size="md" isLoading={isProcessing} disabled={!canImport}>
                Browse Files
              </NeumorphicButton>
              <NeumorphicButton
                variant="raised"
                size="md"
                isLoading={isProcessing}
                disabled={!canImport}
                onClick={(e) => {
                  e.stopPropagation();
                  handleLoadSampleCSV();
                }}
              >
                Load Sample SAP Extract
              </NeumorphicButton>
            </div>
          </div>
        </div>

        <GlassCard className="p-6 flex flex-col justify-between">
          <div>
            <h4 className="text-sm font-semibold text-palette-cyan mb-1 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-palette-cyan" />
              Supported Schemas &amp; Formats
            </h4>
            <p className="text-xs text-white/60 mb-4">SupplyShield auto-detects column headers for:</p>

            <div className="space-y-2.5 text-xs">
              <div className="p-2.5 rounded-xl bg-palette-void/60 border border-white/10 flex items-center justify-between">
                <span className="font-mono text-palette-cyan font-bold">.CSV</span>
                <span className="text-white/60">RFC 4180 (Live)</span>
              </div>
              <div className="p-2.5 rounded-xl bg-palette-void/60 border border-white/10 flex items-center justify-between">
                <span className="font-mono text-palette-magenta font-bold">.JSON</span>
                <span className="text-white/60">Array / rows payload (Live)</span>
              </div>
              <div className="p-2.5 rounded-xl bg-palette-void/60 border border-white/10 flex items-center justify-between">
                <span className="font-mono text-white/50 font-bold">.XLSX</span>
                <span className="text-white/40">Worker adapter pending</span>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-white/[0.06]">
            <p className="text-[11px] text-white/50">
              Required columns: <code className="text-palette-cyan font-mono">po_number, sku, supplier, quantity, expected_date</code>
            </p>
          </div>
        </GlassCard>
      </div>

      {activeJob && (
        <GlassPanel className="p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-mono font-semibold text-white">{activeJob.fileName}</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] text-white/80 border border-white/10 font-mono">
                  {activeJob.rowsProcessed} rows • {activeJob.validRows} valid • {activeJob.warningRows} warn • {activeJob.errorRows} err
                </span>
              </div>
              <h3 className="text-base font-semibold text-white mt-1">Schema Mapping &amp; Staging Validation</h3>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {(activeJob.errorRows > 0 || activeJob.warningRows > 0) && (
                <NeumorphicButton
                  variant="secondary"
                  size="sm"
                  leftIcon={<Download className="w-3.5 h-3.5" />}
                  onClick={() => void handleDownloadErrors(activeJob.id)}
                >
                  Export Issues CSV
                </NeumorphicButton>
              )}
              <NeumorphicButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  setActiveJob(null);
                  setStagedRows([]);
                }}
              >
                Cancel
              </NeumorphicButton>
              <NeumorphicButton
                variant="primary"
                size="sm"
                isLoading={isCommitting}
                onClick={() => void handleCommitImport()}
              >
                Commit to Active Workspace
              </NeumorphicButton>
            </div>
          </div>

          <GlassTable
            columns={previewColumns}
            data={stagedRows}
            keyExtractor={(r) => String(r.rowNumber)}
          />
        </GlassPanel>
      )}

      <div className="space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-white flex items-center gap-2">
            <Database className="w-5 h-5 text-white/80" />
            Ingestion Audit Log
          </h3>
          <p className="text-xs text-white/60">Live historical records from the backend database</p>
        </div>

        <GlassTable
          columns={historyColumns}
          data={importHistory}
          keyExtractor={(item) => item.id}
        />
      </div>
    </div>
  );
};
