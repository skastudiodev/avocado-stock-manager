// ============================================================================
// Ledger engine — every stock mutation flows through here.
// Rules:
//   * inventory.qty_pcs never goes negative (CHECK + pre-validation).
//   * Every mutation writes a matching stock_movements row (append-only)
//     inside the SAME transaction, so ledger and balances always reconcile.
//   * MT returns re-enter stock under count_code='MIX' / pack_type='REPACK_MIX'
//     on the ORIGINAL container + branch + storage location.
// ============================================================================

import { all, get, run, transact, likeParam } from './database'
import { createBackupSafe } from './backup'
import type {
  AvailableContainer,
  BulkTransferInput,
  ImportInput,
  InventoryRow,
  MovementType,
  TransferHistoryRow,
  MtPurchaseOrder,
  PoLineRow,
  PackType,
  PoDispatchInput,
  PoReceiptInput,
  SaleInput,
  StockFilters,
  StockMovement,
  TransferInput,
  WastageInput,
} from '../../src/types/inventory'
import { isMix, roundPcs } from '../../src/services/conversions'
import { MIX } from '../../src/types/inventory'
import type { TransferLineInput } from '../../src/types/inventory'

export class LedgerError extends Error {}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

interface InventoryKey {
  brand_id: number
  container_id: number
  branch_id: number
  storage_location_id: number
  count_code: string
  pack_type: PackType
}

function findInventoryRow(key: InventoryKey): InventoryRow | undefined {
  return get<InventoryRow>(
    `SELECT * FROM inventory
      WHERE container_id = $container_id
        AND branch_id = $branch_id
        AND storage_location_id = $storage_location_id
        AND count_code = $count_code
        AND pack_type = $pack_type`,
    {
      container_id: key.container_id,
      branch_id: key.branch_id,
      storage_location_id: key.storage_location_id,
      count_code: key.count_code,
      pack_type: key.pack_type,
    },
  )
}

/** Add delta (signed) to the balance row for a key, creating it when needed. */
function applyDelta(key: InventoryKey, delta: number): InventoryRow {
  const d = roundPcs(delta)
  const existing = findInventoryRow(key)
  if (existing) {
    const next = existing.qty_pcs + d
    if (next < 0) {
      throw new LedgerError(
        `Insufficient stock: ${existing.qty_pcs} pcs available, attempted to remove ${Math.abs(d)} pcs ` +
          `(container row #${existing.id}, count ${key.count_code}).`,
      )
    }
    run(
      `UPDATE inventory
          SET qty_pcs = $qty,
              status = CASE WHEN $qty = 0 THEN 'EXHAUSTED' ELSE 'ACTIVE' END,
              updated_at = datetime('now')
        WHERE id = $id`,
      { id: existing.id, qty: next },
    )
    return { ...existing, qty_pcs: next }
  }
  if (d < 0) {
    throw new LedgerError(`Cannot deduct ${Math.abs(d)} pcs from a non-existent stock row.`)
  }
  const brandId =
    key.brand_id ??
    (get<{ brand_id: number }>(`SELECT brand_id FROM containers WHERE id = $id`, {
      id: key.container_id,
    })?.brand_id as number)
  const res = run(
    `INSERT INTO inventory
       (brand_id, container_id, branch_id, storage_location_id, count_code, pack_type, qty_pcs, status)
     VALUES
       ($brand_id, $container_id, $branch_id, $storage_location_id, $count_code, $pack_type, $qty,
        CASE WHEN $qty = 0 THEN 'EXHAUSTED' ELSE 'ACTIVE' END)`,
    { ...key, brand_id: brandId, qty: d },
  )
  const row = get<InventoryRow>(`SELECT * FROM inventory WHERE id = $id`, {
    id: Number(res.lastInsertRowid),
  })
  if (!row) throw new LedgerError('Failed to create inventory row')
  return row
}

function insertMovement(m: {
  movement_type: MovementType
  brand_id: number
  container_id: number
  from_branch_id?: number | null
  from_storage_id?: number | null
  to_branch_id?: number | null
  to_storage_id?: number | null
  party_id?: number | null
  po_id?: number | null
  count_code: string
  pack_type: PackType
  pack_qty?: number | null
  loose_kg?: number | null
  delta_pcs: number
  reason?: string | null
  movement_date: string
}): void {
  run(
    `INSERT INTO stock_movements
       (movement_type, brand_id, container_id, from_branch_id, from_storage_id,
        to_branch_id, to_storage_id, party_id, po_id, count_code, pack_type,
        pack_qty, loose_kg, delta_pcs, reason, movement_date)
     VALUES
       ($movement_type, $brand_id, $container_id, $from_branch_id, $from_storage_id,
        $to_branch_id, $to_storage_id, $party_id, $po_id, $count_code, $pack_type,
        $pack_qty, $loose_kg, $delta_pcs, $reason, $movement_date)`,
    {
      from_branch_id: null,
      from_storage_id: null,
      to_branch_id: null,
      to_storage_id: null,
      party_id: null,
      po_id: null,
      pack_qty: null,
      loose_kg: null,
      reason: null,
      ...m,
      delta_pcs: roundPcs(m.delta_pcs),
    },
  )
}

function getInventoryById(id: number): InventoryRow {
  const row = get<InventoryRow>(`SELECT * FROM inventory WHERE id = $id`, { id })
  if (!row) throw new LedgerError(`Inventory row #${id} not found`)
  return row
}

function getContainerBrand(containerId: number): number {
  const c = get<{ brand_id: number }>(`SELECT brand_id FROM containers WHERE id = $id`, {
    id: containerId,
  })
  if (!c) throw new LedgerError(`Container #${containerId} not found`)
  return c.brand_id
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export interface MutationResult {
  ok: boolean
  backup?: string
  error?: string
  moved_lines?: number
}

/**
 * IMPORT: create the container (code must be unique — caller pre-checks with
 * containerCodeStatus) and add pcs per line to the target branch/storage.
 */
export function recordImport(input: ImportInput): MutationResult {
  const backup = createBackupSafe('before-import')
  return transact(() => {
    const existing = get<{ id: number; brand_id: number }>(
      `SELECT id, brand_id FROM containers WHERE container_code = $code COLLATE NOCASE`,
      { code: input.container_code.trim() },
    )
    let containerId: number
    if (existing) {
      if (existing.brand_id !== input.brand_id) {
        throw new LedgerError(
          `Container "${input.container_code}" already exists under a different brand. ` +
            `Use a distinct container ID per shipment.`,
        )
      }
      containerId = existing.id // same brand → additional receipt on same container
    } else {
      const res = run(
        `INSERT INTO containers (container_code, brand_id, arrival_date, notes)
         VALUES ($code, $brand_id, $arrival_date, $notes)`,
        {
          code: input.container_code.trim(),
          brand_id: input.brand_id,
          arrival_date: input.arrival_date,
          notes: input.notes,
        },
      )
      containerId = Number(res.lastInsertRowid)
    }

    for (const line of input.lines) {
      const pcs = roundPcs(line.pcs)
      if (pcs <= 0) continue
      const key: InventoryKey = {
        brand_id: input.brand_id,
        container_id: containerId,
        branch_id: input.branch_id,
        storage_location_id: input.storage_location_id,
        count_code: line.count_code,
        pack_type: line.pack_type,
      }
      applyDelta(key, pcs)
      insertMovement({
        movement_type: 'IMPORT',
        brand_id: input.brand_id,
        container_id: containerId,
        to_branch_id: input.branch_id,
        to_storage_id: input.storage_location_id,
        count_code: line.count_code,
        pack_type: line.pack_type,
        pack_qty: line.pack_qty,
        loose_kg: line.loose_kg,
        delta_pcs: pcs,
        movement_date: input.arrival_date,
      })
    }
    return { ok: true, backup: backup.name, container_id: containerId }
  })
}

/**
 * Transfer history: every TRANSFER_OUT paired with its destination, so the UI
 * can show date, route, brand, container, count and moved quantity.
 */
export function transferHistory(limit = 300): TransferHistoryRow[] {
  return all<TransferHistoryRow>(
    `SELECT m.id, m.movement_date, b.name AS brand_name, c.container_code, m.count_code,
            m.pack_type, m.pack_qty AS qty_pcs,
            fb.name AS from_branch, fb.code AS from_code,
            tb.name AS to_branch, sl.name AS to_storage, m.reason AS notes
       FROM stock_movements m
       JOIN brands b ON b.id = m.brand_id
       JOIN containers c ON c.id = m.container_id
       LEFT JOIN branches fb ON fb.id = m.from_branch_id
       LEFT JOIN branches tb ON tb.id = m.to_branch_id
       LEFT JOIN storage_locations sl ON sl.id = m.to_storage_id
      WHERE m.movement_type = 'TRANSFER_OUT'
      ORDER BY m.movement_date DESC, m.id DESC
      LIMIT $limit`,
    { limit },
  )
}

/** TRANSFER: move pcs between locations, preserving brand/container/count. */
export function recordTransfer(input: TransferInput): MutationResult {
  return recordBulkTransfer({
    lines: [{ inventory_id: input.inventory_id, qty_pcs: input.qty_pcs }],
    to_branch_id: input.to_branch_id,
    to_storage_location_id: input.to_storage_location_id,
    movement_date: input.movement_date,
    notes: input.notes,
  })
}

/**
 * Bulk transfer: move multiple lots (any brands/containers/counts) to a single
 * destination branch + storage location in ONE transaction. Every line writes a
 * TRANSFER_OUT + TRANSFER_IN pair, preserving brand, container and count/MIX.
 * The destination storage is shared; each source keeps its own count code.
 */
export function recordBulkTransfer(input: BulkTransferInput): MutationResult {
  const backup = createBackupSafe('before-transfer')
  const lines = input.lines
    .filter((l) => l.qty_pcs > 0)
    .map((l) => ({ ...l, qty_pcs: roundPcs(l.qty_pcs) }))
  if (lines.length === 0) throw new LedgerError('Add at least one transfer line with quantity.')

  return transact(() => {
    const destStorage = get<{ branch_id: number }>(
      `SELECT branch_id FROM storage_locations WHERE id = $id`,
      { id: input.to_storage_location_id },
    )
    if (!destStorage || destStorage.branch_id !== input.to_branch_id) {
      throw new LedgerError('Selected storage location does not belong to the destination branch.')
    }

    // Validate all lines up front so we never half-apply a bulk move.
    const srcs = lines.map((l) => {
      const src = getInventoryById(l.inventory_id)
      if (l.qty_pcs > src.qty_pcs) {
        throw new LedgerError(
          `Insufficient stock on lot #${src.id} (${src.count_code}): have ${src.qty_pcs}, want ${l.qty_pcs} pcs.`,
        )
      }
      if (src.branch_id === input.to_branch_id && src.storage_location_id === input.to_storage_location_id) {
        throw new LedgerError('One of the selected lots is already in the destination location.')
      }
      return src
    })

    srcs.forEach((src, i) => {
      const qty = lines[i].qty_pcs
      applyDelta(
        {
          brand_id: src.brand_id,
          container_id: src.container_id,
          branch_id: src.branch_id,
          storage_location_id: src.storage_location_id,
          count_code: src.count_code,
          pack_type: src.pack_type,
        },
        -qty,
      )
      applyDelta(
        {
          brand_id: src.brand_id,
          container_id: src.container_id,
          branch_id: input.to_branch_id,
          storage_location_id: input.to_storage_location_id,
          count_code: src.count_code,
          pack_type: src.pack_type,
        },
        qty,
      )
      // The TRANSFER_OUT row also carries the destination metadata so a single
      // row answers "what moved where and when" in the transfer history.
      insertMovement({
        movement_type: 'TRANSFER_OUT',
        brand_id: src.brand_id,
        container_id: src.container_id,
        from_branch_id: src.branch_id,
        from_storage_id: src.storage_location_id,
        to_branch_id: input.to_branch_id,
        to_storage_id: input.to_storage_location_id,
        count_code: src.count_code,
        pack_type: src.pack_type,
        pack_qty: qty,
        delta_pcs: -qty,
        reason: input.notes,
        movement_date: input.movement_date,
      })
      insertMovement({
        movement_type: 'TRANSFER_IN',
        brand_id: src.brand_id,
        container_id: src.container_id,
        to_branch_id: input.to_branch_id,
        to_storage_id: input.to_storage_location_id,
        count_code: src.count_code,
        pack_type: src.pack_type,
        pack_qty: qty,
        delta_pcs: qty,
        reason: input.notes,
        movement_date: input.movement_date,
      })
    })

    return { ok: true, backup: backup.name, moved_lines: lines.length }
  })
}

/**
 * MT DISPATCH: deduct pcs from one or many stock lots against a new PO.
 * Stock goes to an in-transit/committed state (removed from sellable balance).
 * Multi-lot dispatch writes one row per lot into mt_po_lines; the PO header
 * carries the first lot as its representative origin.
 */
export function dispatchAgainstPo(input: PoDispatchInput): MutationResult & { po_id?: number } {
  const backup = createBackupSafe('before-po-dispatch')
  return transact(() => {
    // Resolve lot lines: multi-lot `lines[]`, or legacy single lot pair.
    const lines: Array<{ src: InventoryRow; qty: number }> = []
    if (input.lines && input.lines.length > 0) {
      for (const line of input.lines) {
        const src = getInventoryById(line.inventory_id)
        const qty = roundPcs(line.qty_pcs)
        if (qty <= 0) {
          throw new LedgerError(`Line ${src.container_code} · ${src.count_code}: quantity must be greater than zero.`)
        }
        if (qty > src.qty_pcs) {
          throw new LedgerError(
            `Insufficient stock for line ${src.container_code} · count ${src.count_code}: only ${src.qty_pcs} pcs available.`,
          )
        }
        lines.push({ src, qty })
      }
    } else {
      if (!input.inventory_id) throw new LedgerError('Dispatch needs at least one lot line.')
      const src = getInventoryById(input.inventory_id)
      const qty = roundPcs(input.qty_pcs ?? 0)
      if (qty <= 0) throw new LedgerError('Dispatch quantity must be greater than zero.')
      if (qty > src.qty_pcs) {
        throw new LedgerError(`Insufficient stock: only ${src.qty_pcs} pcs available for dispatch.`)
      }
      lines.push({ src, qty })
    }
    if (lines.length === 0) throw new LedgerError('Dispatch needs at least one lot line.')

    const dup = get<{ id: number }>(
      `SELECT id FROM mt_purchase_orders WHERE po_number = $po COLLATE NOCASE`,
      { po: input.po_number.trim() },
    )
    if (dup) throw new LedgerError(`PO number "${input.po_number}" already exists.`)

    const totalPcs = lines.reduce((s, l) => s + l.qty, 0)
    const head = lines[0].src // representative origin for the PO header

    for (const { src, qty } of lines) {
      applyDelta(
        {
          brand_id: src.brand_id,
          container_id: src.container_id,
          branch_id: src.branch_id,
          storage_location_id: src.storage_location_id,
          count_code: src.count_code,
          pack_type: src.pack_type,
        },
        -qty,
      )
    }
    const res = run(
      `INSERT INTO mt_purchase_orders
          (po_number, invoice_number, party_id, container_id, brand_id, branch_id,
           storage_location_id, count_code, dispatched_pcs, status)
        VALUES
          ($po_number, $invoice_number, $party_id, $container_id, $brand_id,
           $branch_id, $storage_location_id, $count_code, $dispatched_pcs, 'DISPATCHED')`,
      {
        po_number: input.po_number.trim(),
        invoice_number: (input.invoice_number ?? '').trim() || null,
        party_id: input.party_id,
        container_id: head.container_id,
        brand_id: head.brand_id,
        branch_id: head.branch_id,
        storage_location_id: head.storage_location_id,
        count_code: head.count_code,
        dispatched_pcs: totalPcs,
      },
    )
    const poId = Number(res.lastInsertRowid)
    for (const { src, qty } of lines) {
      run(
        `INSERT INTO mt_po_lines
           (po_id, container_id, brand_id, branch_id, storage_location_id,
            count_code, pack_type, dispatched_pcs)
         VALUES
           ($po_id, $container_id, $brand_id, $branch_id, $storage_location_id,
            $count_code, $pack_type, $dispatched_pcs)`,
        {
          po_id: poId,
          container_id: src.container_id,
          brand_id: src.brand_id,
          branch_id: src.branch_id,
          storage_location_id: src.storage_location_id,
          count_code: src.count_code,
          pack_type: src.pack_type,
          dispatched_pcs: qty,
        },
      )
      insertMovement({
        movement_type: 'MT_DISPATCH',
        brand_id: src.brand_id,
        container_id: src.container_id,
        from_branch_id: src.branch_id,
        from_storage_id: src.storage_location_id,
        party_id: input.party_id,
        po_id: poId,
        count_code: src.count_code,
        pack_type: src.pack_type,
        pack_qty: qty,
        delta_pcs: -qty,
        movement_date: input.movement_date,
      })
    }
    // Keep party.last_branch_id warm for auto-detection
    run(`UPDATE parties SET last_branch_id = $b WHERE id = $p`, { b: head.branch_id, p: input.party_id })
    return { ok: true, backup: backup.name, po_id: poId }
  })
}

/**
 * MT GRN RECONCILE: received (finalizes PO), qc loss (permanent write-off),
 * returns → added back to SAME container/branch/storage under MIX + REPACK_MIX.
 * received + qc + returned must equal dispatched.
 */
export function recordPoReceipt(input: PoReceiptInput): MutationResult {
  const backup = createBackupSafe('before-po-receipt')
  return transact(() => {
    const po = get<MtPurchaseOrder>(
      `SELECT * FROM mt_purchase_orders WHERE id = $id`,
      { id: input.po_id },
    )
    if (!po) throw new LedgerError(`PO #${input.po_id} not found`)
    if (po.status !== 'DISPATCHED') throw new LedgerError(`PO "${po.po_number}" is already reconciled.`)

    const received = roundPcs(input.received_pcs)
    const qc = roundPcs(input.qc_loss_pcs)
    const returned = roundPcs(input.returned_pcs)
    if ([received, qc, returned].some((n) => n < 0)) {
      throw new LedgerError('Receipt values cannot be negative.')
    }
    const total = received + qc + returned
    if (total !== po.dispatched_pcs) {
      throw new LedgerError(
        `GRN must reconcile: received (${received}) + QC loss (${qc}) + returned (${returned}) ` +
          `= ${total}, but dispatched was ${po.dispatched_pcs} pcs.`,
      )
    }

    if (received > 0) {
      insertMovement({
        movement_type: 'MT_RECEIVED',
        brand_id: po.brand_id,
        container_id: po.container_id,
        party_id: po.party_id,
        po_id: po.id,
        count_code: po.count_code,
        pack_type: 'LOOSE_KG',
        pack_qty: received,
        delta_pcs: 0, // informational — stock already left at dispatch
        movement_date: input.movement_date,
      })
    }
    if (qc > 0) {
      insertMovement({
        movement_type: 'MT_QC_LOSS',
        brand_id: po.brand_id,
        container_id: po.container_id,
        party_id: po.party_id,
        po_id: po.id,
        count_code: po.count_code,
        pack_type: 'LOOSE_KG',
        pack_qty: qc,
        delta_pcs: 0, // already deducted at dispatch; booked as permanent loss
        reason: 'QC',
        movement_date: input.movement_date,
      })
    }
    if (returned > 0) {
      // Returned punnet stock loses count distinction → MIX bucket, same origin.
      applyDelta(
        {
          brand_id: po.brand_id,
          container_id: po.container_id,
          branch_id: po.branch_id,
          storage_location_id: po.storage_location_id,
          count_code: MIX,
          pack_type: 'REPACK_MIX',
        },
        returned,
      )
      insertMovement({
        movement_type: 'MT_RETURN_MIX',
        brand_id: po.brand_id,
        container_id: po.container_id,
        to_branch_id: po.branch_id,
        to_storage_id: po.storage_location_id,
        party_id: po.party_id,
        po_id: po.id,
        count_code: MIX,
        pack_type: 'REPACK_MIX',
        pack_qty: returned,
        delta_pcs: returned,
        movement_date: input.movement_date,
      })
    }

    run(
      `UPDATE mt_purchase_orders
          SET received_pcs = $r, qc_loss_pcs = $q, returned_pcs = $ret,
              invoice_number = COALESCE($inv, invoice_number),
              status = 'RECEIVED', received_at = datetime('now')
        WHERE id = $id`,
      { id: po.id, r: received, q: qc, ret: returned, inv: (input.invoice_number ?? '').trim() || null },
    )
    return { ok: true, backup: backup.name }
  })
}

/** Derive the sale movement type from the party channel. */
function saleTypeForChannel(channel: string): MovementType {
  if (channel === 'MT') return 'SALE_MT'
  if (channel === 'TWO_NO') return 'SALE_TWO_NO'
  return 'SALE_GT'
}

/** SALE: deduct pcs from a stock row; type follows the party channel. */
export function recordSale(input: SaleInput): MutationResult {
  const backup = createBackupSafe('before-sale')
  return transact(() => {
    const src = getInventoryById(input.inventory_id)
    const qty = roundPcs(input.qty_pcs)
    if (qty <= 0) throw new LedgerError('Sale quantity must be greater than zero.')
    if (qty > src.qty_pcs) {
      throw new LedgerError(`Insufficient stock: only ${src.qty_pcs} pcs available to sell.`)
    }
    const party = get<{ channel: string; name: string }>(
      `SELECT channel, name FROM parties WHERE id = $id`,
      { id: input.party_id },
    )
    if (!party) throw new LedgerError('Party not found')

    applyDelta(
      {
        brand_id: src.brand_id,
        container_id: src.container_id,
        branch_id: src.branch_id,
        storage_location_id: src.storage_location_id,
        count_code: src.count_code,
        pack_type: src.pack_type,
      },
      -qty,
    )
    insertMovement({
      movement_type: saleTypeForChannel(party.channel),
      brand_id: src.brand_id,
      container_id: src.container_id,
      from_branch_id: src.branch_id,
      from_storage_id: src.storage_location_id,
      party_id: input.party_id,
      count_code: src.count_code,
      pack_type: src.pack_type,
      pack_qty: qty,
      delta_pcs: -qty,
      reason: input.notes,
      movement_date: input.movement_date,
    })
    run(`UPDATE parties SET last_branch_id = $b WHERE id = $p`, { b: src.branch_id, p: input.party_id })
    return { ok: true, backup: backup.name }
  })
}

/** WASTAGE: permanent write-off with a reason (ripening/damaged/transit/QC). */
export function recordWastage(input: WastageInput): MutationResult {
  const backup = createBackupSafe('before-wastage')
  return transact(() => {
    const src = getInventoryById(input.inventory_id)
    const qty = roundPcs(input.qty_pcs)
    if (qty <= 0) throw new LedgerError('Wastage quantity must be greater than zero.')
    if (qty > src.qty_pcs) {
      throw new LedgerError(`Insufficient stock: only ${src.qty_pcs} pcs available to write off.`)
    }
    applyDelta(
      {
        brand_id: src.brand_id,
        container_id: src.container_id,
        branch_id: src.branch_id,
        storage_location_id: src.storage_location_id,
        count_code: src.count_code,
        pack_type: src.pack_type,
      },
      -qty,
    )
    insertMovement({
      movement_type: 'WASTAGE',
      brand_id: src.brand_id,
      container_id: src.container_id,
      from_branch_id: src.branch_id,
      from_storage_id: src.storage_location_id,
      count_code: src.count_code,
      pack_type: src.pack_type,
      pack_qty: qty,
      delta_pcs: -qty,
      reason: input.reason,
      movement_date: input.movement_date,
    })
    return { ok: true, backup: backup.name }
  })
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const INV_SELECT = `
  SELECT i.*, b.name AS brand_name, c.container_code,
         br.name AS branch_name, br.code AS branch_code, sl.name AS storage_name
    FROM inventory i
    JOIN brands b ON b.id = i.brand_id
    JOIN containers c ON c.id = i.container_id
    JOIN branches br ON br.id = i.branch_id
    JOIN storage_locations sl ON sl.id = i.storage_location_id`

export function listInventory(filters: StockFilters = {}): InventoryRow[] {
  const where: string[] = []
  const p: Record<string, unknown> = {}
  if (filters.brand_id) { where.push('i.brand_id = $brand_id'); p.brand_id = filters.brand_id }
  if (filters.container_id) { where.push('i.container_id = $container_id'); p.container_id = filters.container_id }
  if (filters.branch_id) { where.push('i.branch_id = $branch_id'); p.branch_id = filters.branch_id }
  if (filters.storage_location_id) { where.push('i.storage_location_id = $storage_location_id'); p.storage_location_id = filters.storage_location_id }
  if (filters.count_code) { where.push('i.count_code = $count_code'); p.count_code = filters.count_code }
  if (!filters.include_zero) where.push('i.qty_pcs > 0')
  if (filters.search) {
    where.push(`(c.container_code LIKE $search ESCAPE '\\' OR b.name LIKE $search ESCAPE '\\')`)
    p.search = likeParam(filters.search)
  }
  const sql = `${INV_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY br.code, sl.name, (i.count_code = 'MIX'), i.count_code, c.container_code`
  return all<InventoryRow>(sql, p)
}

/**
 * Containers with available stock in a branch (+ optional storage), for the
 * filtered container dropdown in sales/wastage/dispatch forms.
 */
export function availableContainers(branchId: number, storageId: number | null): AvailableContainer[] {
  const rows = all<{
    container_id: number
    container_code: string
    brand_name: string
    count_code: string
    pcs: number
  }>(
    `SELECT i.container_id, c.container_code, b.name AS brand_name, i.count_code,
            SUM(i.qty_pcs) AS pcs
       FROM (SELECT container_id, count_code, qty_pcs FROM inventory
              WHERE branch_id = $branch
                AND ($storage IS NULL OR storage_location_id = $storage)
                AND qty_pcs > 0) i
       JOIN containers c ON c.id = i.container_id
       JOIN brands b ON b.id = c.brand_id
      GROUP BY i.container_id, i.count_code
      ORDER BY c.container_code`,
    { branch: branchId, storage: storageId },
  )
  const byContainer = new Map<number, AvailableContainer>()
  for (const r of rows) {
    let entry = byContainer.get(r.container_id)
    if (!entry) {
      entry = { container_id: r.container_id, container_code: r.container_code, brand_name: r.brand_name, available_pcs: 0, counts: '' }
      byContainer.set(r.container_id, entry)
    }
    entry.available_pcs += r.pcs
    entry.counts += `${entry.counts ? ' | ' : ''}${r.count_code}×${r.pcs.toLocaleString('en-IN')}`
  }
  return [...byContainer.values()]
}

/** Stock rows (with labels) for a container in a branch/storage — sale picking. */
export function containerStockLines(
  containerId: number,
  branchId: number,
  storageId: number | null,
): InventoryRow[] {
  return all<InventoryRow>(
    `${INV_SELECT}
      WHERE i.container_id = $c AND i.branch_id = $b
        AND ($s IS NULL OR i.storage_location_id = $s)
        AND i.qty_pcs > 0
      ORDER BY (i.count_code = 'MIX'), i.count_code, sl.name`,
    { c: containerId, b: branchId, s: storageId },
  )
}

const MOV_SELECT = `
  SELECT m.*, b.name AS brand_name, c.container_code, p.name AS party_name,
         fb.name AS from_branch_name, tb.name AS to_branch_name
    FROM stock_movements m
    JOIN brands b ON b.id = m.brand_id
    JOIN containers c ON c.id = m.container_id
    LEFT JOIN parties p ON p.id = m.party_id
    LEFT JOIN branches fb ON fb.id = m.from_branch_id
    LEFT JOIN branches tb ON tb.id = m.to_branch_id`

export function listMovements(filters: StockFilters = {}, limit = 1000): StockMovement[] {
  const where: string[] = []
  const p: Record<string, unknown> = { limit }
  if (filters.brand_id) { where.push('m.brand_id = $brand_id'); p.brand_id = filters.brand_id }
  if (filters.container_id) { where.push('m.container_id = $container_id'); p.container_id = filters.container_id }
  if (filters.party_id) { where.push('m.party_id = $party_id'); p.party_id = filters.party_id }
  if (filters.branch_id) { where.push('(m.from_branch_id = $branch_id OR m.to_branch_id = $branch_id)'); p.branch_id = filters.branch_id }
  if (filters.storage_location_id) { where.push('(m.from_storage_id = $st OR m.to_storage_id = $st)'); p.st = filters.storage_location_id }
  if (filters.count_code) { where.push('m.count_code = $count_code'); p.count_code = filters.count_code }
  if (filters.movement_type) { where.push('m.movement_type = $mtype'); p.mtype = filters.movement_type }
  if (filters.channel) {
    if (filters.channel === 'MT') where.push(`(m.movement_type IN ('SALE_MT','MT_DISPATCH','MT_RECEIVED','MT_QC_LOSS','MT_RETURN_MIX') OR (m.party_id IN (SELECT id FROM parties WHERE channel='MT')))`)
    else if (filters.channel === 'GT') where.push(`(m.movement_type = 'SALE_GT' OR (m.party_id IN (SELECT id FROM parties WHERE channel='GT')))`)
    else where.push(`(m.movement_type = 'SALE_TWO_NO' OR (m.party_id IN (SELECT id FROM parties WHERE channel='TWO_NO')))`)
  }
  if (filters.date_from) { where.push('m.movement_date >= $date_from'); p.date_from = filters.date_from }
  if (filters.date_to) { where.push('m.movement_date <= $date_to'); p.date_to = filters.date_to }
  if (filters.search) {
    where.push(`(c.container_code LIKE $search ESCAPE '\\' OR b.name LIKE $search ESCAPE '\\' OR IFNULL(p.name,'') LIKE $search ESCAPE '\\')`)
    p.search = likeParam(filters.search)
  }
  return all<StockMovement>(
    `${MOV_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY m.movement_date DESC, m.id DESC LIMIT $limit`,
    p,
  )
}

// ---------------------------------------------------------------------------
// Dashboard aggregates
// ---------------------------------------------------------------------------

export interface DashboardData {
  totals: {
    stock_pcs: number
    in_stock_locations: number
    total_received_pcs: number
    total_sold_pcs: number
    total_wastage_pcs: number
    total_qc_loss_pcs: number
    open_pos: number
    mix_stock_pcs: number
  }
  by_branch: Array<{ branch: string; stock_pcs: number; boxes_4kg_est: number; crates_10kg_est: number }>
  by_brand: Array<{
    brand: string
    containers: number
    received_pcs: number
    sold_pcs: number
    wasted_pcs: number
    stock_pcs: number
  }>
  by_count: Array<{ count_code: string; stock_pcs: number }>
  recent: StockMovement[]
}

export function dashboard(filters: StockFilters = {}): DashboardData {
  const fp: Record<string, unknown> = {}
  const fjoin: string[] = []
  if (filters.brand_id) { fjoin.push('AND c.brand_id = $brand_id'); fp.brand_id = filters.brand_id }
  if (filters.container_id) { fjoin.push('AND i.container_id = $container_id'); fp.container_id = filters.container_id }
  if (filters.branch_id) { fjoin.push('AND i.branch_id = $branch_id'); fp.branch_id = filters.branch_id }
  if (filters.storage_location_id) { fjoin.push('AND i.storage_location_id = $storage_location_id'); fp.storage_location_id = filters.storage_location_id }
  if (filters.count_code) { fjoin.push('AND i.count_code = $count_code'); fp.count_code = filters.count_code }
  if (filters.search) { fjoin.push(`AND (c.container_code LIKE $search ESCAPE '\\' OR b.name LIKE $search ESCAPE '\\')`); fp.search = likeParam(filters.search) }

  const totals =
    get<DashboardData['totals']>(
      `SELECT
         (SELECT IFNULL(SUM(qty_pcs),0) FROM inventory i
            JOIN containers c ON c.id = i.container_id
            JOIN brands b ON b.id = i.brand_id
           WHERE 1=1 ${fjoin.join(' ')}) AS stock_pcs,
         (SELECT COUNT(DISTINCT branch_id || '-' || storage_location_id) FROM inventory WHERE qty_pcs > 0) AS in_stock_locations,
         (SELECT IFNULL(SUM(delta_pcs),0) FROM stock_movements WHERE movement_type='IMPORT') AS total_received_pcs,
         (SELECT IFNULL(-SUM(delta_pcs),0) FROM stock_movements WHERE movement_type IN ('SALE_GT','SALE_MT','SALE_TWO_NO')) AS total_sold_pcs,
         (SELECT IFNULL(-SUM(delta_pcs),0) FROM stock_movements WHERE movement_type='WASTAGE') AS total_wastage_pcs,
         (SELECT IFNULL(SUM(pack_qty),0) FROM stock_movements WHERE movement_type='MT_QC_LOSS') AS total_qc_loss_pcs,
         (SELECT COUNT(*) FROM mt_purchase_orders WHERE status='DISPATCHED') AS open_pos,
         (SELECT IFNULL(SUM(qty_pcs),0) FROM inventory WHERE count_code='MIX') AS mix_stock_pcs`,
      fp,
    ) ?? {
      stock_pcs: 0, in_stock_locations: 0, total_received_pcs: 0, total_sold_pcs: 0,
      total_wastage_pcs: 0, total_qc_loss_pcs: 0, open_pos: 0, mix_stock_pcs: 0,
    }

  const by_branch = all<DashboardData['by_branch'][number]>(
    `SELECT br.name || ' (' || br.code || ')' AS branch,
            SUM(i.qty_pcs) AS stock_pcs,
            SUM(i.qty_pcs) / 17.0 AS boxes_4kg_est,
            SUM(i.qty_pcs) / 42.5 AS crates_10kg_est
       FROM inventory i
       JOIN branches br ON br.id = i.branch_id
       JOIN containers c ON c.id = i.container_id
       JOIN brands b ON b.id = i.brand_id
      WHERE i.qty_pcs > 0 ${fjoin.join(' ')}
      GROUP BY br.id ORDER BY stock_pcs DESC`,
    fp,
  )

  const by_brand = all<DashboardData['by_brand'][number]>(
    `SELECT b.name AS brand,
            COUNT(DISTINCT c.id) AS containers,
            IFNULL((SELECT SUM(m.pack_qty) FROM stock_movements m
                     WHERE m.movement_type='IMPORT' AND m.brand_id=b.id), 0) AS received_pcs,
            IFNULL((SELECT -SUM(m.delta_pcs) FROM stock_movements m
                     WHERE m.movement_type IN ('SALE_GT','SALE_MT','SALE_TWO_NO') AND m.brand_id=b.id), 0) AS sold_pcs,
            IFNULL((SELECT -SUM(m.delta_pcs) FROM stock_movements m
                     WHERE m.movement_type IN ('WASTAGE','MT_QC_LOSS') AND m.brand_id=b.id), 0) AS wasted_pcs,
            IFNULL((SELECT SUM(i.qty_pcs) FROM inventory i WHERE i.brand_id=b.id), 0) AS stock_pcs
       FROM brands b
       LEFT JOIN containers c ON c.brand_id = b.id
      GROUP BY b.id ORDER BY stock_pcs DESC, b.name`,
  )

  const by_count = all<DashboardData['by_count'][number]>(
    `SELECT i.count_code, SUM(i.qty_pcs) AS stock_pcs
       FROM inventory i
       JOIN containers c ON c.id = i.container_id
       JOIN brands b ON b.id = i.brand_id
      WHERE i.qty_pcs > 0 ${fjoin.join(' ')}
      GROUP BY i.count_code
      ORDER BY (i.count_code='MIX'), CAST(i.count_code AS INTEGER)`,
    fp,
  )

  const recent = listMovements({ ...filters, date_from: null, date_to: null }, 15)
  return { totals, by_branch, by_brand, by_count, recent }
}

// ---------------------------------------------------------------------------
// PO queries
// ---------------------------------------------------------------------------

export function listPurchaseOrders(filters: StockFilters = {}): MtPurchaseOrder[] {
  const where: string[] = []
  const p: Record<string, unknown> = {}
  if (filters.brand_id) { where.push('po.brand_id = $brand_id'); p.brand_id = filters.brand_id }
  if (filters.container_id) { where.push('po.container_id = $container_id'); p.container_id = filters.container_id }
  if (filters.party_id) { where.push('po.party_id = $party_id'); p.party_id = filters.party_id }
  if (filters.branch_id) { where.push('po.branch_id = $branch_id'); p.branch_id = filters.branch_id }
  if (filters.search) { where.push(`(po.po_number LIKE $search ESCAPE '\\' OR IFNULL(pt.name,'') LIKE $search ESCAPE '\\')`); p.search = likeParam(filters.search) }
  return all<MtPurchaseOrder>(
    `SELECT po.*, b.name AS brand_name, c.container_code, pt.name AS party_name,
            br.name AS branch_name, sl.name AS storage_name
       FROM mt_purchase_orders po
       JOIN brands b ON b.id = po.brand_id
       JOIN containers c ON c.id = po.container_id
       JOIN parties pt ON pt.id = po.party_id
       JOIN branches br ON br.id = po.branch_id
       JOIN storage_locations sl ON sl.id = po.storage_location_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY (po.status = 'DISPATCHED') DESC, po.created_at DESC
      LIMIT 500`,
    p,
  )
}

/** Per-lot lines of a PO (multi-lot dispatch detail). */
export function listPoLines(poId: number): PoLineRow[] {
  return all<PoLineRow>(
    `SELECT l.id, l.po_id, c.container_code, b.name AS brand_name,
            l.count_code, l.pack_type, br.code AS branch_code, sl.name AS storage_name,
            l.container_id, l.branch_id, l.storage_location_id,
            l.dispatched_pcs, l.received_pcs, l.qc_loss_pcs, l.returned_pcs
       FROM mt_po_lines l
       JOIN containers c ON c.id = l.container_id
       JOIN brands b ON b.id = l.brand_id
       JOIN branches br ON br.id = l.branch_id
       JOIN storage_locations sl ON sl.id = l.storage_location_id
      WHERE l.po_id = $po_id
      ORDER BY (l.count_code = 'MIX'), l.count_code, c.container_code`,
    { po_id: poId },
  )
}

/**
 * Delete a DISPATCHED PO (not yet GRN'd) and restore its dispatched stock.
 * Returns the restored lines for confirmation.
 */
export function deleteDispatchedPo(poId: number): MutationResult & { restoredLines: PoLineRow[] } {
  const backup = createBackupSafe('before-po-delete')
  return transact(() => {
    const po = get<MtPurchaseOrder>(`SELECT * FROM mt_purchase_orders WHERE id = $id`, { id: poId })
    if (!po) throw new LedgerError(`PO #${poId} not found`)
    if (po.status !== 'DISPATCHED') throw new LedgerError('Only DISPATCHED POs can be deleted. Reconciled POs cannot be removed.')

    const lines = listPoLines(poId)
    for (const line of lines) {
      // Restore the stock to its origin
      applyDelta(
        {
          brand_id: line.brand_id,
          container_id: line.container_id,
          branch_id: line.branch_id,
          storage_location_id: line.storage_location_id,
          count_code: line.count_code,
          pack_type: line.pack_type,
        },
        line.dispatched_pcs,
      )
      insertMovement({
        movement_type: 'ADJUSTMENT',
        brand_id: line.brand_id,
        container_id: line.container_id,
        from_branch_id: line.branch_id,
        from_storage_id: line.storage_location_id,
        count_code: line.count_code,
        pack_type: line.pack_type,
        pack_qty: line.dispatched_pcs,
        delta_pcs: line.dispatched_pcs,
        reason: `PO ${po.po_number} deleted — stock restored`,
        movement_date: new Date().toISOString().slice(0, 10),
      })
    }
    // Delete PO lines first (FK), then PO
    run(`DELETE FROM mt_po_lines WHERE po_id = $id`, { id: poId })
    run(`DELETE FROM mt_purchase_orders WHERE id = $id`, { id: poId })
    return { ok: true, backup: backup.name, restoredLines: lines }
  })
}

/** Reconciliation check: SUM(movements) vs inventory balances per key. */
export function runReconcile(): { ok: boolean; mismatches: Array<{ container_code: string; count_code: string; movement_sum: number; inventory_pcs: number }> } {
  const mismatches = all<{ container_code: string; count_code: string; movement_sum: number; inventory_pcs: number }>(
    `WITH mov AS (
        SELECT container_id, count_code, SUM(delta_pcs) AS movement_sum
          FROM stock_movements
         GROUP BY container_id, count_code),
     inv AS (
        SELECT container_id, count_code, SUM(qty_pcs) AS inventory_pcs
          FROM inventory
         GROUP BY container_id, count_code)
     SELECT c.container_code, m.count_code, m.movement_sum, IFNULL(i.inventory_pcs, 0) AS inventory_pcs
       FROM mov m
       JOIN containers c ON c.id = m.container_id
       LEFT JOIN inv i ON i.container_id = m.container_id AND i.count_code = m.count_code
      WHERE m.movement_sum <> IFNULL(i.inventory_pcs, 0)
      LIMIT 50`,
  )
  return { ok: mismatches.length === 0, mismatches }
}

export { isMix }
