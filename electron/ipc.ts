// ============================================================================
// IPC surface: registers all handlers invoked by the renderer through the
// preload bridge. Every handler returns { ok, data?, error? } so the UI can
// show friendly messages instead of raw rejects.
// ============================================================================

import { ipcMain } from 'electron'
import { LedgerError, recordImport, recordTransfer, recordBulkTransfer, transferHistory, dispatchAgainstPo, recordPoReceipt, recordSale, recordWastage, listInventory, listMovements, availableContainers, containerStockLines, dashboard, listPurchaseOrders, listPoLines, deleteDispatchedPo, runReconcile } from './db/ledger'
import {
  listBrands, upsertBrand, deleteBrand,
  listBranches, upsertBranch, deleteBranch,
  listStorageLocations, upsertStorageLocation, deleteStorageLocation,
  listParties, upsertParty, deleteParty, partyBranchHint, partyBranches,
  listCountSizes, addCountSize, removeCountSize,
  listContainers, containerCodeStatus,
} from './db/masters'
import { createBackup, listBackups } from './db/backup'
import { getDbFilePath } from './db/database'
import type {
  BulkTransferInput, ImportInput, IpcResult, MasterInput, PoDispatchInput, PoLineRow,
  PoReceiptInput,
  SaleInput, StockFilters, TransferInput, WastageInput,
} from '../src/types/inventory'

function handle<T>(channel: string, fn: (...args: never[]) => T): void {
  ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<IpcResult<T>> => {
    try {
      return { ok: true, data: fn(...(args as never[])) }
    } catch (err) {
      if (err instanceof LedgerError) return { ok: false, error: err.message }
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[ipc:${channel}]`, err)
      return { ok: false, error: msg }
    }
  })
}

export function registerIpcHandlers(): void {
  // ---- Masters
  handle('brands:list', listBrands)
  handle('brands:upsert', (input: MasterInput) => upsertBrand(input))
  handle('brands:delete', (id: number) => deleteBrand(id))

  handle('branches:list', listBranches)
  handle('branches:upsert', (input: MasterInput) => upsertBranch(input))
  handle('branches:delete', (id: number) => deleteBranch(id))

  handle('storage:list', (branchId: number | null) => listStorageLocations(branchId))
  handle('storage:upsert', (input: MasterInput & { branch_id: number }) => upsertStorageLocation(input))
  handle('storage:delete', (id: number) => deleteStorageLocation(id))

  handle('parties:list', listParties)
  handle('parties:upsert', (input: MasterInput & { default_branch_id?: number | null }) => upsertParty(input))
  handle('parties:delete', (id: number) => deleteParty(id))
  handle('parties:branchHint', (partyId: number) => partyBranchHint(partyId))
  handle('parties:branches', (partyId: number) => partyBranches(partyId))
  handle('po:delete', (poId: number) => deleteDispatchedPo(poId))

  handle('counts:list', listCountSizes)
  handle('counts:add', (code: string) => addCountSize(code))
  handle('counts:remove', (code: string) => removeCountSize(code))

  handle('containers:list', listContainers)
  handle('containers:codeStatus', (code: string) => containerCodeStatus(code))

  // ---- Ledger mutations
  handle('import:record', (input: ImportInput) => recordImport(input))
  handle('transfer:record', (input: TransferInput) => recordTransfer(input))
  handle('transfer:bulk', (input: BulkTransferInput) => recordBulkTransfer(input))
  handle('transfer:history', () => transferHistory())
  handle('po:dispatch', (input: PoDispatchInput) => dispatchAgainstPo(input))
  handle('po:receipt', (input: PoReceiptInput) => recordPoReceipt(input))
  handle('sale:record', (input: SaleInput) => recordSale(input))
  handle('wastage:record', (input: WastageInput) => recordWastage(input))

  // ---- Queries
  handle('inventory:list', (filters: StockFilters) => listInventory(filters ?? {}))
  handle('inventory:availableContainers', (branchId: number, storageId: number | null) =>
    availableContainers(branchId, storageId))
  handle('inventory:containerLines', (containerId: number, branchId: number, storageId: number | null) =>
    containerStockLines(containerId, branchId, storageId))
  handle('movements:list', (filters: StockFilters) => listMovements(filters ?? {}))
  handle('po:list', (filters: StockFilters) => listPurchaseOrders(filters ?? {}))
  handle('po:lines', (poId: number) => listPoLines(poId))
  handle('dashboard:get', (filters: StockFilters) => dashboard(filters ?? {}))
  handle('reconcile:run', () => runReconcile())

  // ---- Backups
  handle('backup:create', (tag: string) => createBackup(tag || 'manual'))
  handle('backup:list', () => listBackups())
  handle('app:info', () => ({ db_path: getDbFilePath() }))
}
