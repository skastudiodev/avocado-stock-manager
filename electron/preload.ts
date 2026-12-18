// ============================================================================
// Preload: exposes a typed, minimal `window.api` bridge to the renderer.
// ============================================================================

import { contextBridge, ipcRenderer } from 'electron'
import type {
  BulkTransferInput, ImportInput, MasterInput, PoDispatchInput, PoLineRow, PoReceiptInput,
  SaleInput, StockFilters, TransferHistoryRow, TransferInput, WastageInput,
} from '../src/types/inventory'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

const api = {
  brands: {
    list: () => invoke('brands:list'),
    upsert: (input: MasterInput) => invoke('brands:upsert', input),
    remove: (id: number) => invoke('brands:delete', id),
  },
  branches: {
    list: () => invoke('branches:list'),
    upsert: (input: MasterInput) => invoke('branches:upsert', input),
    remove: (id: number) => invoke('branches:delete', id),
  },
  storage: {
    list: (branchId: number | null) => invoke('storage:list', branchId),
    upsert: (input: MasterInput & { branch_id: number }) => invoke('storage:upsert', input),
    remove: (id: number) => invoke('storage:delete', id),
  },
  parties: {
    list: () => invoke('parties:list'),
    upsert: (input: MasterInput & { default_branch_id?: number | null }) => invoke('parties:upsert', input),
    remove: (id: number) => invoke('parties:delete', id),
    branchHint: (partyId: number) => invoke('parties:branchHint', partyId),
    branches: (partyId: number) => invoke('parties:branches', partyId),
  },
  counts: {
    list: () => invoke('counts:list'),
    add: (code: string) => invoke('counts:add', code),
    remove: (code: string) => invoke('counts:remove', code),
  },
  containers: {
    list: () => invoke('containers:list'),
    codeStatus: (code: string) => invoke('containers:codeStatus', code),
  },
  stock: {
    import: (input: ImportInput) => invoke('import:record', input),
    transfer: (input: TransferInput) => invoke('transfer:record', input),
    bulkTransfer: (input: BulkTransferInput) => invoke('transfer:bulk', input),
    transferHistory: () => invoke('transfer:history', undefined),
    sale: (input: SaleInput) => invoke('sale:record', input),
    wastage: (input: WastageInput) => invoke('wastage:record', input),
    inventory: (filters: StockFilters) => invoke('inventory:list', filters),
    availableContainers: (branchId: number, storageId: number | null) =>
      invoke('inventory:availableContainers', branchId, storageId),
    containerLines: (containerId: number, branchId: number, storageId: number | null) =>
      invoke('inventory:containerLines', containerId, branchId, storageId),
  },
  po: {
    dispatch: (input: PoDispatchInput) => invoke('po:dispatch', input),
    receipt: (input: PoReceiptInput) => invoke('po:receipt', input),
    list: (filters: StockFilters) => invoke('po:list', filters),
    lines: (poId: number) => invoke('po:lines', poId),
    delete: (poId: number) => invoke('po:delete', poId),
  },
  movements: {
    list: (filters: StockFilters) => invoke('movements:list', filters),
  },
  dashboard: {
    get: (filters: StockFilters) => invoke('dashboard:get', filters),
  },
  backups: {
    create: (tag: string) => invoke('backup:create', tag),
    list: () => invoke('backup:list'),
  },
  app: {
    info: () => invoke('app:info'),
  },
  reconcile: {
    run: () => invoke('reconcile:run'),
  },
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
