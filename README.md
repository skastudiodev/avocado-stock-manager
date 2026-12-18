# 🥑 Abacate Avocado Stock Manager

Windows desktop app (Electron + React + TypeScript + Tailwind + SQLite) for a single
Mumbai head-office operator managing imported avocados across branches, cold
storage/warehouse locations, Modern Trade PO/GRN/MIX returns, GT & 2 No. market
sales, and ripening/damage wastage. Full spec in [`Plan.md`](Plan.md).

## Business rules baked in

- **Base unit is always pieces (pcs).** `4 kg Box → pcs = boxes × count`,
  `10 kg Crate → pcs = crates × count × 2.5`, loose/MIX entered directly in pcs.
  Alternate-unit readouts (boxes/crates) shown everywhere.
- **Counts 10–38 + `MIX`**, configurable in Masters (1–999 custom counts).
- **Brand + unique Container ID** per shipment with a live duplicate-ID warning.
- **Every balance/movement** is keyed by
  `brand + container + branch + storage location + count + pack type`.
- **MT GRN reconciliation**: `received + QC loss + returned = dispatched` enforced;
  returned pcs re-enter the **same container/branch/storage under `MIX`**.
- **Auto-backup** (timestamped snapshot) before every transaction; latest 30 kept.
- **Reconciliation check** on the Backups tab proves Σ ledger movements = inventory.
- **Multi-facet dashboard filters** + one-click **.xlsx** export (SheetJS).

## Run it

```bash
npm install          # first time (fetches prebuilt better-sqlite3 for Electron)
npm run dev          # development: Vite + Electron with hot reload
```

Production build & Windows installer:

```bash
npm run build        # typecheck + vite bundle + tsc for electron main
npm run smoke        # headless end-to-end DB test (import→transfer→PO/GRN→sale→wastage→reconcile)
npm run dist         # electron-builder → release/…Setup….exe
```

> **Node 26 / npm 11 note:** npm 11 blocks lifecycle scripts by default. If
> `better-sqlite3` or `electron` binaries are missing after install, run:
> `npm install-scripts approve better-sqlite3 esbuild electron && npm rebuild && node node_modules/electron/install.js`

Data lives in `%APPDATA%/abacate-avocado-stock-manager/data/avocado-stock.db`
(backups in the sibling `backups/` folder). Smoke tests use `./.smoke`.

## Layout

```
electron/            main process: window, IPC, SQLite (schema, ledger, masters, backup)
src/
  components/        Dashboard, Import, Transfer, ModernTradeGrn, SalesWastage, Masters
  services/          conversions.ts (pcs math), ledgerService.ts, excelExport.ts
  types/             shared domain types + typed window.api bridge
```
