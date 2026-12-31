#!/usr/bin/env node
/**
 * Builds public/cern/search.json from public/cern/index.json and public/cern/tables/*.json.
 *
 * Each row is a compact tuple:
 *   [tableIndex, rowIndex, partNumber, manufacturer, mpnIfDifferent, value, package, status]
 *
 * This keeps all 24,586 CERN rows around ~0.35 MB gzipped so the first search does not wait
 * for all 55 table files to load.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const CERN_DIR = join(process.cwd(), 'public', 'cern')
const manifest = JSON.parse(readFileSync(join(CERN_DIR, 'index.json'), 'utf8'))

const tables = manifest.tables.map((t) => t.slug)
const rows = []

for (let tableIndex = 0; tableIndex < manifest.tables.length; tableIndex++) {
  const table = manifest.tables[tableIndex]
  const data = JSON.parse(readFileSync(join(CERN_DIR, table.file), 'utf8'))
  for (let rowIndex = 0; rowIndex < data.length; rowIndex++) {
    const r = data[rowIndex]
    const partNumber = r.partNumber || ''
    const mpn = r.manufacturerPartNumber || ''
    rows.push([
      tableIndex,
      rowIndex,
      partNumber,
      r.manufacturer || '',
      mpn === partNumber ? '' : mpn,
      r.value || '',
      r.package || '',
      r.status || 'active',
    ])
  }
}

const payload = JSON.stringify({ v: 1, tables, rows })
const outPath = join(CERN_DIR, 'search.json')
writeFileSync(outPath, payload, 'utf8')

const gzBytes = gzipSync(Buffer.from(payload, 'utf8'), { level: 9 }).length
console.log(
  `Wrote ${outPath}: ${rows.length} rows across ${tables.length} tables (${(payload.length / 1024 / 1024).toFixed(2)} MB raw, ${(gzBytes / 1024).toFixed(1)} KB gzip)`,
)
