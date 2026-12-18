// ============================================================================
// Masters CRUD: brands, branches, storage locations, parties, count sizes,
// plus container browsing and duplicate-ID checks for the import form.
// ============================================================================

import { all, get, run } from './database'
import type {
  Brand,
  Branch,
  Channel,
  Container,
  CountSize,
  MasterInput,
  Party,
  StorageLocation,
} from '../../src/types/inventory'
import { isValidCountCode } from '../../src/services/conversions'
import { LedgerError } from './ledger'

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

export function listBrands(): Brand[] {
  return all<Brand>(
    `SELECT b.*,
            (SELECT COUNT(*) FROM containers c WHERE c.brand_id = b.id) AS container_count
       FROM brands b ORDER BY b.name`,
  )
}

export function upsertBrand(input: MasterInput): Brand {
  const name = (input.name ?? '').trim()
  if (!name) throw new LedgerError('Brand name is required.')
  if (input.id) {
    run(`UPDATE brands SET name = $name WHERE id = $id`, { id: input.id, name })
  } else {
    const dup = get<{ id: number }>(`SELECT id FROM brands WHERE name = $name COLLATE NOCASE`, { name })
    if (dup) throw new LedgerError(`Brand "${name}" already exists.`)
    const res = run(`INSERT INTO brands (name) VALUES ($name)`, { name })
    input.id = Number(res.lastInsertRowid)
  }
  return get<Brand>(`SELECT * FROM brands WHERE id = $id`, { id: input.id })!
}

export function deleteBrand(id: number): void {
  const used = get<{ n: number }>(`SELECT COUNT(*) AS n FROM containers WHERE brand_id = $id`, { id })
  if (used && used.n > 0) throw new LedgerError('Brand has containers and cannot be deleted.')
  run(`DELETE FROM brands WHERE id = $id`, { id })
}

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

export function listBranches(): Branch[] {
  return all<Branch>(`SELECT * FROM branches ORDER BY code`)
}

export function upsertBranch(input: MasterInput): Branch {
  const name = (input.name ?? '').trim()
  const code = (input.code ?? '').trim().toUpperCase()
  if (!name || !code) throw new LedgerError('Branch name and code are required.')
  if (input.id) {
    run(`UPDATE branches SET name = $name, code = $code WHERE id = $id`, { id: input.id, name, code })
  } else {
    const dup = get<{ id: number }>(`SELECT id FROM branches WHERE code = $code OR name = $name COLLATE NOCASE`, { code, name })
    if (dup) throw new LedgerError('A branch with that name or code already exists.')
    const res = run(`INSERT INTO branches (name, code) VALUES ($name, $code)`, { name, code })
    input.id = Number(res.lastInsertRowid)
  }
  return get<Branch>(`SELECT * FROM branches WHERE id = $id`, { id: input.id })!
}

export function deleteBranch(id: number): void {
  const used = get<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM inventory WHERE branch_id = $id AND qty_pcs > 0)
          + (SELECT COUNT(*) FROM storage_locations WHERE branch_id = $id) AS n`,
    { id },
  )
  if (used && used.n > 0) throw new LedgerError('Branch has stock or storage locations; remove those first.')
  run(`DELETE FROM branches WHERE id = $id`, { id })
}

// ---------------------------------------------------------------------------
// Storage locations
// ---------------------------------------------------------------------------

export function listStorageLocations(branchId?: number | null): StorageLocation[] {
  if (branchId) {
    return all<StorageLocation>(
      `SELECT * FROM storage_locations WHERE branch_id = $b ORDER BY name`,
      { b: branchId },
    )
  }
  return all<StorageLocation>(
    `SELECT sl.*, br.name AS branch_name FROM storage_locations sl
      JOIN branches br ON br.id = sl.branch_id ORDER BY br.code, sl.name`,
  )
}

export function upsertStorageLocation(input: MasterInput & { branch_id: number }): StorageLocation {
  const name = (input.name ?? '').trim()
  if (!name) throw new LedgerError('Storage location name is required.')
  if (!input.branch_id) throw new LedgerError('Select a branch first.')
  const type = input.type ?? 'WAREHOUSE'
  if (input.id) {
    run(
      `UPDATE storage_locations SET name = $name, type = $type, branch_id = $branch WHERE id = $id`,
      { id: input.id, name, type, branch: input.branch_id },
    )
  } else {
    const res = run(
      `INSERT INTO storage_locations (branch_id, name, type) VALUES ($branch, $name, $type)`,
      { branch: input.branch_id, name, type },
    )
    input.id = Number(res.lastInsertRowid)
  }
  return get<StorageLocation>(`SELECT * FROM storage_locations WHERE id = $id`, { id: input.id })!
}

export function deleteStorageLocation(id: number): void {
  const used = get<{ n: number }>(`SELECT COUNT(*) AS n FROM inventory WHERE storage_location_id = $id AND qty_pcs > 0`, { id })
  if (used && used.n > 0) throw new LedgerError('Storage location still holds stock.')
  run(`DELETE FROM storage_locations WHERE id = $id`, { id })
}

// ---------------------------------------------------------------------------
// Parties
// ---------------------------------------------------------------------------

export function listParties(): Party[] {
  return all<Party>(
    `SELECT p.*, db.name AS default_branch_name, lb.name AS last_branch_name
       FROM parties p
       LEFT JOIN branches db ON db.id = p.default_branch_id
       LEFT JOIN branches lb ON lb.id = p.last_branch_id
      ORDER BY p.name`,
  )
}

export function upsertParty(input: MasterInput & { default_branch_id?: number | null }): Party {
  const name = (input.name ?? '').trim()
  const channel = input.channel as Channel | undefined
  if (!name) throw new LedgerError('Party name is required.')
  if (!channel) throw new LedgerError('Party channel (MT / GT / 2 No.) is required.')
  if (input.id) {
    run(
      `UPDATE parties SET name = $name, channel = $channel, default_branch_id = $default
        WHERE id = $id`,
      { id: input.id, name, channel, default: input.default_branch_id ?? null },
    )
  } else {
    const dup = get<{ id: number }>(`SELECT id FROM parties WHERE name = $name COLLATE NOCASE`, { name })
    if (dup) throw new LedgerError(`Party "${name}" already exists.`)
    const res = run(
      `INSERT INTO parties (name, channel, default_branch_id) VALUES ($name, $channel, $default)`,
      { name, channel, default: input.default_branch_id ?? null },
    )
    input.id = Number(res.lastInsertRowid)
  }
  return get<Party>(`SELECT * FROM parties WHERE id = $id`, { id: input.id })!
}

export function deleteParty(id: number): void {
  const used = get<{ n: number }>(`SELECT COUNT(*) AS n FROM stock_movements WHERE party_id = $id`, { id })
  if (used && used.n > 0) throw new LedgerError('Party has transaction history and cannot be deleted.')
  run(`DELETE FROM parties WHERE id = $id`, { id })
}

/**
 * Branch auto-detection for a party: default branch, else the branch from
 * their most recent sale/PO. Also returns the last storage location hint.
 */
export function partyBranchHint(partyId: number): {
  branch_id: number | null
  storage_location_id: number | null
  source: 'default' | 'recent' | null
} {
  const party = get<{ default_branch_id: number | null }>(
    `SELECT default_branch_id FROM parties WHERE id = $id`,
    { id: partyId },
  )
  if (party?.default_branch_id) {
    const last = get<{ storage_location_id: number | null }>(
      `SELECT from_storage_id AS storage_location_id FROM stock_movements
        WHERE party_id = $p AND from_branch_id = $b AND from_storage_id IS NOT NULL
        ORDER BY movement_date DESC, id DESC LIMIT 1`,
      { p: partyId, b: party.default_branch_id },
    )
    return { branch_id: party.default_branch_id, storage_location_id: last?.storage_location_id ?? null, source: 'default' }
  }
  const recent = get<{ branch_id: number; storage_location_id: number | null }>(
    `SELECT from_branch_id AS branch_id, from_storage_id AS storage_location_id
       FROM stock_movements
      WHERE party_id = $p AND from_branch_id IS NOT NULL
      ORDER BY movement_date DESC, id DESC LIMIT 1`,
    { p: partyId },
  )
  if (recent?.branch_id) {
    return { branch_id: recent.branch_id, storage_location_id: recent.storage_location_id ?? null, source: 'recent' }
  }
  return { branch_id: null, storage_location_id: null, source: null }
}

/**
 * Every branch where a party "lives": their default branch, the last branch
 * they transacted from, every branch with their past sale/dispatch movements,
 * plus any branch currently holding stock in a storage they used. Used to
 * filter the branch dropdown when the party is selected.
 */
export function partyBranches(partyId: number): number[] {
  const ids = new Set<number>()
  const party = get<{ default_branch_id: number | null; last_branch_id: number | null }>(
    `SELECT default_branch_id, last_branch_id FROM parties WHERE id = $id`,
    { id: partyId },
  )
  if (party?.default_branch_id) ids.add(party.default_branch_id)
  if (party?.last_branch_id) ids.add(party.last_branch_id)
  const recent = all<{ branch_id: number }>(
    `SELECT DISTINCT from_branch_id AS branch_id
       FROM stock_movements
      WHERE party_id = $p AND from_branch_id IS NOT NULL`,
    { p: partyId },
  )
  for (const r of recent) ids.add(r.branch_id)
  return [...ids]
}

// ---------------------------------------------------------------------------
// Count sizes
// ---------------------------------------------------------------------------

export function listCountSizes(): CountSize[] {
  return all<CountSize>(`SELECT * FROM count_sizes ORDER BY sort_order, code`)
}

export function addCountSize(code: string): CountSize {
  const c = code.trim().toUpperCase()
  if (!isValidCountCode(c)) throw new LedgerError('Count must be a number between 1 and 999 (or MIX).')
  const dup = get<{ code: string }>(`SELECT code FROM count_sizes WHERE code = $c`, { c })
  if (dup) throw new LedgerError(`Count "${c}" already exists.`)
  run(`INSERT INTO count_sizes (code, is_mix, sort_order) VALUES ($c, 0, $c_int)`, { c, c_int: parseInt(c, 10) })
  return get<CountSize>(`SELECT * FROM count_sizes WHERE code = $c`, { c })!
}

export function removeCountSize(code: string): void {
  if (code === 'MIX') throw new LedgerError('MIX cannot be removed.')
  const used = get<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM inventory WHERE count_code = $c) +
            (SELECT COUNT(*) FROM stock_movements WHERE count_code = $c) AS n`,
    { c: code },
  )
  if (used && used.n > 0) throw new LedgerError('Count size is in use and cannot be removed.')
  run(`DELETE FROM count_sizes WHERE code = $c`, { c: code })
}

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

export function listContainers(): Container[] {
  return all<Container>(
    `SELECT c.*, b.name AS brand_name,
            (SELECT IFNULL(SUM(i.qty_pcs),0) FROM inventory i WHERE i.container_id = c.id) AS stock_pcs
       FROM containers c JOIN brands b ON b.id = c.brand_id
      ORDER BY c.arrival_date DESC, c.container_code`,
  )
}

/** Duplicate-ID check used live in the import form. */
export function containerCodeStatus(code: string): {
  exists: boolean
  same_brand?: boolean
  brand_name?: string
  arrival_date?: string
  stock_pcs?: number
} {
  const c = get<{ id: number; brand_name: string; arrival_date: string; stock_pcs: number }>(
    `SELECT ct.id, b.name AS brand_name, ct.arrival_date,
            (SELECT IFNULL(SUM(i.qty_pcs),0) FROM inventory i WHERE i.container_id = ct.id) AS stock_pcs
       FROM containers ct JOIN brands b ON b.id = ct.brand_id
      WHERE ct.container_code = $code COLLATE NOCASE`,
    { code: code.trim() },
  )
  if (!c) return { exists: false }
  return { exists: true, same_brand: true, brand_name: c.brand_name, arrival_date: c.arrival_date, stock_pcs: c.stock_pcs }
}
