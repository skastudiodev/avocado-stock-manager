// ============================================================================
// HTTP API client — mirrors the old window.api IPC interface so components
// barely need to change. Uses fetch with JWT auth, reads server URL from config.
// ============================================================================

import { getServerUrl, getToken, setToken, clearToken } from './authStore';

type RequestInitEx = RequestInit & { params?: Record<string, string | number | boolean | null | undefined> };

class HttpClient {
  private baseUrl = '';

  async init() {
    const url = await getServerUrl();
    if (!url) throw new Error('Server URL not configured');
    this.baseUrl = url;
  }

  private async request<T>(path: string, init: RequestInitEx = {}): Promise<T> {
    if (!this.baseUrl) await this.init();

    const { params, headers, ...rest } = init;
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== null && v !== undefined && v !== '') url.searchParams.set(k, String(v));
      });
    }

    const token = await getToken();
    const res = await fetch(url.toString(), {
      ...rest,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    });
    
    // If 401, clear token and throw
    if (res.status === 401) {
      clearToken();
      throw new Error('Session expired. Please log in again.');
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    return res.json();
  }

  // ---- Auth ----
  login(username: string, password: string) {
    return this.request<{ ok: true; data: { token: string; user: any } }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  }

  me() {
    return this.request<{ ok: true; data: any }>('/api/auth/me');
  }

  changePassword(oldPassword: string, newPassword: string) {
    return this.request<{ ok: true; data: { message: string } }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword, newPassword }),
    });
  }

  // ---- Masters ----
  brands = {
    list: () => this.request<{ ok: true; data: any[] }>('/api/masters/brands'),
    upsert: (input: any) => this.request<{ ok: true; data: any }>('/api/masters/brands', { method: 'POST', body: JSON.stringify(input) }),
    remove: (id: number) => this.request<{ ok: true }>(`/api/masters/brands/${id}`, { method: 'DELETE' }),
  };

  branches = {
    list: () => this.request<{ ok: true; data: any[] }>('/api/masters/branches'),
    upsert: (input: any) => this.request<{ ok: true; data: any }>('/api/masters/branches', { method: 'POST', body: JSON.stringify(input) }),
    remove: (id: number) => this.request<{ ok: true }>(`/api/masters/branches/${id}`, { method: 'DELETE' }),
  };

  storage = {
    list: (branchId: number | null) => this.request<{ ok: true; data: any[] }>('/api/masters/storage', { params: { branchId } }),
    upsert: (input: any) => this.request<{ ok: true; data: any }>('/api/masters/storage', { method: 'POST', body: JSON.stringify(input) }),
    remove: (id: number) => this.request<{ ok: true }>(`/api/masters/storage/${id}`, { method: 'DELETE' }),
  };

  parties = {
    list: () => this.request<{ ok: true; data: any[] }>('/api/masters/parties'),
    upsert: (input: any) => this.request<{ ok: true; data: any }>('/api/masters/parties', { method: 'POST', body: JSON.stringify(input) }),
    remove: (id: number) => this.request<{ ok: true }>(`/api/masters/parties/${id}`, { method: 'DELETE' }),
    branchHint: (partyId: number) => this.request<{ ok: true; data: any }>(`/api/masters/parties/${partyId}/branch-hint`),
    branches: (partyId: number) => this.request<{ ok: true; data: number[] }>(`/api/masters/parties/${partyId}/branches`),
    gtTwoNo: () => this.request<{ ok: true; data: any[] }>('/api/masters/parties/gt-two-no'),
  };

  counts = {
    list: () => this.request<{ ok: true; data: any[] }>('/api/masters/counts'),
    add: (code: string) => this.request<{ ok: true; data: any }>('/api/masters/counts', { method: 'POST', body: JSON.stringify({ code }) }),
    remove: (code: string) => this.request<{ ok: true }>(`/api/masters/counts/${code}`, { method: 'DELETE' }),
  };

  containers = {
    list: () => this.request<{ ok: true; data: any[] }>('/api/masters/containers'),
    codeStatus: (code: string) => this.request<{ ok: true; data: any }>('/api/masters/containers/code-status', { params: { code } }),
  };

  // ---- Import ----
  import = (input: any) => this.request<{ ok: true; data: any }>('/api/import', { method: 'POST', body: JSON.stringify(input) });

  // ---- Transfer ----
  transfer = {
    record: (input: any) => this.request<{ ok: true; data: any }>('/api/transfer', { method: 'POST', body: JSON.stringify(input) }),
    bulk: (input: any) => this.request<{ ok: true; data: any }>('/api/transfer/bulk', { method: 'POST', body: JSON.stringify(input) }),
    history: () => this.request<{ ok: true; data: any[] }>('/api/transfer/history'),
  };

  // ---- PO ----
  po = {
    dispatch: (input: any) => this.request<{ ok: true; data: any }>('/api/po/dispatch', { method: 'POST', body: JSON.stringify(input) }),
    receipt: (input: any) => this.request<{ ok: true; data: any }>('/api/po/receipt', { method: 'POST', body: JSON.stringify(input) }),
    list: (filters: any = {}) => this.request<{ ok: true; data: any[] }>('/api/po/list', { params: filters }),
    lines: (poId: number) => this.request<{ ok: true; data: any[] }>(`/api/po/${poId}/lines`),
    delete: (poId: number) => this.request<{ ok: true; data: any }>(`/api/po/${poId}`, { method: 'DELETE' }),
  };

  // ---- Sales (multi-line) ----
  sales = {
    create: (input: any) => this.request<{ ok: true; data: any }>('/api/sales', { method: 'POST', body: JSON.stringify(input) }),
    legacy: (input: any) => this.request<{ ok: true; data: any }>('/api/sales/legacy', { method: 'POST', body: JSON.stringify(input) }),
    list: (filters: any = {}) => this.request<{ ok: true; data: any[] }>('/api/sales', { params: filters }),
    update: (id: string, input: any) => this.request<{ ok: true; data: any }>(`/api/sales/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
    delete: (id: string) => this.request<{ ok: true; data: any }>(`/api/sales/${id}`, { method: 'DELETE' }),
  };

  // ---- Wastage (multi-line) ----
  wastage = {
    create: (input: any) => this.request<{ ok: true; data: any }>('/api/wastage', { method: 'POST', body: JSON.stringify(input) }),
    legacy: (input: any) => this.request<{ ok: true; data: any }>('/api/wastage/legacy', { method: 'POST', body: JSON.stringify(input) }),
    list: (filters: any = {}) => this.request<{ ok: true; data: any[] }>('/api/wastage', { params: filters }),
    update: (id: string, input: any) => this.request<{ ok: true; data: any }>(`/api/wastage/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
    delete: (id: string) => this.request<{ ok: true; data: any }>(`/api/wastage/${id}`, { method: 'DELETE' }),
  };

  // ---- Stock ----
  stock = {
    inventory: (filters: any = {}) => this.request<{ ok: true; data: any[] }>('/api/stock/inventory', { params: filters }),
    availableContainers: (branchId: number, storageId: number | null) =>
      this.request<{ ok: true; data: any[] }>('/api/stock/available-containers', { params: { branchId, storageId } }),
    containerLines: (containerId: number, branchId: number, storageId: number | null) =>
      this.request<{ ok: true; data: any[] }>('/api/stock/container-lines', { params: { containerId, branchId, storageId } }),
  };

  // ---- Dashboard ----
  dashboard = {
    get: (filters: any = {}) => this.request<{ ok: true; data: any }>('/api/dashboard', { params: filters }),
  };

  // ---- Movements ----
  movements = {
    list: (filters: any = {}) => this.request<{ ok: true; data: any[] }>('/api/movements', { params: filters }),
  };

  // ---- Backups ----
  backups = {
    create: (tag: string) => this.request<{ ok: true; data: any }>('/api/backups', { method: 'POST', body: JSON.stringify({ tag }) }),
    list: () => this.request<{ ok: true; data: any[] }>('/api/backups'),
  };

  // ---- Reconcile ----
  reconcile = {
    run: () => this.request<{ ok: true; data: any }>('/api/reconcile'),
  };

  // ---- Users (Admin) ----
  users = {
    list: () => this.request<{ ok: true; data: any[] }>('/api/users'),
    create: (input: any) => this.request<{ ok: true; data: any }>('/api/users', { method: 'POST', body: JSON.stringify(input) }),
    update: (id: number, input: any) => this.request<{ ok: true; data: any }>(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
    delete: (id: number) => this.request<{ ok: true; data: any }>(`/api/users/${id}`, { method: 'DELETE' }),
  };
}

export const httpClient = new HttpClient();

// Backward-compatible window.api shape for gradual migration
export const legacyApi = {
  brands: {
    list: () => httpClient.brands.list().then(r => ({ ok: true, data: r.data })),
    upsert: (input: any) => httpClient.brands.upsert(input).then(r => ({ ok: true, data: r.data })),
    remove: (id: number) => httpClient.brands.remove(id).then(r => ({ ok: true })),
  },
  branches: {
    list: () => httpClient.branches.list().then(r => ({ ok: true, data: r.data })),
    upsert: (input: any) => httpClient.branches.upsert(input).then(r => ({ ok: true, data: r.data })),
    remove: (id: number) => httpClient.branches.remove(id).then(r => ({ ok: true })),
  },
  storage: {
    list: (branchId: number | null) => httpClient.storage.list(branchId).then(r => ({ ok: true, data: r.data })),
    upsert: (input: any) => httpClient.storage.upsert(input).then(r => ({ ok: true, data: r.data })),
    remove: (id: number) => httpClient.storage.remove(id).then(r => ({ ok: true })),
  },
  parties: {
    list: () => httpClient.parties.list().then(r => ({ ok: true, data: r.data })),
    upsert: (input: any) => httpClient.parties.upsert(input).then(r => ({ ok: true, data: r.data })),
    remove: (id: number) => httpClient.parties.remove(id).then(r => ({ ok: true })),
    branchHint: (partyId: number) => httpClient.parties.branchHint(partyId).then(r => ({ ok: true, data: r.data })),
    branches: (partyId: number) => httpClient.parties.branches(partyId).then(r => ({ ok: true, data: r.data })),
  },
  counts: {
    list: () => httpClient.counts.list().then(r => ({ ok: true, data: r.data })),
    add: (code: string) => httpClient.counts.add(code).then(r => ({ ok: true, data: r.data })),
    remove: (code: string) => httpClient.counts.remove(code).then(r => ({ ok: true })),
  },
  containers: {
    list: () => httpClient.containers.list().then(r => ({ ok: true, data: r.data })),
    codeStatus: (code: string) => httpClient.containers.codeStatus(code).then(r => ({ ok: true, data: r.data })),
  },
  stock: {
    import: (input: any) => httpClient.import(input).then(r => ({ ok: true, data: r.data })),
    transfer: (input: any) => httpClient.transfer.record(input).then(r => ({ ok: true, data: r.data })),
    bulkTransfer: (input: any) => httpClient.transfer.bulk(input).then(r => ({ ok: true, data: r.data })),
    transferHistory: () => httpClient.transfer.history().then(r => ({ ok: true, data: r.data })),
    sale: (input: any) => httpClient.sales.legacy(input).then(r => ({ ok: true, data: r.data })),
    wastage: (input: any) => httpClient.wastage.legacy(input).then(r => ({ ok: true, data: r.data })),
    inventory: (filters: any = {}) => httpClient.stock.inventory(filters).then(r => ({ ok: true, data: r.data })),
    availableContainers: (branchId: number, storageId: number | null) =>
      httpClient.stock.availableContainers(branchId, storageId).then(r => ({ ok: true, data: r.data })),
    containerLines: (containerId: number, branchId: number, storageId: number | null) =>
      httpClient.stock.containerLines(containerId, branchId, storageId).then(r => ({ ok: true, data: r.data })),
  },
  po: {
    dispatch: (input: any) => httpClient.po.dispatch(input).then(r => ({ ok: true, data: r.data })),
    receipt: (input: any) => httpClient.po.receipt(input).then(r => ({ ok: true, data: r.data })),
    list: (filters: any = {}) => httpClient.po.list(filters).then(r => ({ ok: true, data: r.data })),
    lines: (poId: number) => httpClient.po.lines(poId).then(r => ({ ok: true, data: r.data })),
    delete: (poId: number) => httpClient.po.delete(poId).then(r => ({ ok: true, data: r.data })),
  },
  movements: {
    list: (filters: any = {}) => httpClient.movements.list(filters).then(r => ({ ok: true, data: r.data })),
  },
  dashboard: {
    get: (filters: any = {}) => httpClient.dashboard.get(filters).then(r => ({ ok: true, data: r.data })),
  },
  backups: {
    create: (tag: string) => httpClient.backups.create(tag).then(r => ({ ok: true, data: r.data })),
    list: () => httpClient.backups.list().then(r => ({ ok: true, data: r.data })),
  },
  app: {
    info: () => ({ ok: true, data: { db_path: 'server' } }),
  },
  reconcile: {
    run: () => httpClient.reconcile.run().then(r => ({ ok: true, data: r.data })),
  },
};