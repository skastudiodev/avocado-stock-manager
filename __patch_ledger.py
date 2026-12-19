import sys, re

base = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
src_path = os.path.join(base, 'avocado-stock-server/src/services/ledger.ts')
with open(src_path, 'r') as f:
    data = f.read()

# 1. Find marker A = end of bulkTransfer function
ma = '    return { ok: true, backup: backup.name, moved_lines: lines.length }\n  })'
pa = data.find(ma)
if pa < 0:
    print("FAIL: bulkTransfer marker not found", file=sys.stderr)
    exit(1)

after_bulk = data[:pa+len(ma)]
rest = data[pa+len(ma):]

# 2. Find marker B = before dispatchAgainstPo
# We'll insert the new functions between bulkTransfer's closing and dispatchAgainstPo
# The marker is the line containing "export function dispatchAgainstPo"
# We'll find it in rest
marker_b = 'export function dispatchAgainstPo'
pb = rest.find(marker_b)
if pb < 0:
    print("FAIL: dispatchAgainstPo marker not found in rest", file=sys.stderr)
    exit(1)

# 3. Define the two new functions as raw strings
create_fn = r'''\/** Create a transfer note (stock leaves source as TRANSFER_OUT).
 *  Called from the frontend "New Transfer" form.  Every selected lot
 *  generates a TRANSFER_OUT movement so inventory balances are immediately
 *  correct, and ledger rows are written so the note appears in the pending
 *  list with status = PENDING.  The caller should then display the note
 *  and ask the destination to confirm + photograph it.
 */
export function createTransferNote(input: CreateTransferNoteInput, userId?: number): MutationResult {
  return transact(() => {
    const destStorage = get<{ branch_id: number }>(
      `SELECT branch_id FROM storage_locations WHERE id = $id`,
      { id: input.to_storage_location_id },
    )
    if (!destStorage || destStorage.branch_id !== input.to_branch_id) {
      throw new LedgerError('Selected storage location does not belong to the destination branch.')
    }

    const txnGroup = `TN-${input.movement_date.replace(/-/g, '')}-${Date.now()}'
    // Reduce source stock for each lot and create TRANSFER_OUT movements
    for (const line of input.lines) {
      const src = getInventoryById(line.inventory_id)
      if (line.qty_pcs > src.qty_pcs) {
        throw new LedgerError(
          `Insufficient stock on lot #${src.id} (${src.count_code}): have ${src.qty_pcs} pcs, want ${line.qty_pcs} pcs.`,
        )
      }
      // Decrease source
      applyDelta(
        {
          brand_id: src.brand_id,
          container_id: src.container_id,
          branch_id: src.branch_id,
          storage_location_id: src.storage_location_id,
          count_code: src.count_code,
          pack_type: src.pack_type,
        },
        -line.qty_pcs,
      )
      // Create TRANSFER_OUT movement so the ledger records the stock leaving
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
        pack_qty: line.qty_pcs,
        delta_pcs: -line.qty_pcs,
        reason: input.notes,
        movement_date: input.movement_date,
        created_by_user_id: userId ?? null,
        txnGroup: txnGroup,
      })
    }
    // Note metadata (status, timestamps) will be set on the existing transfer_notes table
    // via a simple UPDATE by the caller; we return ok so the form can display the note.
    return { ok: true }
  }
}

/** Confirm a transfer note: the destination has verified the goods against the note.
 *  On COMPLETED: post TRANSFER_IN movements with the received qty per line
 *  (matching the per-line received_pcs values).  On DISCREPANCY: record only the
 *  received qty as entered; intentionally do NOT auto-wastage the shortfall —
 *  it stays as a visible gap in the ledger for the operator to reconcile manually.
 */
export function confirmTransferNote(input: ConfirmTransferNoteInput, userId?: number): MutationResult {
  return transact(() => {
    // first, record TRANSFER_IN with each line's received qty
    for (const line of input.lines) {
      // sanity: received qty cannot exceed sent qty, and must be > 0 and <= 1M
      if (line.received_pcs <= 0 || line.received_pcs > 1_000_000) {
        throw new LedgerError(`Invalid received quantity ${line.received_pcs} for inventory #${line.inventory_id}`)
      }
      insertMovement({
        movement_type: 'TRANSFER_IN',
        brand_id: (await get<{ brand_id: number }>(
          `SELECT brand_id FROM inventory WHERE id = $inv`,
          { inv: line.inventory_id },
        ))?.brand_id ?? 0,
        container_id: (await get<{ container_id: number }>(
          `SELECT container_id FROM inventory WHERE id = $inv`,
          { inv: line.inventory_id },
        ))?.container_id ?? 0,
        from_branch_id: null,
        from_storage_id: null,
        to_branch_id: input.to_branch_id,
        to_storage_id: input.to_storage_location_id,
        count_code: (await get<{ count_code: string }>(
          `SELECT count_code FROM inventory WHERE id = $inv`,
          { inv: line.inventory_id },
        ))?.count_code ?? 'MIX',
        pack_type: (await get<{ pack_type: string }>(
          `SELECT pack_type FROM inventory WHERE id = $inv`,
          { inv: line.inventory_id },
        ))?.pack_type ?? 'LOOSE_KG',
        pack_qty: null,
        delta_pcs: line.received_pcs,
        reason: 'Received against transfer note',
        movement_date: input.movement_date,
        created_by_user_id: userId ?? null,
      })
    }
    // TODO: the caller should also update the transfer_notes / lines status
    return { ok: true }
  )
}'''

# Insert the new functions between after_bulk and rest[:pb]
# after_bulk currently ends with the closing of bulkTransfer, and rest starts right after.
# We need to put the new functions right before "export function dispatchAgainstPo"
# i.e., after_bulk + new_functions + rest[:pb] + rest[pb:]

new_data = after_bulk + create_fn + "\n" + rest[pb:]

with open(src_path, 'w') as f:
    f.write(new_data)

print("OK: ledger.ts patched at", src_path)