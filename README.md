# Project Shovel

A small, unofficial, browser-only toolkit for working with a CSV export of your
own film list. It contains two static pages:

* **Pick for me** - choose one or more films at random from a single CSV file,
  with optional year and title filters.
* **Find common films** - upload two to ten CSV files with labels and see which
  films appear in at least a chosen number of them.

Project Shovel is an independent, unofficial project inspired by Toolboxd. It
is not affiliated with, endorsed by, or sponsored by Toolboxd, its author, or
Letterboxd Limited. Users supply their own Letterboxd export CSV files.

## Privacy

Files are read in your browser and processed in memory by a Rust core compiled
to WebAssembly. Nothing is uploaded, stored, or sent to any third party. There
are no accounts, no database, no analytics, and no third-party scripts.

## Repository layout

* `crates/core` - Rust core: CSV parsing, validation, canonical matching,
  filtering, sampling, and overlap. No `unsafe` code.
* `crates/wasm` - `wasm-bindgen` boundary that exposes the core as JSON.
* `web/` - Svelte 5 + Vite static site (`/random/`, `/group/`, landing page).
* `fixtures/csv/` - synthetic CSV fixtures shared by Rust, Vitest, and
  Playwright tests.

## Development

Node.js/npm is used locally for the frontend in fake-adapter mode:

```powershell
npm --prefix web ci
npm --prefix web run typecheck
npm --prefix web test -- --run
$env:VITE_CORE_MODE = 'fake'; npm --prefix web run build
```

Rust and WebAssembly are compiled and tested only in GitHub Actions. Push a
branch, open a draft pull request, or run the `ci` workflow manually; the
`bootstrap-lockfile` workflow generates `Cargo.lock` whenever manifests change.

## License

MIT - see `LICENSE` and `NOTICE`. See `docs/provenance.md` for the clean-room
record.
