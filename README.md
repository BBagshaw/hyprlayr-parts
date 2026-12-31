# hyprlayr-parts

Standalone static parts library package served for [Hyprlayr](https://github.com/BBagshaw/hyprlayr) at `https://parts.hyprlayr.com`.

## Bundled libraries

### CERN KiCad Libraries (`public/cern/`)
- **Source:** https://gitlab.com/ohwr/cern-kicad-libs
- **License:** `CERN-OHL-P-2.0` (see `LICENSE`, `LICENSES/CERN-OHL-P-2.0.txt`, and `NOTICE.md`)
- **Format:** Per-library JSON files for lazy loading in the browser, keeping total file count well below Cloudflare Workers' 20,000-file free limit and every single file below 25 MiB.
  - `public/cern/index.json` — manifest with table counts, lifecycle counts, and symbol/footprint shard maps.
  - `public/cern/search.json` — compact cross-category search index (410.6 KB gzipped).
  - `public/cern/tables/<slug>.json` — normalized part catalog rows per SQLite table (55 files).
  - `public/cern/symbols/<slug>.json` — parsed KiCad symbols grouped per `.kicad_sym` library (chunked automatically if any file exceeds 16 MiB).
  - `public/cern/footprints/<slug>.json` — parsed KiCad footprints grouped per `.pretty` library (chunked automatically if any file exceeds 16 MiB).

### SparkFun KiCad Libraries (`public/sparkfun/`)
- **Source:** https://github.com/sparkfun/SparkFun-KiCad-Libraries
- **License:** `CC-BY-4.0` (see `public/sparkfun/LICENSE` and `public/sparkfun/NOTICE.md`)
- **Contents:** 790 catalog rows, 808 symbols, 644 footprints, `search.json` (12.2 KB gzipped). No 3D models.

### KiCad Official Libraries (`public/kicad/`)
- **Sources:** https://gitlab.com/kicad/libraries/kicad-symbols and https://gitlab.com/kicad/libraries/kicad-footprints
- **License:** `CC-BY-SA-4.0` with the KiCad library exception for electronic designs (see `public/kicad/LICENSE` and `public/kicad/NOTICE.md`). Converted files remain under CC-BY-SA 4.0 and are freely copyable.
- **Contents:** 22,887 catalog rows, 22,951 symbols, 15,478 footprints, `search.json` (238.6 KB gzipped). No 3D models.

## Hosting on Cloudflare Workers (Free tier)

1. In the Cloudflare dashboard, open **Workers & Pages** → **Create application** → **GitHub** and select `BBagshaw/hyprlayr-parts`.
2. Name the Worker `hyprlayr-parts` (matching `wrangler.jsonc`).
3. Leave the build command empty (files are pre-built in `public/`) and set the deploy command to `npx wrangler deploy`.
4. Under **Settings** → **Build** → **Branch control**, disable preview builds so only `main` deploys.
5. In the app repository, the base URL is configured in a single place so it can move to R2 later.

## Notice

No warranty is provided for any library data. Every part is marked `source.pinoutChecked: false` until verified against its manufacturer datasheet.
