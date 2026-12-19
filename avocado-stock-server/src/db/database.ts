// ============================================================================
// Database bootstrap: opens the SQLite file, applies schema, exposes typed
// helpers used by the business-logic modules. Pure Node/TS (no Electron).
// ============================================================================

import path from 'path';
import fs from 'fs';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';

export type Db = Database.Database;

let db: Db | null = null;
let dbFilePath = '';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Resolve the folder that holds the DB + backups. */
function resolveDataDir(dbPath: string): string {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDbFilePath(): string {
  return dbFilePath;
}

export function getDataDir(): string {
  return path.dirname(dbFilePath);
}

/**
 * Open (and if needed create) the database.
 * @param dbPath Full path to the SQLite file (from config)
 */
export function openDatabase(dbPath: string): Db {
  if (db) return db;

  dbFilePath = dbPath;
  const dir = resolveDataDir(dbPath);
  const schemaPath = path.join(__dirname, 'schema.sql');

  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  const schema = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schema);

  // Live migrations for databases created before new columns existed.
  // Idempotent: each ALTER runs only when the column is missing.
  const poCols = new Set(
    db.prepare(`PRAGMA table_info(mt_purchase_orders)`).all().map((c: any) => c.name),
  );
  if (!poCols.has('invoice_number')) {
    db.exec(`ALTER TABLE mt_purchase_orders ADD COLUMN invoice_number TEXT`);
  }

  const movCols = new Set(
    db.prepare(`PRAGMA table_info(stock_movements)`).all().map((c: any) => c.name),
  );
  if (!movCols.has('created_by_user_id')) {
    db.exec(`ALTER TABLE stock_movements ADD COLUMN created_by_user_id INTEGER REFERENCES users(id)`);
  }
  if (!movCols.has('invoice_number')) {
    db.exec(`ALTER TABLE stock_movements ADD COLUMN invoice_number TEXT`);
  }
  if (!movCols.has('txn_group')) {
    db.exec(`ALTER TABLE stock_movements ADD COLUMN txn_group TEXT`);
  }
  if (!movCols.has('voided_at')) {
    db.exec(`ALTER TABLE stock_movements ADD COLUMN voided_at TEXT`);
  }

  // One-time cleanup: 'Macadore' was wrongly seeded as an example brand in
  // earlier builds. Remove it from existing databases if unused.
  db.exec(
    `DELETE FROM brands
      WHERE name = 'Macadore'
        AND id NOT IN (SELECT DISTINCT brand_id FROM containers)`,
  );

  // One-time cleanup: earlier builds auto-seeded demo branches (MUM/DEL/BLR/HYD)
  // and their storage locations. These are operator data, not defaults, so we
  // strip them from existing databases. Each DELETE is guarded by NOT EXISTS so
  // anything real stock still references is left intact, and the whole block is
  // wrapped in try/catch so an FK surprise can never block server startup.
  try {
    const defaultBranchCodes = ['MUM', 'DEL', 'BLR', 'HYD'];
    const inList = defaultBranchCodes.map(() => '?').join(',');
    const params = defaultBranchCodes;

    // Drop demo storage locations first (child table), only when unused.
    db.prepare(
      `DELETE FROM storage_locations
        WHERE branch_id IN (SELECT id FROM branches WHERE code IN (${inList}))
          AND NOT EXISTS (SELECT 1 FROM inventory i WHERE i.storage_location_id = storage_locations.id)
          AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.from_storage_id = storage_locations.id OR m.to_storage_id = storage_locations.id)
          AND NOT EXISTS (SELECT 1 FROM mt_purchase_orders po WHERE po.storage_location_id = storage_locations.id)`,
    ).run(...params);

    // Drop demo branches, but only when nothing depends on them.
    db.prepare(
      `DELETE FROM branches
        WHERE code IN (${inList})
          AND NOT EXISTS (SELECT 1 FROM inventory i WHERE i.branch_id = branches.id)
          AND NOT EXISTS (
            SELECT 1 FROM stock_movements m
            WHERE m.from_branch_id = branches.id OR m.to_branch_id = branches.id
          )
          AND NOT EXISTS (SELECT 1 FROM mt_purchase_orders po WHERE po.branch_id = branches.id)`,
    ).run(...params);
  } catch (err) {
    // Never block startup on cleanup; log and continue.
    // eslint-disable-next-line no-console
    console.warn('[DB] demo branch/storage cleanup skipped:', (err as Error)?.message);
  }

  return db;
}

export function getDb(): Db {
  if (!db) throw new Error('Database not initialized — call openDatabase() first');
  return db;
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
  }
}

// ---------------------------------------------------------------------------
// Small typed helpers over better-sqlite3
// ---------------------------------------------------------------------------

export function all<T>(sql: string, params: Record<string, unknown> = {}): T[] {
  return getDb().prepare(sql).all(params) as T[];
}

export function get<T>(sql: string, params: Record<string, unknown> = {}): T | undefined {
  return getDb().prepare(sql).get(params) as T | undefined;
}

export function run(sql: string, params: Record<string, unknown> = {}): Database.RunResult {
  return getDb().prepare(sql).run(params);
}

/** Run fn inside an IMMEDIATE transaction (write lock up front). */
export function transact<T>(fn: () => T): T {
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    d.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      d.exec('ROLLBACK');
    } catch {
      /* rollback on a dead txn is a no-op for our purposes */
    }
    throw err;
  }
}

/** Escape LIKE wildcards in user search input. */
export function likeParam(term: string): string {
  const escaped = term.replace(/[%_]/g, (m) => '\\' + m);
  return `%${escaped}%`;
}