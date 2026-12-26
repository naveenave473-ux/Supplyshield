import type {
  AuthUser,
  CommunicationTemplate,
  ImportHistoryItem,
  MaterialRisk,
  MessageLog,
  NotificationItem,
  PurchaseOrder,
  Recommendation,
  ShipmentEvent,
  Supplier,
} from '../types';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let inMemoryAccessToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

async function tryRefreshToken(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          credentials: 'include',
        });
        if (!res.ok) {
          inMemoryAccessToken = null;
          return false;
        }
        const data = (await res.json()) as { accessToken?: string };
        if (data.accessToken) {
          inMemoryAccessToken = data.accessToken;
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  retryOn401 = true
): Promise<T> {
  const headers = new Headers(options.headers);
  if (inMemoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (!isFormData && options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && retryOn401 && !path.includes('/auth/login') && !path.includes('/auth/refresh')) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return apiFetch<T>(path, options, false);
    }
  }

  if (!res.ok) {
    let code = 'HTTP_ERROR';
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: { code?: string; message?: string } };
      if (errBody.error?.code) code = errBody.error.code;
      if (errBody.error?.message) message = errBody.error.message;
    } catch {
      // Keep default message
    }
    throw new ApiError(res.status, code, message);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export interface OverviewSummaryResponse {
  kpis: {
    totalPurchaseOrders: number;
    openPurchaseOrders: number;
    totalSpendUsd: number;
    atRiskMaterials: number;
    criticalMaterials: number;
    warningMaterials: number;
    delayedDeliveries: number;
    criticalDeliveries: number;
    delayedOrCriticalCount: number;
    avgSlippageDays: number;
    estimatedExposureUsd: number;
    connectedSuppliers: number;
    monitoredSkus: number;
    activeRecommendations: number;
    totalProtectedValueUsd: number;
  };
  badges: {
    purchaseOrdersDelayed: number;
    purchaseOrdersCritical: number;
    inventoryStatus: string;
    monitoredSuppliers: number;
    activePlans: number;
  };
  topRecommendation: {
    id: string;
    code: string;
    title: string;
    confidence: number;
    potentialSavings: number;
    leadTimeImprovementDays: number;
    capacityAvailable: string;
    recommendedSupplier: string;
    materialName: string;
  } | null;
  upcomingDeliveries: Array<{
    id: string;
    poNumber: string;
    supplierName: string;
    status: string;
    revisedDeliveryDate: string;
    totalValue: number;
  }>;
  highestRiskSuppliers: Array<{
    id: string;
    name: string;
    riskLevel: string;
    riskScore: number;
    onTimeDeliveryRate: number;
    leadTimeDays: number;
  }>;
  thresholds: {
    criticalDaysThreshold: number;
    warningDaysThreshold: number;
    poDelayAlertHours: number;
  };
  integrityPct: number;
}

export interface OverviewChartsResponse {
  deliveryPerformance: Array<{ month: string; onTime: number; delayed: number; target: number }>;
  supplierRiskDistribution: Array<{ name: string; value: number; count: number; color: string }>;
  inventoryCoverageDemand: Array<{
    day: string;
    dayIndex: number;
    currentStock: number;
    projectedDemand: number;
    safetyThreshold: number;
    scheduledReceipt: number;
  }>;
  shortageExposureTrend: Array<{
    week: string;
    exposureValue: number;
    mitigatedValue: number;
    atRiskItems: number;
  }>;
  riskSparkline: Array<{ day: string; val: number }>;
}

export interface SupplyNodeDTO {
  id: string;
  entityId: string;
  name: string;
  role: 'factory' | 'supplier' | 'material';
  status: 'healthy' | 'delayed' | 'critical' | 'mitigation';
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

export interface SupplyRouteDTO {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  status: 'healthy' | 'delayed' | 'critical' | 'mitigation';
  poNumber: string;
  itemName: string;
  quantity: string;
  estimatedDelayDays: number;
  rootCause: string;
}

export interface NetworkTopologyResponse {
  facility: { id: string; name: string };
  nodes: SupplyNodeDTO[];
  routes: SupplyRouteDTO[];
  counts: {
    totalNodes: number;
    totalRoutes: number;
    atRiskRoutes: number;
    healthyRoutes: number;
  };
}

export interface WorkspaceSettingsDTO {
  companyName: string;
  primaryFacilityName: string;
  primaryErpProvider: string;
  criticalDaysThreshold: number;
  warningDaysThreshold: number;
  poDelayAlertHours: number;
  slaOnTimeTargetPct: number;
  notifyCriticalShortage: boolean;
  notifyPoDelay: boolean;
  notifyDailyDigest: boolean;
  uiThemeDefault: 'dark' | 'light';
  uiAmbientGlow: boolean;
  uiMicroAnimations: boolean;
  updatedAt?: string;
}

export interface ErpConnectionDTO {
  id: string;
  provider: string;
  displayName: string;
  baseUrl: string | null;
  syncIntervalMin: number;
  isEnabled: boolean;
  hasSecrets: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
}

export interface AuditLogDTO {
  id: number;
  action: string;
  entityType: string;
  entityId: string | null;
  actorEmail: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface ImportRowDTO {
  rowNumber: number;
  poNumber: string;
  sku: string;
  supplier: string;
  quantity: number;
  expectedDate: string;
  status: 'valid' | 'warning' | 'error';
  validationNote?: string;
}

export interface SupplierWithRisk extends Supplier {
  riskScore?: number;
  isAlternateOnly?: boolean;
}

export interface PurchaseOrderDetail extends PurchaseOrder {
  shipmentEvents: ShipmentEvent[];
}

export interface MaterialProjectionResponse {
  materialId: string;
  sku: string;
  points: OverviewChartsResponse['inventoryCoverageDemand'];
  stockoutDay: number | null;
  safetyBreachDay: number | null;
}

export interface SearchResponse {
  query: string;
  purchaseOrders: Array<{
    id: string;
    poNumber: string;
    itemName: string;
    supplierName: string;
    totalValue: number;
    status: string;
  }>;
  materials: Array<{
    id: string;
    sku: string;
    name: string;
    currentStock: number;
    unit: string;
    daysOfCoverage: number;
  }>;
  suppliers: Array<{
    id: string;
    name: string;
    location: string;
    country: string;
    onTimeDeliveryRate: number;
    leadTimeDays: number;
    riskLevel: string;
  }>;
}

export interface RecommendationMeta {
  activeCount: number;
  totalProtectedValue: number;
  avgLeadTimeSavedDays: number;
}

export interface ImportJobSummary extends ImportHistoryItem {
  jobStatus?: string;
  warningRows?: number;
}

export type LoginResponse = {
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
};

export const api = {
  login: (email: string, password: string) =>
    apiFetch<LoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  me: () => apiFetch<AuthUser>('/api/v1/auth/me'),

  getOverviewSummary: () => apiFetch<OverviewSummaryResponse>('/api/v1/overview/summary'),
  getOverviewCharts: () => apiFetch<OverviewChartsResponse>('/api/v1/overview/charts'),
  refreshOverview: () => apiFetch<{ ok: boolean }>('/api/v1/overview/refresh', { method: 'POST' }),

  getNetworkTopology: (filter: 'all' | 'at-risk' | 'healthy' = 'all') =>
    apiFetch<NetworkTopologyResponse>(`/api/v1/network/topology?filter=${filter}`),

  getPurchaseOrders: (params: {
    status?: string;
    search?: string;
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
  }) => {
    const sp = new URLSearchParams();
    if (params.status) sp.set('status', params.status);
    if (params.search) sp.set('search', params.search);
    if (params.page) sp.set('page', String(params.page));
    if (params.pageSize) sp.set('pageSize', String(params.pageSize));
    if (params.sortBy) sp.set('sortBy', params.sortBy);
    if (params.sortDir) sp.set('sortDir', params.sortDir);
    return apiFetch<{
      data: PurchaseOrder[];
      meta: { page: number; pageSize: number; total: number; totalPages: number; statusCounts: Record<string, number> };
    }>(`/api/v1/purchase-orders?${sp.toString()}`);
  },
  getPurchaseOrderDetail: (id: string) =>
    apiFetch<PurchaseOrderDetail>(`/api/v1/purchase-orders/${encodeURIComponent(id)}`),
  updatePurchaseOrder: (id: string, body: Record<string, unknown>) =>
    apiFetch<PurchaseOrder>(`/api/v1/purchase-orders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  getMaterials: (params: { severity?: string; search?: string } = {}) => {
    const sp = new URLSearchParams();
    if (params.severity) sp.set('severity', params.severity);
    if (params.search) sp.set('search', params.search);
    return apiFetch<{
      data: MaterialRisk[];
      meta: {
        total: number;
        bucketCounts: { critical: number; warning: number; healthy: number };
        thresholds: { criticalDaysThreshold: number; warningDaysThreshold: number };
      };
    }>(`/api/v1/materials?${sp.toString()}`);
  },
  getMaterialProjection: (id: string, days = 30) =>
    apiFetch<MaterialProjectionResponse>(`/api/v1/materials/${encodeURIComponent(id)}/projection?days=${days}`),
  adjustMaterialStock: (id: string, body: { currentStock: number; dailyBurnRate?: number; note?: string }) =>
    apiFetch<{ adjustmentId: string; material: Partial<MaterialRisk> }>(
      `/api/v1/materials/${encodeURIComponent(id)}/stock-adjustments`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  getSuppliers: (params: { riskLevel?: string; search?: string; includeAlternates?: boolean } = {}) => {
    const sp = new URLSearchParams();
    if (params.riskLevel) sp.set('riskLevel', params.riskLevel);
    if (params.search) sp.set('search', params.search);
    if (params.includeAlternates) sp.set('includeAlternates', 'true');
    return apiFetch<{ data: SupplierWithRisk[]; meta: { total: number } }>(`/api/v1/suppliers?${sp.toString()}`);
  },

  getRecommendations: () =>
    apiFetch<{ data: Recommendation[]; meta: RecommendationMeta }>('/api/v1/recommendations'),
  scanRecommendations: () =>
    apiFetch<{ ok: boolean; scannedMaterials: number; createdRecommendations: string[] }>(
      '/api/v1/recommendations/scan',
      { method: 'POST' }
    ),
  applyRecommendation: (id: string) =>
    apiFetch<{
      ok: boolean;
      status: string;
      stagedPurchaseOrder: { id: string; poNumber: string; quantity: number; totalValue: number; status: string };
    }>(`/api/v1/recommendations/${encodeURIComponent(id)}/apply`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `apply-${id}-${Date.now()}` },
    }),
  dismissRecommendation: (id: string, reason?: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/recommendations/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  getImports: () => apiFetch<{ data: ImportJobSummary[] }>('/api/v1/imports'),
  uploadImportFile: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return apiFetch<{
      id: string;
      fileName: string;
      status: string;
      rowsProcessed: number;
      validRows: number;
      warningRows: number;
      errorRows: number;
      columnMapping: Record<string, string>;
    }>('/api/v1/imports', { method: 'POST', body: form });
  },
  getImportRows: (id: string) =>
    apiFetch<{ data: ImportRowDTO[]; meta: { total: number } }>(`/api/v1/imports/${encodeURIComponent(id)}/rows`),
  commitImport: (id: string) =>
    apiFetch<{ ok: boolean; status: string; committedRows: number; skippedRows: number }>(
      `/api/v1/imports/${encodeURIComponent(id)}/commit`,
      { method: 'POST', headers: { 'Idempotency-Key': `commit-${id}` } }
    ),
  downloadImportErrorsCsv: async (id: string): Promise<string> => {
    const headers = new Headers();
    if (inMemoryAccessToken) headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
    const res = await fetch(`/api/v1/imports/${encodeURIComponent(id)}/errors/export`, {
      headers,
      credentials: 'include',
    });
    if (!res.ok) throw new ApiError(res.status, 'EXPORT_FAILED', 'Failed to export error report.');
    return res.text();
  },

  getTemplates: () => apiFetch<{ data: CommunicationTemplate[] }>('/api/v1/communications/templates'),
  renderTemplate: (body: { templateId: string; supplierId?: string; purchaseOrderId?: string }) =>
    apiFetch<{
      templateId: string;
      supplierId: string;
      recipientEmail: string;
      purchaseOrderId: string | null;
      subject: string;
      body: string;
    }>('/api/v1/communications/render', { method: 'POST', body: JSON.stringify(body) }),
  getMessages: () => apiFetch<{ data: MessageLog[] }>('/api/v1/communications/messages'),
  sendMessage: (body: {
    supplierId?: string;
    purchaseOrderId?: string;
    templateId?: string;
    recipientEmail?: string;
    subject: string;
    body: string;
    sendNow: boolean;
  }) =>
    apiFetch<{ id: string; recipientEmail: string; status: string; dispatchMode: string }>(
      '/api/v1/communications/messages',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
        body: JSON.stringify(body),
      }
    ),

  getNotifications: () =>
    apiFetch<{ data: NotificationItem[]; meta: { unreadCount: number; total: number } }>('/api/v1/notifications'),
  markNotificationRead: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' }),
  markAllNotificationsRead: () =>
    apiFetch<{ ok: boolean }>('/api/v1/notifications/read-all', { method: 'POST' }),

  search: (q: string) => apiFetch<SearchResponse>(`/api/v1/search?q=${encodeURIComponent(q)}&limit=5`),

  getSettings: () => apiFetch<WorkspaceSettingsDTO>('/api/v1/settings'),
  updateSettings: (body: Partial<WorkspaceSettingsDTO>) =>
    apiFetch<WorkspaceSettingsDTO>('/api/v1/settings', { method: 'PATCH', body: JSON.stringify(body) }),

  getErpConnections: () => apiFetch<{ data: ErpConnectionDTO[] }>('/api/v1/erp-connections'),
  syncErpConnection: (id: string) =>
    apiFetch<{ ok: boolean; status: string; message: string; syncedAt: string }>(
      `/api/v1/erp-connections/${encodeURIComponent(id)}/sync`,
      { method: 'POST' }
    ),
  getAuditLogs: (limit = 12) =>
    apiFetch<{ data: AuditLogDTO[] }>(`/api/v1/audit-logs?limit=${limit}`),

  issueEventTicket: () => apiFetch<{ ticket: string; expiresInSeconds: number }>('/api/v1/events/ticket', { method: 'POST' }),
};
