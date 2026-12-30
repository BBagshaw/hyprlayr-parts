#!/usr/bin/env node
/* global console, process */
/**
 * Builds the standalone CERN KiCad library package in `./public/cern/`.
 *
 * Groups symbols per `.kicad_sym` library and footprints per `.pretty` directory,
 * splitting any JSON output that would exceed 16 MiB so every file stays safely
 * under Cloudflare Workers' 25 MiB per-file limit and well under 20,000 total files.
 *
 * Usage:
 *   node scripts/build-cern.mjs --src <path-to-cern-kicad-libs> --out ./public/cern
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const MAX_CHUNK_BYTES = 16 * 1024 * 1024 // 16 MiB safety margin under Cloudflare's 25 MiB limit

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--src' && argv[i + 1]) args.src = argv[++i]
    else if (argv[i] === '--out' && argv[i + 1]) args.out = argv[++i]
  }
  return args
}

function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function cleanText(value) {
  if (value === null || value === undefined) return undefined
  const s = String(value).trim()
  if (!s || s.toLowerCase() === 'none' || s === '~') return undefined
  return s
}

function normalizeCernStatus(raw) {
  const s = cleanText(raw)?.toLowerCase()
  if (!s) return 'active'
  if (s === 'obsolete' || s === 'discontinued' || s === 'end of life') return 'obsolete'
  if (
    s.includes('not recommended') ||
    s.includes('nor recommended') ||
    s.includes('not preferred') ||
    s.includes('not for new designs')
  ) {
    return 'not_recommended'
  }
  if (s.includes('sourcing difficulty')) return 'sourcing_difficulty'
  if (s === 'preliminary') return 'preliminary'
  if (s === 'preferred' || s === 'recommended') return 'preferred'
  return 'active'
}

function isPublicDatasheetUrl(raw) {
  const s = cleanText(raw)
  return s && /^https?:\/\//i.test(s) ? s : undefined
}

const SPEC_COLUMNS = [
  ['Tolerance', 'tolerance'],
  ['Power', 'power'],
  ['Voltage', 'voltage'],
  ['TC', 'tc'],
  ['Family', 'family'],
  ['Device', 'device'],
  ['SCEM', 'scem'],
]

function normalizeRow(tableName, row) {
  const partNumber = cleanText(row['Part Number']) ?? cleanText(row['Part Number Nocolon']) ?? ''
  const key = cleanText(row['Part Number Nocolon']) ?? partNumber
  const statusRaw = cleanText(row.Status)
  const status = normalizeCernStatus(row.Status)
  const statusComment = cleanText(row['Status Comment'])
  const manufacturer = cleanText(row.Manufacturer)
  const manufacturerPartNumber = cleanText(row['Manufacturer Part Number'])
  const description = cleanText(row['Part Description']) ?? cleanText(row.Comment)
  const value = cleanText(row.Value) ?? cleanText(row.Comment)
  const pkg = cleanText(row.PackageDescription) ?? cleanText(row.Case)
  const pinRaw = cleanText(row['Pin Count'])
  const pinNum = pinRaw !== undefined ? Number(pinRaw) : NaN
  const pinCount = Number.isFinite(pinNum) && pinNum >= 0 ? Math.round(pinNum) : undefined
  const smdRaw = cleanText(row.SMD)?.toLowerCase()
  const smd = smdRaw === 'yes' ? true : smdRaw === 'no' ? false : undefined
  const heightRaw = cleanText(row.ComponentHeight)
  const heightMatch = heightRaw ? /^([0-9]+(?:\.[0-9]+)?)\s*mm$/i.exec(heightRaw) : null
  const heightMm = heightMatch ? Number(heightMatch[1]) : undefined
  const symbolRef = cleanText(row.LibSymbol)
  const footprintRef = cleanText(row.LibFootprint)
  const updatedAt = cleanText(row.LatestRevisionDate)?.slice(0, 10)
  const datasheetUrl =
    isPublicDatasheetUrl(row.Datasheet) ??
    isPublicDatasheetUrl(row.ComponentLink1URL) ??
    isPublicDatasheetUrl(row.ComponentLink2URL)

  const specs = {}
  for (const [col, specKey] of SPEC_COLUMNS) {
    const val = cleanText(row[col])
    if (val) specs[specKey] = val
  }

  return {
    id: `cern:${slugify(tableName)}:${key}`,
    source: {
      library: 'cern',
      license: 'CERN-OHL-P-2.0',
      table: tableName,
      ...(updatedAt ? { updatedAt } : {}),
      pinoutChecked: false,
    },
    partNumber,
    ...(manufacturer ? { manufacturer } : {}),
    ...(manufacturerPartNumber ? { manufacturerPartNumber } : {}),
    ...(description ? { description } : {}),
    ...(value ? { value } : {}),
    ...(pkg ? { package: pkg } : {}),
    ...(pinCount !== undefined ? { pinCount } : {}),
    ...(smd !== undefined ? { smd } : {}),
    ...(heightMm !== undefined ? { heightMm } : {}),
    status,
    ...(statusRaw ? { statusRaw } : {}),
    ...(statusComment ? { statusComment } : {}),
    ...(symbolRef ? { symbolRef } : {}),
    ...(footprintRef ? { footprintRef } : {}),
    ...(datasheetUrl ? { datasheetUrl } : {}),
    specs,
  }
}

// --- S-expression parser ---
function parseSExpr(input) {
  const root = []
  const stack = [root]
  let i = 0
  const len = input.length
  while (i < len) {
    const ch = input[i]
    if (ch <= ' ') {
      i++
      continue
    }
    if (ch === '(') {
      const node = []
      stack[stack.length - 1].push(node)
      stack.push(node)
      i++
      continue
    }
    if (ch === ')') {
      if (stack.length > 1) stack.pop()
      i++
      continue
    }
    if (ch === '"') {
      i++
      let val = ''
      while (i < len) {
        const c = input[i]
        if (c === '\\' && i + 1 < len) {
          const n = input[i + 1]
          val += n === 'n' ? '\n' : n === 'r' ? '\r' : n === 't' ? '\t' : n
          i += 2
        } else if (c === '"') {
          i++
          break
        } else {
          val += c
          i++
        }
      }
      stack[stack.length - 1].push(val)
      continue
    }
    const start = i
    while (i < len && input[i] > ' ' && input[i] !== '(' && input[i] !== ')' && input[i] !== '"') {
      i++
    }
    stack[stack.length - 1].push(input.slice(start, i))
  }
  return root[0] ?? []
}

const children = (node, ...names) =>
  node.filter((c) => Array.isArray(c) && names.includes(String(c[0] ?? '')))
const firstChild = (node, name) => node.find((c) => Array.isArray(c) && c[0] === name)
const textAt = (node, idx = 1) => (typeof node?.[idx] === 'string' ? node[idx] : '')
const numAt = (node, idx = 1) => {
  const n = Number(textAt(node, idx))
  return Number.isFinite(n) ? n : 0
}
const hasFlag = (node, flag) => (node ? node.some((item, idx) => idx > 0 && item === flag) : false)
const yesNoAt = (node, idx = 1) => {
  const v = textAt(node, idx)
  return v === 'yes' ? true : v === 'no' ? false : undefined
}
const isHidden = (node) =>
  hasFlag(node, 'hide') || yesNoAt(firstChild(node, 'hide'), 1) === true

function parseUnitAndStyle(subName, parentName) {
  const prefix = `${parentName}_`
  const suffix = subName.startsWith(prefix) ? subName.slice(prefix.length) : subName
  const m = /^(\d+)_(\d+)$/.exec(suffix)
  return m ? { unit: Number(m[1]), bodyStyle: Number(m[2]) } : { unit: 0, bodyStyle: 0 }
}

function readSymbol(node) {
  const name = textAt(node, 1)
  const extendsName = textAt(firstChild(node, 'extends'), 1) || undefined
  const properties = {}
  for (const prop of children(node, 'property')) {
    const k = textAt(prop, 1)
    if (k) properties[k] = textAt(prop, 2)
  }
  const pins = []
  const graphics = []
  const readPin = (p, unit, bodyStyle) => {
    const at = firstChild(p, 'at')
    const pin = {
      number: textAt(firstChild(p, 'number'), 1),
      name: textAt(firstChild(p, 'name'), 1),
      type: textAt(p, 1) || 'unspecified',
      style: textAt(p, 2) || 'line',
      x: numAt(at, 1),
      y: numAt(at, 2),
      angle: numAt(at, 3),
      length: numAt(firstChild(p, 'length'), 1),
      unit,
      bodyStyle,
    }
    if (isHidden(p)) pin.hidden = true
    return pin
  }
  const readG = (g, unit, bodyStyle) => {
    const kind = textAt(g, 0)
    const stroke = firstChild(g, 'stroke')
    const sw = numAt(firstChild(stroke ?? [], 'width'), 1)
    if (kind === 'rectangle') {
      const s = firstChild(g, 'start')
      const e = firstChild(g, 'end')
      return {
        kind: 'rectangle',
        start: { x: numAt(s, 1), y: numAt(s, 2) },
        end: { x: numAt(e, 1), y: numAt(e, 2) },
        strokeWidth: sw,
        unit,
        bodyStyle,
      }
    }
    if (kind === 'polyline') {
      const pts = firstChild(g, 'pts')
      return {
        kind: 'polyline',
        points: pts ? children(pts, 'xy').map((xy) => ({ x: numAt(xy, 1), y: numAt(xy, 2) })) : [],
        strokeWidth: sw,
        unit,
        bodyStyle,
      }
    }
    if (kind === 'circle') {
      const c = firstChild(g, 'center')
      return {
        kind: 'circle',
        center: { x: numAt(c, 1), y: numAt(c, 2) },
        radius: numAt(firstChild(g, 'radius'), 1),
        strokeWidth: sw,
        unit,
        bodyStyle,
      }
    }
    if (kind === 'arc') {
      const s = firstChild(g, 'start')
      const m = firstChild(g, 'mid')
      const e = firstChild(g, 'end')
      return {
        kind: 'arc',
        start: { x: numAt(s, 1), y: numAt(s, 2) },
        mid: { x: numAt(m, 1), y: numAt(m, 2) },
        end: { x: numAt(e, 1), y: numAt(e, 2) },
        strokeWidth: sw,
        unit,
        bodyStyle,
      }
    }
    return undefined
  }
  for (const p of children(node, 'pin')) pins.push(readPin(p, 0, 0))
  for (const g of children(node, 'rectangle', 'polyline', 'circle', 'arc')) {
    const item = readG(g, 0, 0)
    if (item) graphics.push(item)
  }
  for (const sub of children(node, 'symbol')) {
    const { unit, bodyStyle } = parseUnitAndStyle(textAt(sub, 1), name)
    for (const p of children(sub, 'pin')) pins.push(readPin(p, unit, bodyStyle))
    for (const g of children(sub, 'rectangle', 'polyline', 'circle', 'arc')) {
      const item = readG(g, unit, bodyStyle)
      if (item) graphics.push(item)
    }
  }
  return {
    name,
    ...(extendsName ? { extends: extendsName } : {}),
    properties,
    ...(properties.Reference ? { reference: properties.Reference } : {}),
    ...(properties.Value ? { value: properties.Value } : {}),
    ...(properties.Footprint ? { footprint: properties.Footprint } : {}),
    pins,
    graphics,
    source: { format: 'kicad_sym', library: 'cern', license: 'CERN-OHL-P-2.0' },
  }
}

function readFootprint(input) {
  const root = parseSExpr(input)
  const name = textAt(root, 1)
  const pads = children(root, 'pad').map((p) => {
    const at = firstChild(p, 'at')
    const size = firstChild(p, 'size')
    const layersNode = firstChild(p, 'layers')
    const rr = firstChild(p, 'roundrect_rratio')
    const dNode = firstChild(p, 'drill')
    const angle = at && at.length > 3 ? numAt(at, 3) : 0
    const pad = {
      number: textAt(p, 1),
      type: textAt(p, 2) || 'smd',
      shape: textAt(p, 3) || 'rect',
      x: numAt(at, 1),
      y: numAt(at, 2),
      ...(angle ? { angle } : {}),
      w: numAt(size, 1),
      h: numAt(size, 2),
      layers: layersNode ? layersNode.slice(1).filter((s) => typeof s === 'string') : [],
      ...(rr ? { roundrectRatio: numAt(rr, 1) } : {}),
    }
    if (dNode) {
      const isOval = dNode[1] === 'oval'
      const w = isOval ? numAt(dNode, 2) : numAt(dNode, 1)
      const h = isOval ? numAt(dNode, 3) || w : w
      pad.drill = { oval: isOval, w, h }
    }
    return pad
  })
  const pts = []
  for (const g of children(root, 'fp_line', 'fp_rect')) {
    const layer = textAt(firstChild(g, 'layer'), 1)
    if (layer !== 'F.CrtYd' && layer !== 'B.CrtYd') continue
    const s = firstChild(g, 'start')
    const e = firstChild(g, 'end')
    pts.push({ x: numAt(s, 1), y: numAt(s, 2) }, { x: numAt(e, 1), y: numAt(e, 2) })
  }
  let courtyard
  if (pts.length > 0) {
    courtyard = {
      minX: Math.min(...pts.map((p) => p.x)),
      minY: Math.min(...pts.map((p) => p.y)),
      maxX: Math.max(...pts.map((p) => p.x)),
      maxY: Math.max(...pts.map((p) => p.y)),
    }
  }
  const description = textAt(firstChild(root, 'descr'), 1) || undefined
  return {
    name,
    layer: textAt(firstChild(root, 'layer'), 1) || 'F.Cu',
    ...(description ? { description } : {}),
    pads,
    ...(courtyard ? { courtyard } : {}),
    source: { format: 'kicad_mod', library: 'cern', license: 'CERN-OHL-P-2.0' },
  }
}

/** Writes entries as one JSON file if <= MAX_CHUNK_BYTES, else splits into numbered shards + index. */
function writeChunkedMap(outDir, relPrefix, slug, entriesMap) {
  const fullJson = JSON.stringify(entriesMap)
  const keys = Object.keys(entriesMap)
  if (Buffer.byteLength(fullJson, 'utf8') <= MAX_CHUNK_BYTES) {
    const rel = `${relPrefix}/${slug}.json`
    fs.writeFileSync(path.join(outDir, rel), fullJson)
    return { count: keys.length, files: [rel] }
  }
  const files = []
  const shardMap = {}
  let chunk = {}
  let chunkBytes = 2
  let idx = 0
  const flush = () => {
    if (Object.keys(chunk).length === 0) return
    const rel = `${relPrefix}/${slug}-${idx}.json`
    fs.writeFileSync(path.join(outDir, rel), JSON.stringify(chunk))
    files.push(rel)
    chunk = {}
    chunkBytes = 2
    idx++
  }
  for (const key of keys) {
    const entryJson = JSON.stringify(key) + ':' + JSON.stringify(entriesMap[key])
    const addBytes = Buffer.byteLength(entryJson, 'utf8') + 1
    if (chunkBytes + addBytes > MAX_CHUNK_BYTES && Object.keys(chunk).length > 0) {
      flush()
    }
    chunk[key] = entriesMap[key]
    shardMap[key] = idx
    chunkBytes += addBytes
  }
  flush()
  const indexRel = `${relPrefix}/${slug}.index.json`
  fs.writeFileSync(path.join(outDir, indexRel), JSON.stringify({ files, shardMap }))
  return { count: keys.length, files, indexFile: indexRel }
}

const { src, out } = parseArgs(process.argv.slice(2))
if (!src || !out) {
  console.error('Usage: node scripts/build-cern.mjs --src <cern-kicad-libs> --out <output-dir>')
  process.exit(1)
}

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(path.join(out, 'tables'), { recursive: true })
fs.mkdirSync(path.join(out, 'symbols'), { recursive: true })
fs.mkdirSync(path.join(out, 'footprints'), { recursive: true })

// 1. SQLite catalog tables
const db = new DatabaseSync(path.join(src, 'CERN.sqlite'), { readOnly: true })
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
  .all()
  .map((r) => r.name)

const statusCounts = {
  preferred: 0,
  active: 0,
  not_recommended: 0,
  obsolete: 0,
  sourcing_difficulty: 0,
  preliminary: 0,
}
const manifestTables = []
let totalParts = 0
for (const tableName of tables) {
  const rows = db.prepare(`SELECT * FROM "${tableName.replace(/"/g, '""')}"`).all()
  const parts = rows.map((row) => normalizeRow(tableName, row))
  let obsoleteCount = 0
  let notRecommendedCount = 0
  for (const part of parts) {
    statusCounts[part.status]++
    if (part.status === 'obsolete') obsoleteCount++
    if (part.status === 'not_recommended') notRecommendedCount++
  }
  totalParts += parts.length
  const slug = slugify(tableName)
  const rel = `tables/${slug}.json`
  fs.writeFileSync(path.join(out, rel), JSON.stringify(parts))
  manifestTables.push({
    name: tableName,
    slug,
    file: rel,
    count: parts.length,
    obsoleteCount,
    notRecommendedCount,
  })
}
db.close()

// 2. Symbol libraries (1 file per .kicad_sym, chunked if > 16 MiB)
const symDir = path.join(src, 'SchLib')
const symbolLibs = {}
let totalSymbols = 0
for (const file of fs.readdirSync(symDir).filter((f) => f.endsWith('.kicad_sym')).sort()) {
  const libName = file.slice(0, -'.kicad_sym'.length)
  const slug = slugify(libName)
  const root = parseSExpr(fs.readFileSync(path.join(symDir, file), 'utf8'))
  const map = {}
  for (const symNode of children(root, 'symbol')) {
    const sym = readSymbol(symNode)
    map[sym.name] = sym
  }
  totalSymbols += Object.keys(map).length
  symbolLibs[libName] = writeChunkedMap(out, 'symbols', slug, map)
}

// 3. Footprint libraries (1 file per .pretty dir, chunked if > 16 MiB)
const fpDir = path.join(src, 'PcbLib')
const footprintLibs = {}
let totalFootprints = 0
for (const dir of fs.readdirSync(fpDir).filter((f) => f.endsWith('.pretty')).sort()) {
  const libName = dir.slice(0, -'.pretty'.length)
  const slug = slugify(libName)
  const fullDir = path.join(fpDir, dir)
  const map = {}
  for (const modFile of fs.readdirSync(fullDir).filter((f) => f.endsWith('.kicad_mod')).sort()) {
    const fp = readFootprint(fs.readFileSync(path.join(fullDir, modFile), 'utf8'))
    map[fp.name] = fp
  }
  totalFootprints += Object.keys(map).length
  footprintLibs[libName] = writeChunkedMap(out, 'footprints', slug, map)
}

const generatedAt = new Date().toISOString()
const manifest = {
  library: 'cern',
  license: 'CERN-OHL-P-2.0',
  sourceUrl: 'https://gitlab.com/ohwr/cern-kicad-libs',
  generatedAt,
  totalParts,
  totalSymbols,
  totalFootprints,
  statusCounts,
  tables: manifestTables,
  symbols: symbolLibs,
  footprints: footprintLibs,
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(manifest, null, 2) + '\n')

// 4. License & Notice
const repoRoot = path.dirname(path.dirname(out))
fs.copyFileSync(path.join(src, 'LICENSE'), path.join(repoRoot, 'LICENSE'))
fs.mkdirSync(path.join(repoRoot, 'LICENSES'), { recursive: true })
fs.copyFileSync(
  path.join(src, 'LICENSES', 'CERN-OHL-P-2.0.txt'),
  path.join(repoRoot, 'LICENSES', 'CERN-OHL-P-2.0.txt'),
)
fs.writeFileSync(
  path.join(repoRoot, 'NOTICE.md'),
  `# Notice — CERN KiCad Libraries (converted package)

- **Source:** https://gitlab.com/ohwr/cern-kicad-libs
- **License:** \`CERN-OHL-P-2.0\` (see \`LICENSE\` and \`LICENSES/CERN-OHL-P-2.0.txt\`)
- **Converted on:** ${generatedAt.slice(0, 10)}
- **Contents:** ${totalParts} catalog rows (${manifestTables.length} tables), ${totalSymbols} symbols (${Object.keys(symbolLibs).length} libraries), ${totalFootprints} footprints (${Object.keys(footprintLibs).length} libraries).

## Changes made
- Converted \`CERN.sqlite\` into per-table JSON chunks under \`public/cern/tables/\` for lazy loading.
- Normalized lifecycle \`Status\` values into \`preferred\`, \`active\`, \`not_recommended\`, \`obsolete\`, \`sourcing_difficulty\`, and \`preliminary\`.
- Removed internal CERN datasheet paths (\`\${CERN_DATASHEET_DIR}\` and \`\\\\cern.ch\\...\`), keeping only public \`http(s)://\` links.
- Converted \`SchLib/*.kicad_sym\` and \`PcbLib/*.pretty/*.kicad_mod\` into compact per-library JSON files (splitting any file exceeding 16 MiB into numbered shards with an accompanying \`.index.json\` lookup map).
- Marked every catalog entry with \`source.pinoutChecked: false\` until verified against its datasheet.
`,
)

console.log(
  `Built CERN package: ${totalParts} parts, ${totalSymbols} symbols, ${totalFootprints} footprints -> ${out}`,
)
