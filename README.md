# Project Shovel

A small, unofficial, browser-only toolkit for working with a CSV export of your
own film list. It contains two static pages:

* **Random Movie Picker** - choose one to ten films at random from a single CSV
  file, with optional year filters. Your latest uploaded watchlist is saved
  locally in this browser so it reopens on your next visit (upload a newer
  export to replace it, or choose Remove file to delete it). TMDB posters,
  director, optional tagline, optional synopsis, and runtime/genre filters are
  available in the default build when you enter your own TMDB API Read Access
  Token (memory-only unless you opt in to remember it on this device for up to
  6 months), or in opt-in HTTP mode when an operator enables the server-side
  metadata service. Runtime/Genres candidate lookup results are saved locally
  per watchlist for up to 6 months so updated exports can reuse them (Clear
  saved metadata or the Clear key option deletes them).
* **Group Watchlist Picker** - upload two to ten CSV files with labels and see
  which films appear in at least a chosen number of them, with optional year
  filters and, for matched shared films, the same optional TMDB posters,
  director, tagline, synopsis, runtime, and genres. Runtime and genre filters
  run in your browser over the metadata already loaded for matched films and
  make no new TMDb requests; aspect-ratio and release-availability filters are
  not included and remain tabled for a possible future phase.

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
processed by a Rust core compiled to WebAssembly. Uploaded CSV files are never
sent to Project Shovel or any server. There are no accounts, no database, no
analytics, and no third-party scripts. The only browser storage is local to this
site (never synced or sent anywhere): the Random Movie Picker keeps your latest
watchlist so it reopens next visit until you upload a newer export or choose
Remove file, keeps Runtime/Genres candidate lookup results per watchlist for at
most 6 months (up to 10 watchlists; Clear saved metadata or the Clear key option
deletes them), and only if you opt in, the Group and Random pickers keep your
TMDB token together with a TMDb request count for at most 6 months. Fonts and visual
assets are self-hosted from the same origin. Without a TMDB token the default
site makes no external requests at all, and CSV-only picking and export remain
fully usable.

### Optional TMDB metadata (BYOK on default GitHub Pages)

TMDB posters, director, optional tagline, optional synopsis, and Runtime/Genres
filters are optional. In the default GitHub Pages/WASM build they work only
after you paste your own TMDB **API Read Access Token** into the Random Movie
Picker or Group Watchlist Picker password field. To get one, sign in at
themoviedb.org, open
Account settings → API, agree to the TMDB terms, apply for a developer key
(choose personal/non-commercial use), and copy the API Read Access Token (the
v3 API Key is rejected); see
[themoviedb.org/settings/api](https://www.themoviedb.org/settings/api).

* **Your token stays in page memory by default.** It is never logged,
  rendered, exported, or placed in a URL, and is sent only to
  `https://api.themoviedb.org` as an `Authorization: Bearer` header (never an
  `api_key` query parameter). Tick **Remember this token on this device** to opt
  in to saving it in this browser's local storage together with a count of
  TMDb requests made with it; the saved token expires after 6 months (an
  expired copy is deleted the next time this page opens), when you choose
  **Clear key**, or when you uncheck the box while it is active. The input clears on submit, and **Clear key** wipes the in-memory
  token, metadata state, saved copy, and request count. After a token is
  active, **Disable TMDB metadata for this session** drops metadata from the
  page and stops lookups without clearing the active token or its saved copy;
  untick it to resume. The full storage and
  transmission disclosure is available from the **?** button beside **Use TMDB
  token**. Project Shovel provides no TMDB credential; the token is tied to
  your own TMDB account and rate limit. Any script running on the page (for
  example through an XSS flaw) could read a token held in memory or browser
  storage while it is active, so use your own token and clear it when finished.
* **TMDb request counter and limit warning.** The key panel shows how many TMDb
  API requests have been made with the current token in this browser (counted
  per outbound configuration, search, retry-without-year, and details request)
  and warns when the recent request rate approaches TMDb's documented upper
  range of roughly 40 requests per second, or when a live response reports low
  remaining quota or HTTP 429. The counter is kept in memory for a session-only
  token and saved only with a remembered token; it is cleared with the token.
  TMDb does not publish a fixed request quota or remaining-quota header, so the
  warning reflects whichever `Retry-After` and optional rate-limit headers a
  response actually exposes rather than assuming a hard limit.
* **Automatic picked-film enrichment.** Once a token is accepted, picking 1-10
  films automatically sends only those picked titles and years directly from
  your browser to TMDb, then loads posters from the TMDB CDN
  (`https://image.tmdb.org`). Posters, director, non-empty taglines, and
  non-empty synopses (`overview`, trimmed and capped at 600 characters) render
  on matches; unmatched films, invalid posters, and failed image loads keep the
  deterministic typographic `FilmPoster`. The synopsis reuses the existing
  movie details response, so no extra TMDb request is made.
* **Lazy Runtime/Genres enrichment during Pick.** Runtime and genre controls stay
  disabled until a token is active, but changing them makes no TMDb request and
  never locks the controls. Pressing **Pick for me** lists CSV candidates locally
  after your CSV-native filters (such as year; the WASM candidate list covers
  every unique film up to the 10,000-row watchlist limit), then checks
  candidate titles and years directly against TMDb in random order and stops as
  soon as enough matching films are found for your requested sample count (with
  a small bounded prefetch when matches are sparse, at most 4 concurrent
  requests and a 4-second timeout each). Each Pick is limited to 400 unchecked
  candidate films, which can use up to about 1,200 TMDb requests (roughly 1–3
  requests per unchecked film); the filter disclosure and progress line state
  that forecast before and during checking. There is no 250-candidate BYOK
  gate: when the per-Pick limit is reached the UI keeps selections editable and
  offers **Retry**, which continues checking the remaining films because
  checked results (matched films plus unmatched, ambiguous, and year-mismatch
  markers; never errors or tokens) are cached for the watchlist and saved in
  this browser's local storage for up to 6 months, refreshed when that
  watchlist's cache is updated. **Roll again**, filter edits, another Pick, and
  an updated watchlist export reuse cached lookups without new requests. Up to
  10 watchlists are kept, with at most 2,000 checked films per watchlist and
  about 1.5 MB of serialized metadata in total; oldest entries and caches are
  evicted first. Rename your CSV to match the Letterboxd export filename
  (`letterboxd-<username>-YYYY-MM-DD-HH.MM.SS.csv`) to key a separate cache per
  Letterboxd username (the renamed-file confirmation still applies); plain
  `watchlist.csv` and other names share one cache. Choose **Clear saved
  metadata** on the Random page to delete all saved metadata caches, or tick
  **Also clear saved watchlist metadata when I choose Clear key** before
  **Clear key**. Loading a different watchlist clears only the in-memory cache;
  removing the file, clearing the token without that option, turning metadata
  off for the session, or leaving the page clears the in-memory copy while the
  saved cache remains until it expires or you clear it. Cancellation and retry
  remain available, and picks and export still work without metadata.
* **Group shared-film enrichment.** On the Group Watchlist Picker, a comparison
  with an active token - or an active token entered after comparing -
  automatically sends only the titles and years of matched shared films (up to
  250; above 250, no request is sent and the UI asks you to raise the threshold
  or use fewer watchlists) directly to TMDb. Posters, director, non-empty
  taglines, and non-empty synopses render on shared rows while thresholds,
  sorting, pagination, and the five-column CSV export columns stay unchanged.
  Each row's synopsis sits behind a native collapsed **Synopsis** disclosure
  so dense tables stay compact; expanding it adds no request. Monogram
  thresholds use the unfiltered match count, so applying filters never flips
  rows between posters and monograms.
  After enrichment, the Group page filters matched rows client-side by CSV year
  range/known-year and, when metadata is complete, by inclusive runtime range
  and selected genres (OR within genres, AND across categories); changing
  filters makes no new TMDb requests, missing metadata is excluded only while a
  constraint is active, runtime/genre controls stay disabled above the
  250-matched-film limit or until loading completes, and retained runtime/genre
  selections after a metadata error can be cleared with **Clear runtime and
  genre filters**. The CSV export reflects the filtered rows in the current sort
  order.
* **Local metadata cache and no logging.** Picked-film details (posters,
  director, tagline, synopsis) stay in memory for the current page and are
  cleared on file change or remove, Clear key, disabling metadata for the
  session, or unmount. Runtime/Genres candidate lookup results are saved in this
  browser's local storage under `project-shovel.watchlist-metadata.v1` for up
  to 6 months per watchlist as described above; errors, tokens, and watchlist
  CSV text are never saved in that record. There is no shared cache or
  database, and Project Shovel does not log your token, titles, years, or
  requests. The optional remembered token and its request count are removed
  after 6 months or by Clear key; the optional cached watchlist is local to this
  browser and is removed by Remove file. Direct requests and poster loads expose
  your IP address, token (in the header), and the queried titles/years or chosen
  poster to TMDb and its CDN. TMDb's privacy policy and API terms apply to that
  processing; caching TMDb content beyond six months is not permitted, and the
  local metadata cache expires after at most six months. See
  [docs/provenance.md](docs/provenance.md) and
  [web/public/licenses/TMDB.txt](web/public/licenses/TMDB.txt) for TMDB
  attribution and terms. BYOK does not move TMDB's commercial-use obligation to
  visitors: it remains with the deployment operator/developer, and any
  monetization (ads, sponsorships, donations, paid features, or app sales)
  requires a separate written TMDB agreement in advance or disabling TMDB
  metadata (including the BYOK key panels and HTTP `API_METADATA_ENABLED`). TMDB
  terms also prohibit derivatives, ML/AI use, sublicensing, and caching content
  beyond six months; this project keeps only the optional per-watchlist local
  metadata cache (six-month expiry, clearable on demand) and expires an
  optionally remembered token after 6 months.
* **Metadata kill switch.** Build with `VITE_METADATA_ENABLED=false` (also `0`,
  `off`, or `no`) to disable TMDB metadata at build time for both the BYOK and
  HTTP paths: the key panel, metadata controls, and metadata requests are
  skipped and the pages show a "TMDB metadata is currently unavailable." notice
  while picking, comparing, sorting, and CSV export keep working. HTTP mode also
  has the server-side `API_METADATA_ENABLED=false` switch.
* **Exact CSP.** All four pages allow connections only to the same origin and
  `https://api.themoviedb.org` (`connect-src 'self' https://api.themoviedb.org`)
  and images only from the same origin, `data:`, and
  `https://image.tmdb.org` (`img-src 'self' data: https://image.tmdb.org`). No
  wildcards, remote fonts, remote scripts, or other external origins are
  allowed.

### Opt-in HTTP modes (operator-run API)

* **HTTP core mode** (`VITE_CORE_MODE=http`, operator-run same-origin API):
  uploading sends the CSV file to the configured API for in-memory processing.
  See [docs/http-mode.md](docs/http-mode.md).
* **HTTP TMDB metadata** (same HTTP mode, only when the operator enables
  `API_METADATA_ENABLED` and configures a server-side TMDB credential): the
  UI uses the same automatic behavior, without a key panel. Picked films'
  titles/years are sent through the same-origin `POST /api/v1/metadata/enrich`
  to TMDb; Runtime/Genres enrich up to 250 candidates when you press Pick for me,
  and Group matches use the endpoint's bounded items mode. Group year and runtime/genre filters
  are applied client-side over the returned matched-film metadata with no API
  contract change and no extra requests. The browser holds no TMDB token in HTTP mode, and calls remain
  same-origin (the shipped CSP permits the extra TMDb API origin only for the
  default BYOK transport). Nothing is stored or logged and no shared cache is
  kept. See [docs/http-mode.md](docs/http-mode.md) for the endpoint contract,
  limits, configuration, and operator hardening.

## Repository layout

* `crates/core` - Rust core: CSV parsing, validation, canonical matching,
  filtering, sampling, overlap, and shared strict TMDb matching/metadata
  candidate selection. No `unsafe` code.
* `crates/wasm` - `wasm-bindgen` boundary that exposes the core as JSON,
  including additive metadata-aware count/pick, candidate listing, and TMDb
  matcher helpers used by the default BYOK transport.
* `crates/api` - optional, un-deployed Axum HTTP adapter for same-origin HTTP
  mode and the opt-in server-side TMDB metadata endpoint.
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

Tests never call the live TMDB API: Rust tests use mocked transports, and
Playwright metadata tests intercept and validate requests to
`https://api.themoviedb.org/**`, the same-origin `/api/v1/...` endpoints, and
`https://image.tmdb.org/**` with a fake test token and deterministic mock JSON.
No real TMDB token is needed for development or CI, and no real token may be
committed, logged, or placed in fixtures.

The optional Axum API adapter (`crates/api`) is un-deployed and opt-in. It is
never required for normal development, and when enabled it is consumed
same-origin only, making no direct TMDb browser calls. It also serves the
opt-in `POST /api/v1/metadata/enrich` endpoint, which stays disabled until the
operator sets `API_METADATA_ENABLED=true` and a server-side TMDB credential
(`TMDB_READ_ACCESS_TOKEN`, with `TMDB_API_KEY` as a fallback). HTTP mode uses
the same automatic metadata behavior without a key panel; the shipped CSP
allows `https://api.themoviedb.org` connections for the BYOK browser transport
and `https://image.tmdb.org` images, while HTTP mode itself still calls only
same-origin `/api/v1/...`. See [docs/http-mode.md](docs/http-mode.md) for the
supported topology, configuration, endpoint contract, and manual smoke steps.

## License

Project code and original design assets are MIT - see `LICENSE` and `NOTICE`.
See `docs/provenance.md` for the clean-room record and design-language
boundaries.

Bundled fonts (Archivo Variable, DM Sans Variable, and JetBrains Mono Variable)
are separate works licensed under the SIL Open Font License 1.1 (OFL-1.1).
Attribution ships at `web/public/licenses/FONTS.txt` and the full license text
at `web/public/licenses/OFL-1.1.txt` (served under `<base>/licenses/`).

TMDB attribution assets are also separate from the MIT license:
`web/public/assets/tmdb-logo.svg` is the unmodified official TMDB "Alt short
(blue)" SVG (SHA-256 `8e7b30f7...f6c`), and `web/public/licenses/TMDB.txt`
records the required notice, source, and terms. No TMDB data, metadata corpus, or poster images are
bundled; live TMDB lookups and poster loads happen only in the default BYOK
flow after a visitor supplies their own token (memory-only unless optionally
remembered on the device for up to 6 months), or in opt-in HTTP metadata mode
when an operator enables the server-side service. No project
TMDB credential is included, and TMDB and the TMDB logo are trademarks/service
marks of The Movie Database (TMDB), operated by TiVo Platform Technologies LLC.
