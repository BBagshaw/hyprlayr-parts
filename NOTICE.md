# Notice — CERN KiCad Libraries (converted package)

- **Source:** https://gitlab.com/ohwr/cern-kicad-libs
- **License:** `CERN-OHL-P-2.0` (see `LICENSE` and `LICENSES/CERN-OHL-P-2.0.txt`)
- **Converted on:** 2026-12-30
- **Contents:** 24586 catalog rows (55 tables), 8605 symbols (29 libraries), 9497 footprints (59 libraries).

## Changes made
- Converted `CERN.sqlite` into per-table JSON chunks under `public/cern/tables/` for lazy loading.
- Normalized lifecycle `Status` values into `preferred`, `active`, `not_recommended`, `obsolete`, `sourcing_difficulty`, and `preliminary`.
- Removed internal CERN datasheet paths (`${CERN_DATASHEET_DIR}` and `\\cern.ch\...`), keeping only public `http(s)://` links.
- Converted `SchLib/*.kicad_sym` and `PcbLib/*.pretty/*.kicad_mod` into compact per-library JSON files (splitting any file exceeding 16 MiB into numbered shards with an accompanying `.index.json` lookup map).
- Marked every catalog entry with `source.pinoutChecked: false` until verified against its datasheet.
