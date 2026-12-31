# Notice — KiCad Official Libraries (converted package)

- **Symbols source:** https://gitlab.com/kicad/libraries/kicad-symbols
- **Footprints source:** https://gitlab.com/kicad/libraries/kicad-footprints
- **Credit:** KiCad Library Maintainers and Contributors
- **License:** `CC-BY-SA-4.0` with the KiCad library exception for electronic designs (see `LICENSE` and https://www.kicad.org/libraries/license/)
- **Converted on:** 2026-12-31
- **Contents:** 22,887 catalog rows, 22,951 symbols, 15,478 footprints (no 3D models bundled).

## License terms for this converted package
- This converted library collection remains under **Creative Commons CC-BY-SA 4.0**.
- You are free to copy and redistribute this library package, including from the hosted copy at `https://parts.hyprlayr.com/kicad/`.
- Electronic designs created using these parts are exempt from the share-alike requirement under KiCad's exception (see `LICENSE`).
- Provided without warranty of any kind.

## Changes made
- Converted `*.kicad_symdir/*.kicad_sym` and `*.pretty/*.kicad_mod` into per-library JSON files under `public/kicad/` for lazy loading (splitting any file exceeding 16 MiB into numbered shards with an accompanying `.index.json` lookup map).
- Resolved intra-library symbol inheritance (`extends`) so derived symbols carry pins, graphics, reference, footprint, description, and datasheet URL.
- Generated `tables/*.json`, `index.json`, and compact `search.json` (238.6 KB gzipped).
- Marked every catalog entry with `source.pinoutChecked: false` until verified against its manufacturer datasheet.
- Kept `manufacturerPartNumber` unset unless explicitly provided in the source symbol properties.
- Excluded 3D models (`kicad-packages3D`) from this package so no GPL 3D models are shipped without a per-model license audit.
