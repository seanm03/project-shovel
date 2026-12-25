# Project Shovel

A small, unofficial, browser-only toolkit for working with a CSV export of your
own film list. It contains two static pages:

* **Random Movie Picker** - choose one to ten films at random from a single CSV
  file, with optional year and title filters.
* **Group Watchlist Picker** - upload two to ten CSV files with labels and see
  which films appear in at least a chosen number of them.

Project Shovel is an independent, unofficial project inspired by Toolboxd. It
is not affiliated with, endorsed by, or sponsored by Toolboxd, its author, or
Letterboxd Limited. Users supply their own Letterboxd export CSV files.

The dark-first "Midnight Watchlist" interface takes high-level cinematic
design-language inspiration from watchlist tools such as Letterboxd and
Toolboxd, without reusing any code, CSS, markup, copy, logos, wordmarks, icons,
art, screenshots, stills, posters, fonts, or trade dress. The Project Shovel
mark, hero art, and deterministic typographic poster placeholders are original.

## Privacy

Files are read in your browser and processed in memory by a Rust core compiled
to WebAssembly. Nothing is uploaded, stored, or sent to any third party. There
are no accounts, no database, no analytics, and no third-party scripts. Fonts
and visual assets are self-hosted from the same origin, so the site makes no
third-party font, CDN, or image requests.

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

The optional Axum API adapter (`crates/api`) is un-deployed and opt-in. It is
never required for normal development, and when enabled it is consumed
same-origin only so the strict CSP stays intact. See
[docs/http-mode.md](docs/http-mode.md) for the supported topology and
configuration.

## License

Project code and original design assets are MIT - see `LICENSE` and `NOTICE`.
See `docs/provenance.md` for the clean-room record and design-language
boundaries.

Bundled fonts (Archivo Variable, DM Sans Variable, and JetBrains Mono Variable)
are separate works licensed under the SIL Open Font License 1.1 (OFL-1.1).
Attribution ships at `web/public/licenses/FONTS.txt` and the full license text
at `web/public/licenses/OFL-1.1.txt` (served under `<base>/licenses/`).
