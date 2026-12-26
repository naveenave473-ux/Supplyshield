export type ErpProvider =
  | 'sap_s4hana'
  | 'oracle_netsuite'
  | 'dynamics_365'
  | 'siemens_teamcenter';

export interface ConnectorContext {
  organizationId: string;
  connectionId: string;
  baseUrl: string | null;
  secrets: Record<string, string> | null;
}

export interface ExternalPurchaseOrderRow {
  po_number: string;
  sku: string;
  supplier: string;
  quantity: number;
  expected_date: string;
  carrier?: string;
  tracking_number?: string;
}

export interface SyncBatch<T> {
  records: T[];
  nextCursor?: string;
}

export interface ErpConnectorAdapter {
  readonly provider: ErpProvider;
  testConnection(ctx: ConnectorContext): Promise<{ ok: boolean; message: string }>;
  fetchPurchaseOrders(
    ctx: ConnectorContext,
    sinceCursor?: string
  ): Promise<SyncBatch<ExternalPurchaseOrderRow>>;
}

function createStagingAdapter(provider: ErpProvider, label: string): ErpConnectorAdapter {
  return {
    provider,
    async testConnection(ctx) {
      if (!ctx.baseUrl) {
        return { ok: false, message: `${label} base URL is not configured.` };
      }
      return {
        ok: true,
        message: `${label} staging adapter reachable (configure live credentials for OData/REST sync).`,
      };
    },
    async fetchPurchaseOrders(_ctx, sinceCursor) {
      // Production implementations query SAP OData v4 / NetSuite SuiteTalk REST / D365 / Teamcenter.
      // Returning an empty delta keeps manual staging syncs safe until real ERP credentials are provided.
      return {
        records: [],
        nextCursor: sinceCursor ?? new Date().toISOString(),
      };
    },
  };
}

export const erpAdapterRegistry: Record<ErpProvider, ErpConnectorAdapter> = {
  sap_s4hana: createStagingAdapter('sap_s4hana', 'SAP S/4HANA'),
  oracle_netsuite: createStagingAdapter('oracle_netsuite', 'Oracle NetSuite'),
  dynamics_365: createStagingAdapter('dynamics_365', 'Microsoft Dynamics 365'),
  siemens_teamcenter: createStagingAdapter('siemens_teamcenter', 'Siemens Teamcenter PLM'),
};
