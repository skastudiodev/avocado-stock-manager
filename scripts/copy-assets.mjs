// Copies non-TS assets needed by the compiled Electron main process
// (schema.sql sits next to the compiled database.js in dist-electron).
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = join(root, 'electron', 'db', 'schema.sql')
const toDir = join(root, 'dist-electron', 'electron', 'db')
mkdirSync(toDir, { recursive: true })
copyFileSync(from, join(toDir, 'schema.sql'))
console.log('[copy-assets] electron/db/schema.sql -> dist-electron/electron/db/schema.sql')
