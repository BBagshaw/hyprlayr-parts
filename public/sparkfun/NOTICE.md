# Notice — SparkFun KiCad Libraries (converted package)

- **Source:** https://github.com/sparkfun/SparkFun-KiCad-Libraries
- **Credit:** SparkFun Electronics
- **License:** `CC-BY-4.0` (see `LICENSE` and https://creativecommons.org/licenses/by/4.0/legalcode)
- **Converted on:** 2026-12-31
- **Contents:** 790 catalog rows, 808 symbols, 644 footprints (no 3D models bundled).

## Changes made
- Converted `symbols/*.kicad_sym` and `footprints/*.pretty/*.kicad_mod` into per-library JSON files under `public/sparkfun/` for lazy loading.
- Resolved intra-library symbol inheritance (`extends`) so every derived symbol carries its pins, graphics, reference, footprint, description, and datasheet URL.
- Generated `tables/*.json`, `index.json`, and compact `search.json` (12.2 KB gzipped).
- Marked every catalog entry with `source.pinoutChecked: false` until verified against its manufacturer datasheet.
- Left `manufacturerPartNumber` unset unless explicitly provided by the source symbol properties.
- Excluded `3dmodels/` from this package.
