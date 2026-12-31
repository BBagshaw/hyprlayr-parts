#!/usr/bin/env node
/* global console, process */
/**
 * Builds standalone KiCad-format library packages (SparkFun, KiCad official, etc.)
 * into `./public/<library>/` matching the same lazy-loading schema as `./public/cern/`.
 *
 * Supports both:
 *   - flat `<lib>.kicad_sym` files (SparkFun)
 *   - directory `<lib>.kicad_symdir/*.kicad_sym` libraries (KiCad official v10)
 *
 * Excludes 3D models (avoids GPL model audits until separately reviewed).
 *
 * Usage:
 *   node scripts/build-kicad-package.mjs \
 *     --library sparkfun \
 *     --license "CC-BY-4.0" \
 *     --source-url "https://github.com/sparkfun/SparkFun-KiCad-Libraries" \
 *     --symbols <path-to-symbols-dir> \
 *     --footprints <path-to-footprints-dir> \
 *     --out ./public/sparkfun
 */
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const MAX_CHUNK_BYTES = 16 * 1024 * 1024 // 16 MiB safety margin under Cloudflare's 25 MiB limit

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    if (key.startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      args[key.slice(2)] = argv[++i]
    }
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

function isPublicDatasheetUrl(raw) {
  const s = cleanText(raw)
  return s && /^https?:\/\//i.test(s) ? s : undefined
}

function packageFromFootprintRef(fpRef) {
  const s = cleanText(fpRef)
  if (!s) return undefined
  const idx = s.indexOf(':')
  return idx >= 0 ? s.slice(idx + 1) : s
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

function readSymbol(node, library, license) {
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
    ...(properties.Description ? { description: properties.Description } : {}),
    ...(properties.Datasheet ? { datasheet: properties.Datasheet } : {}),
    pins,
    graphics,
    source: { format: 'kicad_sym', library, license },
  }
}

/** Resolves `extends` inheritance within a single symbol library map so placed parts get pins & graphics. */
function resolveSymbolInheritance(map) {
  const resolving = new Set()
  const resolve = (name) => {
    const sym = map[name]
    if (!sym || !sym.extends || resolving.has(name)) return sym
    const parent = map[sym.extends]
    if (!parent) return sym
    resolving.add(name)
    resolve(sym.extends)
    resolving.delete(name)
    if (sym.pins.length === 0 && parent.pins.length > 0) sym.pins = parent.pins
    if (sym.graphics.length === 0 && parent.graphics.length > 0) sym.graphics = parent.graphics
    if (!sym.reference && parent.reference) sym.reference = parent.reference
    if (!sym.footprint && parent.footprint) sym.footprint = parent.footprint
    if (!sym.description && parent.description) sym.description = parent.description
    if (!sym.datasheet && parent.datasheet) sym.datasheet = parent.datasheet
    return sym
  }
  for (const name of Object.keys(map)) resolve(name)
}

function readFootprint(input, library, license) {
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
    source: { format: 'kicad_mod', library, license },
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

function findManufacturer(props) {
  return (
    cleanText(props.Manufacturer) ??
    cleanText(props.MF) ??
    cleanText(props.MFR) ??
    cleanText(props.Maker)
  )
}

function findMpn(props) {
  return (
    cleanText(props.MPN) ??
    cleanText(props['Manufacturer Part Number']) ??
    cleanText(props.MFN) ??
    cleanText(props['Part Number'])
  )
}

const args = parseArgs(process.argv.slice(2))
const library = args.library
const license = args.license
const sourceUrl = args['source-url']
const symDir = args.symbols
const fpDir = args.footprints
const out = args.out

if (!library || !license || !sourceUrl || !symDir || !fpDir || !out) {
  console.error(
    'Usage: node scripts/build-kicad-package.mjs --library <id> --license <spdx> --source-url <url> --symbols <dir> --footprints <dir> --out <dir>',
  )
  process.exit(1)
}

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(path.join(out, 'tables'), { recursive: true })
fs.mkdirSync(path.join(out, 'symbols'), { recursive: true })
fs.mkdirSync(path.join(out, 'footprints'), { recursive: true })

// 1. Read symbols (supports flat .kicad_sym files AND .kicad_symdir directories)
const entries = fs.readdirSync(symDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
const symbolLibs = {}
const manifestTables = []
const searchTables = []
const searchRows = []
let totalSymbols = 0
let totalParts = 0

for (const ent of entries) {
  let libName
  let map = {}
  if (ent.isFile() && ent.name.endsWith('.kicad_sym')) {
    libName = ent.name.slice(0, -'.kicad_sym'.length)
    const root = parseSExpr(fs.readFileSync(path.join(symDir, ent.name), 'utf8'))
    for (const symNode of children(root, 'symbol')) {
      const sym = readSymbol(symNode, library, license)
      map[sym.name] = sym
    }
  } else if (ent.isDirectory() && ent.name.endsWith('.kicad_symdir')) {
    libName = ent.name.slice(0, -'.kicad_symdir'.length)
    const dirPath = path.join(symDir, ent.name)
    for (const f of fs.readdirSync(dirPath).filter((x) => x.endsWith('.kicad_sym')).sort()) {
      const root = parseSExpr(fs.readFileSync(path.join(dirPath, f), 'utf8'))
      for (const symNode of children(root, 'symbol')) {
        const sym = readSymbol(symNode, library, license)
        map[sym.name] = sym
      }
    }
  } else {
    continue
  }

  resolveSymbolInheritance(map)
  const slug = slugify(libName)
  const symNames = Object.keys(map).sort()
  totalSymbols += symNames.length
  symbolLibs[libName] = writeChunkedMap(out, 'symbols', slug, map)

  // Build catalog table rows for every symbol with at least 1 pin
  const tableParts = []
  const tableIndex = searchTables.length
  for (const symName of symNames) {
    const sym = map[symName]
    if (sym.pins.length === 0) continue
    const manufacturer = findManufacturer(sym.properties)
    const mpn = findMpn(sym.properties)
    const fpRef = cleanText(sym.footprint)
    const pkg = packageFromFootprintRef(fpRef)
    const datasheetUrl = isPublicDatasheetUrl(sym.datasheet)
    const uniquePins = new Set(sym.pins.map((p) => p.number).filter(Boolean)).size || sym.pins.length

    const row = {
      id: `${library}:${slug}:${symName}`,
      source: {
        library,
        license,
        table: libName,
        pinoutChecked: false,
      },
      partNumber: symName,
      ...(manufacturer ? { manufacturer } : {}),
      ...(mpn ? { manufacturerPartNumber: mpn } : {}),
      ...(sym.description ? { description: sym.description } : {}),
      value: cleanText(sym.value) ?? symName,
      ...(pkg ? { package: pkg } : {}),
      pinCount: uniquePins,
      status: 'active',
      symbolRef: `${libName}:${symName}`,
      ...(fpRef ? { footprintRef: fpRef } : {}),
      ...(datasheetUrl ? { datasheetUrl } : {}),
      specs: {},
    }
    const rowIndex = tableParts.length
    tableParts.push(row)
    searchRows.push([
      tableIndex,
      rowIndex,
      symName,
      manufacturer ?? '',
      mpn && mpn !== symName ? mpn : '',
      row.value ?? '',
      pkg ?? '',
      'active',
    ])
  }

  if (tableParts.length > 0) {
    const rel = `tables/${slug}.json`
    fs.writeFileSync(path.join(out, rel), JSON.stringify(tableParts))
    manifestTables.push({
      name: libName,
      slug,
      file: rel,
      count: tableParts.length,
      obsoleteCount: 0,
      notRecommendedCount: 0,
    })
    searchTables.push(slug)
    totalParts += tableParts.length
  }
}

// 2. Read footprints (.pretty directories)
const footprintLibs = {}
let totalFootprints = 0
for (const dir of fs.readdirSync(fpDir).filter((f) => f.endsWith('.pretty')).sort()) {
  const libName = dir.slice(0, -'.pretty'.length)
  const slug = slugify(libName)
  const fullDir = path.join(fpDir, dir)
  const map = {}
  for (const modFile of fs.readdirSync(fullDir).filter((f) => f.endsWith('.kicad_mod')).sort()) {
    const fp = readFootprint(fs.readFileSync(path.join(fullDir, modFile), 'utf8'), library, license)
    map[fp.name] = fp
  }
  totalFootprints += Object.keys(map).length
  footprintLibs[libName] = writeChunkedMap(out, 'footprints', slug, map)
}

// 3. Write search.json and index.json
const searchPayload = JSON.stringify({ v: 1, tables: searchTables, rows: searchRows })
fs.writeFileSync(path.join(out, 'search.json'), searchPayload, 'utf8')
const gzBytes = gzipSync(Buffer.from(searchPayload, 'utf8'), { level: 9 }).length

const generatedAt = new Date().toISOString()
const manifest = {
  library,
  license,
  sourceUrl,
  generatedAt,
  totalParts,
  totalSymbols,
  totalFootprints,
  statusCounts: {
    preferred: 0,
    active: totalParts,
    not_recommended: 0,
    obsolete: 0,
    sourcing_difficulty: 0,
    preliminary: 0,
  },
  tables: manifestTables,
  symbols: symbolLibs,
  footprints: footprintLibs,
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(manifest, null, 2) + '\n')

console.log(
  `Built ${library} package (${license}): ${totalParts} parts, ${totalSymbols} symbols, ${totalFootprints} footprints, search.json ${(gzBytes / 1024).toFixed(1)} KB gzip -> ${out}`,
)
