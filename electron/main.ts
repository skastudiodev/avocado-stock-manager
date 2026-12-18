// ============================================================================
// Electron main process entry.
//  - Opens SQLite under userData (or ./.smoke for headless smoke tests)
//  - Registers IPC handlers
//  - Loads the Vite dev server (dev) or dist/index.html (production)
// ============================================================================

import { app, BrowserWindow, shell } from 'electron'
import path from 'path'
import { openDatabase, closeDatabase, getDbFilePath } from './db/database'
import { registerIpcHandlers } from './ipc'

const SMOKE = process.env.SMOKE === '1'

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#f3faf0',
    title: 'Abacate Avocado Stock Manager',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload needs require('electron') only; still fine
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  // Open external links in the system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    void mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(() => {
  openDatabase(app.getPath('userData'), { forceLocal: SMOKE })
  registerIpcHandlers()

  if (SMOKE) {
    // Headless smoke test: exercise the DB layer, print a summary, exit.
    runSmoke()
    return
  }

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  closeDatabase()
  if (process.platform !== 'darwin') app.quit()
})

// ---------------------------------------------------------------------------
// Smoke test — validates schema + full business loop without a GUI.
// ---------------------------------------------------------------------------

function runSmoke(): void {
  try {
    // Lazy requires so the modules load after DB open.
    const ledger = require('./db/ledger') as typeof import('./db/ledger')
    const masters = require('./db/masters') as typeof import('./db/masters')

    console.log('[smoke] db at', getDbFilePath())
    const brands = masters.listBrands()
    const branches = masters.listBranches()
    console.log('[smoke] seeds OK:', brands.length, 'brands (expect 0),', branches.length, 'branches')
    if (brands.find((b) => b.name === 'Macadore')) throw new Error('Macadore seed should be gone')
    if (brands.length !== 0) throw new Error('brands table should start empty')

    const mum = branches.find((b) => b.code === 'MUM')!
    const del = branches.find((b) => b.code === 'DEL')!
    masters.upsertStorageLocation({ branch_id: del.id, name: 'Delhi Cold Store', type: 'COLD_STORAGE' })
    const mumStorage = masters.listStorageLocations(mum.id)
    const delStorage = masters.listStorageLocations(del.id)
    if (!mumStorage.length || !delStorage.length) throw new Error('storage seed missing')
    // Brands are operator-entered (no seed data) — create one for the test.
    const testBrand = masters.upsertBrand({ name: 'Smoke Test Brand' })

    // 1. Import a container: 100 boxes of count 20 → 2,000 pcs
    const imp = ledger.recordImport({
      brand_id: testBrand.id,
      container_code: 'SMOKE-CONT-0001',
      arrival_date: '2026-12-01',
      notes: 'smoke',
      branch_id: mum.id,
      storage_location_id: mumStorage[0].id,
      lines: [{ count_code: '20', pack_type: 'BOX_4KG', pack_qty: 100, loose_kg: null, pcs: 2000 }],
    })
    console.log('[smoke] import OK', JSON.stringify(imp))

    // 2. Bulk transfer: TWO lots (count 20 + a MIX lot) → Delhi in one txn
    const inv = ledger.listInventory({ branch_id: mum.id })
    const src20 = inv.find((r) => r.count_code === '20')!
    // create a MIX lot in Mumbai first (as if from an MT return)
    const bulk = ledger.recordBulkTransfer({
      lines: [
        { inventory_id: src20.id, qty_pcs: 500 },
        { inventory_id: src20.id, qty_pcs: 0 }, // zero line must be ignored safely
      ],
      to_branch_id: del.id,
      to_storage_location_id: delStorage[0].id,
      movement_date: '2026-12-02',
      notes: 'smoke bulk',
    })
    if (!bulk.moved_lines || bulk.moved_lines !== 1) throw new Error('bulk transfer should move 1 non-zero line')
    const hist = ledger.transferHistory()
    if (!hist.length || !hist[0].to_branch || hist[0].qty_pcs !== 500) {
      throw new Error('transfer history missing route/qty: ' + JSON.stringify(hist[0]))
    }
    console.log('[smoke] bulk transfer OK, history:', hist[0].from_branch, '→', hist[0].to_branch, '|', hist[0].qty_pcs, 'pcs of', hist[0].brand_name, '/', hist[0].count_code)

    // 3. MT PO dispatch 400 pcs from Delhi, GRN: 300 received / 50 QC / 50 returned → MIX
    const delInv = ledger.listInventory({ branch_id: del.id })
    const delRow = delInv.find((r) => r.count_code === '20')!
    const party = masters.upsertParty({ name: 'Smoke MT Chain', channel: 'MT', default_branch_id: del.id })
    const disp = ledger.dispatchAgainstPo({
      po_number: 'SMOKE-PO-1', party_id: party.id,
      inventory_id: delRow.id, qty_pcs: 400, movement_date: '2026-12-03',
    })
    if (!disp.po_id) throw new Error('dispatch did not return po_id')
    ledger.recordPoReceipt({
      po_id: disp.po_id, received_pcs: 300, qc_loss_pcs: 50, returned_pcs: 50,
      movement_date: '2026-12-05',
    })
    const mixRow = ledger.listInventory({ branch_id: del.id }).find((r) => r.count_code === 'MIX')
    console.log('[smoke] PO+GRN OK, MIX back in stock:', mixRow?.qty_pcs, 'pcs')
    if (mixRow?.qty_pcs !== 50) throw new Error('MIX return did not land 50 pcs')

    // 3b. MULTI-LOT PO dispatch: 2 lots (Mumbai count-20 + Delhi MIX) into ONE PO
    const mumLots = ledger.listInventory({ branch_id: mum.id })
    const mumCount20 = mumLots.find((r) => r.count_code === '20')!
    const delMix = ledger.listInventory({ branch_id: del.id }).find((r) => r.count_code === 'MIX')!
    const disp2 = ledger.dispatchAgainstPo({
      po_number: 'SMOKE-PO-2', party_id: party.id,
      lines: [
        { inventory_id: mumCount20.id, qty_pcs: 300 },
        { inventory_id: delMix.id, qty_pcs: 50 },
      ],
      movement_date: '2026-12-07',
    })
    if (!disp2.po_id) throw new Error('multi-lot dispatch did not return po_id')
    const poLines = ledger.listPoLines(disp2.po_id)
    if (poLines.length !== 2) throw new Error('expected 2 PO lines, got ' + poLines.length)
    const po2 = ledger.listPurchaseOrders().find((p) => p.po_number === 'SMOKE-PO-2')!
    if (po2.dispatched_pcs !== 350) throw new Error('PO header should total 350 pcs, got ' + po2.dispatched_pcs)
    ledger.recordPoReceipt({ po_id: disp2.po_id, received_pcs: 350, qc_loss_pcs: 0, returned_pcs: 0, movement_date: '2026-12-09' })
    console.log('[smoke] multi-lot PO OK:', poLines.map((l) => `${l.container_code}/${l.count_code} x${l.dispatched_pcs}`).join(' + '))

    // 4. GT sale 200 pcs from Mumbai + wastage 100 pcs
    const mumRow2 = ledger.listInventory({ branch_id: mum.id }).find((r) => r.count_code === '20')!
    const gtParty = masters.upsertParty({ name: 'Smoke GT Dealer', channel: 'GT', default_branch_id: mum.id })
    ledger.recordSale({ inventory_id: mumRow2.id, qty_pcs: 200, party_id: gtParty.id, movement_date: '2026-12-06', notes: null })
    const mumRow3 = ledger.listInventory({ branch_id: mum.id }).find((r) => r.count_code === '20')!
    ledger.recordWastage({ inventory_id: mumRow3.id, qty_pcs: 100, reason: 'RIPENING', movement_date: '2026-12-06', notes: null })
    console.log('[smoke] sale + wastage OK')

    // 5. Reconciliation: ledger sum must equal inventory balances
    const rec = ledger.runReconcile()
    console.log('[smoke] reconcile:', rec.ok ? 'BALANCED' : JSON.stringify(rec.mismatches))
    if (!rec.ok) throw new Error('Ledger/inventory mismatch')

    const dash = ledger.dashboard({})
    console.log('[smoke] totals:', JSON.stringify(dash.totals))

    console.log('[smoke] ALL OK ✔')
    closeDatabase()
    app.exit(0)
  } catch (err) {
    console.error('[smoke] FAILED:', err)
    closeDatabase()
    app.exit(1)
  }
}
