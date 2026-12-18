// ============================================================================
// Branch / storage transfers:
//   • BULK: tick any number of lots (mixed brands, containers, counts, even
//     different source branches) and move them all to ONE destination in a
//     single transaction.
//   • HISTORY: shows every transfer — date, route, brand, container, count,
//     and quantity moved — so the operator can audit who moved what when.
// ============================================================================

import { useEffect, useMemo, useState } from 'react'
import { call, today } from '../lib/api'
import {
  Badge, Button, Card, EmptyState, Field, Input, Select, Table,
  useAsyncAction, useReload, useToast,
} from './ui'
import type { MasterData } from '../services/ledgerService'
import { storageForBranch } from '../services/ledgerService'
import { fmtPcs, parseCount, fmtDec, piecesTo4kgBoxes } from '../services/conversions'
import type { InventoryRow, TransferHistoryRow } from '../types/api'

export default function TransferForm({
  masters,
  onSaved,
}: {
  masters: MasterData
  onSaved: () => void
}) {
  const toast = useToast()
  const { busy, run } = useAsyncAction()
  const { data: inventory, refresh: refreshInv } = useReload<InventoryRow[]>(
    () => call(window.api.stock.inventory({ include_zero: false })),
  )
  const { data: history, refresh: refreshHistory } = useReload<TransferHistoryRow[]>(
    () => call(window.api.stock.transferHistory()),
  )

  // ---- source filters
  const [branchId, setBranchId] = useState<number | ''>('')
  const [brandId, setBrandId] = useState<number | ''>('')
  const [search, setSearch] = useState('')

  // ---- destination
  const [toBranch, setToBranch] = useState<number | ''>('')
  const [toStorage, setToStorage] = useState<number | ''>('')
  const [date, setDate] = useState(today())
  const [notes, setNotes] = useState('')

  // ---- multi-select lots: inventoryId -> qty string ('' = full balance)
  const [selected, setSelected] = useState<Map<number, string>>(new Map())

  const destStorages = useMemo(() => storageForBranch(masters, toBranch || null), [masters, toBranch])

  const rows = useMemo(() => {
    let list = inventory ?? []
    if (branchId) list = list.filter((r) => r.branch_id === branchId)
    if (brandId) list = list.filter((r) => r.brand_id === brandId)
    const q = search.trim().toLowerCase()
    if (q) {
      list = list.filter(
        (r) =>
          r.container_code?.toLowerCase().includes(q) ||
          (r.brand_name ?? '').toLowerCase().includes(q) ||
          r.count_code.toLowerCase().includes(q),
      )
    }
    return list
  }, [inventory, branchId, brandId, search])

  // Drop selections that no longer exist in the visible list
  useEffect(() => {
    setSelected((sel) => {
      const ids = new Set(rows.map((r) => r.id))
      let changed = false
      const next = new Map<number, string>()
      sel.forEach((qty, id) => {
        if (ids.has(id)) next.set(id, qty)
        else changed = true
      })
      return changed ? next : sel
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length])

  useEffect(() => {
    if (destStorages.length === 1) setToStorage(destStorages[0].id)
    else if (!destStorages.some((s) => s.id === toStorage)) setToStorage('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toBranch])

  function toggle(id: number, on: boolean) {
    setSelected((sel) => {
      const next = new Map(sel)
      if (on) {
        if (!next.has(id)) next.set(id, '')
      } else {
        next.delete(id)
      }
      return next
    })
  }

  function setQty(id: number, qty: string) {
    setSelected((sel) => {
      const next = new Map(sel)
      if (qty === '') next.set(id, '')
      else {
        const n = Math.round(parseInt(qty, 10) || 0)
        next.set(id, String(n))
      }
      return next
    })
  }

  // Unit per lot: numeric counts take 4kg boxes (1 box = count pcs, exact);
  // MIX rows have no count, so they are entered directly in pcs.
  const lotUnit = (r: InventoryRow): { label: string; per: number } => {
    const c = parseCount(r.count_code)
    return c ? { label: '4kg boxes', per: c } : { label: 'pcs', per: 1 }
  }
  const lotMax = (r: InventoryRow) => Math.floor(r.qty_pcs / lotUnit(r).per)

  // Resolve the effective pcs per selection ('' → full balance, capped)
  const entries = useMemo(() => {
    const out: Array<{ row: InventoryRow; pcs: number; valid: boolean }> = []
    for (const [id, qtyStr] of selected) {
      const row = (inventory ?? []).find((r) => r.id === id)
      if (!row) continue
      const per = lotUnit(row).per
      const pcs = qtyStr === '' ? row.qty_pcs : Math.round((parseInt(qtyStr, 10) || 0) * per)
      out.push({ row, pcs, valid: pcs > 0 && pcs <= row.qty_pcs })
    }
    return out
  }, [selected, inventory])

  const totalPcs = entries.reduce((s, e) => s + (e.pcs > 0 ? e.pcs : 0), 0)
  const anyInvalid = entries.some((e) => !e.valid)
  const canSubmit = entries.length > 0 && !anyInvalid && toBranch && toStorage

  async function submit() {
    if (!canSubmit) {
      toast('error', 'Select one or more lots, set quantities, and choose the destination.')
      return
    }
    await run(async () => {
      await call(
        window.api.stock.bulkTransfer({
          lines: entries.map((e) => ({ inventory_id: e.row.id, qty_pcs: e.pcs })),
          to_branch_id: toBranch as number,
          to_storage_location_id: toStorage as number,
          movement_date: date,
          notes: notes.trim() || null,
        }),
      )
      setSelected(new Map())
      setNotes('')
      refreshInv()
      refreshHistory()
      onSaved()
    }, `Transferred ${entries.length} lot(s), ${fmtPcs(totalPcs)} pcs → ${masters.branches.find((b) => b.id === toBranch)?.name ?? ''}.`)
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h2 className="text-lg font-bold text-avocado-950">Branch & Storage Transfers</h2>

      <Card
        title={
          <>
            Pick lots to transfer (any brands, containers, counts)
            <span className="ml-2 font-normal text-xs text-slate-500">
              Qty entered in 4 kg boxes for numeric counts · MIX in pcs
            </span>
          </>
        }
        actions={
          <>
            <Button variant="ghost" onClick={() => setSelected(new Map(rows.map((r) => [r.id, ''])))}>
              Select all visible
            </Button>
            <Button variant="ghost" onClick={() => setSelected(new Map())} disabled={!selected.size}>
              Clear
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Field label="From branch">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">All branches</option>
              {masters.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
              ))}
            </Select>
          </Field>
          <Field label="Brand">
            <Select value={brandId} onChange={(e) => setBrandId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">All brands</option>
              {masters.brands.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Search">
            <Input
              placeholder="container / brand / count…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </Field>
        </div>

        <div className="mt-3">
          {rows.length ? (
            <Table headers={['', 'Brand', 'Container', 'Count', 'Branch / Storage', 'Available', 'Move qty']}>
              {rows.map((r) => {
                const on = selected.has(r.id)
                const qtyVal = selected.get(r.id) ?? ''
                const unit = lotUnit(r)
                return (
                  <tr key={r.id} className={on ? 'bg-avocado-50' : 'hover:bg-slate-50'}>
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => toggle(r.id, e.target.checked)}
                        className="size-4 accent-avocado-600"
                      />
                    </td>
                    <td className="px-3 py-2">{r.brand_name}</td>
                    <td className="px-3 py-2 font-mono text-xs">{r.container_code}</td>
                    <td className="px-3 py-2">
                      {r.count_code === 'MIX' ? <Badge tone="amber">MIX</Badge> : r.count_code}
                    </td>
                    <td className="px-3 py-2 text-xs">{r.branch_code} · {r.storage_name}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {fmtPcs(r.qty_pcs)} pcs · {fmtDec(piecesTo4kgBoxes(r.qty_pcs, r.count_code))} bx
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="number"
                          min="1"
                          max={lotMax(r)}
                          placeholder={String(lotMax(r))}
                          value={on ? (qtyVal === '' ? '' : qtyVal) : ''}
                          disabled={!on}
                          onChange={(e) => setQty(r.id, e.target.value)}
                          className="w-24"
                        />
                        <span className="w-14 shrink-0 text-[11px] text-slate-500">{unit.label}</span>
                      </div>
                      {on && qtyVal !== '' && (
                        <div className="mt-1 text-[11px] text-slate-500">
                          = {fmtPcs(Math.round((parseInt(qtyVal, 10) || 0) * unit.per))} pcs
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </Table>
          ) : (
            <EmptyState message="No stock matches — record an import first, or widen the filters." />
          )}
        </div>
      </Card>

      {entries.length > 0 && (
        <Card title={`Transfer ${entries.length} lot(s) — ${fmtPcs(totalPcs)} pcs total`}>
          {anyInvalid && (
            <p className="mb-3 text-xs font-semibold text-red-600">
              One or more quantities are invalid (must be 1…available balance).
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <Field label="To branch" required>
              <Select value={toBranch} onChange={(e) => setToBranch(e.target.value ? Number(e.target.value) : '')}>
                <option value="">— select —</option>
                {masters.branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
                ))}
              </Select>
            </Field>
            <Field label="To storage" required>
              <Select value={toStorage} onChange={(e) => setToStorage(e.target.value ? Number(e.target.value) : '')} disabled={!toBranch}>
                <option value="">— select —</option>
                {destStorages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.type === 'COLD_STORAGE' ? '❄' : '🏬'}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Transfer date">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Notes" hint="Vehicle / LR no., etc.">
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="optional" />
            </Field>
          </div>

          <div className="mt-3 flex items-center justify-between">
            <div className="max-w-2xl text-xs text-slate-600">
              {entries.map((e) => (
                <div key={e.row.id}>
                  • {e.row.brand_name} · {e.row.container_code} · count {e.row.count_code} ·{' '}
                  {lotUnit(e.row).label !== 'pcs' && (
                    <b>{fmtPcs(Math.round(e.pcs / lotUnit(e.row).per))} {lotUnit(e.row).label}</b>
                  )}{' '}
                  <b>{fmtPcs(e.pcs)} pcs</b>
                </div>
              ))}
            </div>
            <Button onClick={submit} disabled={!canSubmit || busy}>
              {busy ? 'Saving…' : `Transfer ${entries.length} lot(s)`}
            </Button>
          </div>
        </Card>
      )}

      <Card title="Transfer history (what moved where & when)">
        {history?.length ? (
          <Table
            headers={[
              'Date',
              'Brand',
              'Container',
              'Count',
              'From',
              'To',
              'Qty moved',
              'Notes',
            ]}
          >
            {history.map((h) => (
              <tr key={h.id} className="hover:bg-slate-50">
                <td className="px-3 py-2 text-xs">{h.movement_date}</td>
                <td className="px-3 py-2">{h.brand_name}</td>
                <td className="px-3 py-2 font-mono text-xs">{h.container_code}</td>
                <td className="px-3 py-2">{h.count_code === 'MIX' ? <Badge tone="amber">MIX</Badge> : h.count_code}</td>
                <td className="px-3 py-2 text-xs">{h.from_branch} ({h.from_code})</td>
                <td className="px-3 py-2 text-xs">{h.to_branch ?? '—'}{h.to_storage ? ` · ${h.to_storage}` : ''}</td>
                <td className="px-3 py-2 font-semibold">{fmtPcs(h.qty_pcs ?? 0)} pcs</td>
                <td className="px-3 py-2 text-xs text-slate-500">{h.notes ?? '—'}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState message="No transfers recorded yet — pick lots above to make your first one." />
        )}
      </Card>
    </div>
  )
}
