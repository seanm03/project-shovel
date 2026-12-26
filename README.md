# Project Shovel

A small, unofficial, browser-only toolkit for working with a CSV export of your
own film list. It contains two static pages:

* **Random Movie Picker** - choose one to ten films at random from a single CSV
  file, with optional year filters and, only when opt-in HTTP metadata is
  enabled, runtime and genre filters plus optional TMDB posters, director, and
  tagline for the picked films.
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

The default static build runs entirely in your browser: files are read and
processed in memory by a Rust core compiled to WebAssembly. Nothing is
uploaded, stored, or sent to any third party. There are no accounts, no
database, no analytics, and no third-party scripts. Fonts and visual assets are
self-hosted from the same origin, so the default site makes no third-party
font, CDN, or image requests.

Two capabilities are explicit opt-ins and are inactive by default:

* **HTTP core mode** (`VITE_CORE_MODE=http`, operator-run same-origin API):
  uploading sends the CSV file to the configured API for in-memory processing.
  See [docs/http-mode.md](docs/http-mode.md).
* **TMDB metadata** (HTTP mode only, when the operator enables
  `API_METADATA_ENABLED` and configures a server-side TMDB credential): two
  separate per-session opt-ins.
  * The *results opt-in* sends only the titles and years of the 1-10 picked
    films through the same-origin API to TMDB and loads poster images from the
    TMDB CDN (`https://image.tmdb.org`) after you opt in.
  * The *filter opt-in* applies CSV-native filters (such as year) first, then
    sends those candidate titles and years (up to the configured cap, default
    250) through the same-origin API to TMDB so runtime and genre filters can
    be applied.
  * Metadata calls stay same-origin (`connect-src 'self'` is unchanged); the
    browser never holds a TMDB token. Nothing is stored or logged and no
    shared cache is kept: the browser metadata map lives only in memory and is
    cleared when the file changes or is removed. Poster image loads expose your
    IP address and the selected poster to TMDB's CDN. See
    [docs/provenance.md](docs/provenance.md) and
    [web/public/licenses/TMDB.txt](web/public/licenses/TMDB.txt) for TMDB
    attribution and terms.

## Repository layout

* `crates/core` - Rust core: CSV parsing, validation, canonical matching,
  filtering, sampling, and overlap. No `unsafe` code.
* `crates/wasm` - `wasm-bindgen` boundary that exposes the core as JSON.
* `crates/api` - optional, un-deployed Axum HTTP adapter for same-origin HTTP
  mode and the opt-in TMDB metadata endpoint.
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

Tests never call the live TMDB API: Rust API tests use a mocked transport and
Playwright metadata tests intercept same-origin `/api/v1/...` and
`https://image.tmdb.org` requests. No TMDB token is needed for development or
CI.

The optional Axum API adapter (`crates/api`) is un-deployed and opt-in. It is
never required for normal development, and when enabled it is consumed
same-origin only so `connect-src 'self'` stays intact. It also serves the
opt-in `POST /api/v1/metadata/enrich` endpoint, which stays disabled until the
operator sets `API_METADATA_ENABLED=true` and a server-side TMDB credential
(`TMDB_READ_ACCESS_TOKEN`, with `TMDB_API_KEY` as a fallback). See
[docs/http-mode.md](docs/http-mode.md) for the supported topology,
configuration, endpoint contract, and manual smoke steps.

## License

Project code and original design assets are MIT - see `LICENSE` and `NOTICE`.
See `docs/provenance.md` for the clean-room record and design-language
boundaries.

Bundled fonts (Archivo Variable, DM Sans Variable, and JetBrains Mono Variable)
are separate works licensed under the SIL Open Font License 1.1 (OFL-1.1).
Attribution ships at `web/public/licenses/FONTS.txt` and the full license text
at `web/public/licenses/OFL-1.1.txt` (served under `<base>/licenses/`).

TMDB attribution assets are also separate from the MIT license:
`web/public/assets/tmdb-logo.svg` is the unmodified official TMDB "Primary
short (blue)" SVG, and `web/public/licenses/TMDB.txt` records the required
notice, source, and terms. No TMDB data or poster images are bundled; TMDB
lookups and poster loads happen only in the opt-in HTTP metadata mode, and
TMDB and the TMDB logo are trademarks/service marks of The Movie Database
(TMDB), operated by TiVo Platform Technologies LLC.
