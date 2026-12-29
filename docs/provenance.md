# Provenance

Project Shovel is a clean-room implementation of both its code and its redesigned
"Midnight Watchlist" user interface. This record documents the public sources
inspected while deciding scope and the boundaries kept to preserve an
MIT-licensed codebase.

## Sources inspected

* `dtquandt/letterboxd-tools` - GPL-3.0-only (no "or later" grant, sole
  contributor). Inspected for public behavior parity only.
* `dtquandt/lbxd` - MIT. An API client; not used because this project never
  calls the Letterboxd API.
* The archived `letterboxd.tools` site - no license or terms found. Inspected
  for behavior notes only; no UI, CSS, JavaScript, or assets were reused.

## Design-language references

The redesigned interface takes high-level design-language inspiration from
cinematic watchlist tools such as Letterboxd and Toolboxd: dark surfaces,
poster-forward layout, and a film-focused editorial mood. That inspiration is
limited to visual conventions and does not copy any protected expression.

* No Letterboxd or Toolboxd code, CSS, markup, copy, logos, wordmarks, icons,
  posters, stills, screenshots, fonts, or trade dress are reused.
* The display names `Random Movie Picker` and `Group Watchlist Picker` are
  generic product descriptions. The brand remains `Project Shovel`.
* The Project Shovel mark, hero art, film-strip motifs, poster placeholders, and
  component styling are original work authored for this repository.
* The local reference screenshot at
  `.copilot-tracking/research/2026-12-24/toolboxd-ui-reference.png` stays under
  the gitignored `.copilot-tracking/` directory. It is never shipped, committed,
  or reused as an asset.

## What was not reused

* No source code, snippets, comments, or test data from either repository.
* No `film_data.p`, `user_data.p`, or `model.p` files.
* No UI markup, styles, scripts, logos, demo snapshots, design tokens, or
  component code from the archived site or from Letterboxd or Toolboxd.
* No real user watchlists, usernames, or Letterboxd demo data. All fixtures in
  `fixtures/csv/` are synthetic.

## TMDB metadata (default GitHub Pages BYOK + opt-in HTTP mode)

The local fake adapter remains CSV-only: no film metadata or poster images are
bundled or fetched. Displayed data stays limited to the CSV title and year, a
validated Letterboxd link, CSV-derived counts, the uploaded filename, and
user-entered participant labels. The typographic poster placeholders and
monograms remain original, generated locally from a finite decorative palette
whose hash uses only the visible title and year; palettes never represent
genre, rating, or metadata.

In the default static/WASM/GitHub Pages build, the Random Movie Picker and
Group Watchlist Picker offer optional bring-your-own-key (BYOK) TMDB metadata
(decision updated 2026-12-26 to supersede the earlier HTTP-mode-only restriction).
Without a visitor token, no film metadata or poster images are
fetched and no external requests are made.
The visitor supplies their own TMDB API Read Access Token, which lives only in
page memory by default (unless the visitor opts in to remember it on this device
for up to six months) and is never logged, rendered, or placed in URLs. It is sent
only as `Authorization: Bearer` directly from the browser to the exact
allowlisted `https://api.themoviedb.org/3/configuration`,
`/3/search/movie`, and `/3/movie/{id}` GET endpoints. A Cloudflare Worker proxy,
project-held TMDB credential, `VITE_METADATA_PROXY_URL`, and bundled corpus were
rejected. Opt-in HTTP mode keeps its same-origin operator-run API and
server-side credential and is unchanged in transport; the UI uses the same
automatic behavior without a key panel.

Both metadata paths share strict matching and bounded fields:

* **No bundled corpus.** No TMDB-derived index, dataset, corpus, or poster images
  are stored in, generated at build time for, or rehosted by this repository. No
  film metadata or poster images are taken from Toolboxd or Letterboxd. No new
  browser runtime dependency is added for BYOK; the transport is native `fetch`.
* **Live lookup only.** BYOK calls TMDb directly with the visitor's token;
  HTTP mode calls only the same-origin `POST /api/v1/metadata/enrich` and the
  operator-run API process calls TMDb. In BYOK, picks automatically send only
  the 1-10 picked titles/years; Runtime/Genres check candidate titles/years in
  random order when you press Pick for me and stop once enough matches are
  found (after CSV-native filters; each Pick checks at most 400 unchecked
  candidates, about 1,200 TMDb requests at most, and Retry continues from
  cached results, with no 250-candidate BYOK gate), keeping checked lookups in
  memory for the loaded watchlist and saving the Random page's checked
  candidate results locally per watchlist for up to six months (see the
  bounded local metadata cache below); and
  Group comparisons automatically send up to 250 matched shared titles/years
  (above 250, no request is sent). Matching
  is shared in `crates/core` (strict exact normalized title plus exact release
  year; no fuzzy or ±1-year match) and returns only `tmdb_id`, runtime, genres
  (19 official TMDB movie genre IDs), first credited director, optional tagline,
  optional synopsis (`overview`, trimmed, non-empty, at most 600 characters),
  and poster URLs. The synopsis is read from the existing movie details
  response, so no additional TMDb request is made. No ratings, IMDb/TMDB detail
  links, or metadata CSV export columns are added; Group thresholds, sorting,
  pagination, monogram thresholds (evaluated on the unfiltered match count),
  and the five-column CSV export schema remain unchanged, with placeholder
  posters when metadata is absent or disabled. Group rows show the synopsis in
  a native collapsed `Synopsis` disclosure (`<details>`) so dense tables stay
  compact, and an active BYOK token can be paused for the page session
  (`Disable TMDB metadata for this session`) without clearing the token or its
  remembered copy. Group
  filtering runs in memory over the matched rows: year range/known-year come
  from the CSV, while runtime and genre constraints use the already-enriched
  metadata and make no additional TMDb requests. Missing metadata is excluded
  only while a runtime/genre constraint is active; runtime/genre controls are
  disabled above the 250-matched-film limit or until metadata loading completes.
  Aspect-ratio and release-availability filters (WI-21 Phase 2) remain tabled
  and are not included. The Group export contains the filtered rows in the
  current sort order. In HTTP
  mode Group matches use the same-origin `POST /api/v1/metadata/enrich` items
  mode without re-uploading the CSVs.
* **Memory-only film details and bounded local metadata cache.** Picked-film
  metadata (posters, director, tagline, synopsis) and the in-memory candidate
  lookup cache are kept only in memory for the current request and current
  browser watchlist (cleared on file change/remove, session metadata disable,
  unmount/Clear key, or token rejection). Runtime/Genres candidate lookup
  results for the default BYOK Random Movie Picker may also be saved in the
  owner-approved local-only browser record described below for up to six
  months; there is no server shared cache, database, service-worker cache, or
  other TMDb content storage, and titles/keys/tokens are never logged. TMDb API
  requests and poster loads go from the visitor's browser to TMDb/its CDN,
  exposing the visitor's IP address, the Bearer token (in the header), and the
  queried titles/years or poster request to TMDb under its privacy policy. TMDB
  API Terms prohibit caching TMDB content for longer than six months; the local
  metadata cache expires after at most six months and can be cleared on demand.
* **Owner-approved local browser storage (2026-12-27, WI-24/WI-25/WI-26;
  amended 2026-12-29 by owner request for saved metadata caches).**
  The UI governance prohibition on storage APIs is superseded only for three
  local-only `localStorage` records in `web/src/lib/core/browser-storage.ts`
  (the single UI-guard-allowlisted storage module): (1) the Random Movie
  Picker's latest uploaded watchlist (`project-shovel.watchlist-cache.v1`,
  filename/saved-at/raw CSV text), saved after a successful parse, restored and
  re-parsed on mount, replaced by a newer upload, removed by Remove file, and
  never synced or sent anywhere; (2) an explicitly opted-in BYOK TMDB session
  (`project-shovel.tmdb-session.v1`, token/saved-at/request count) saved only
  after token validation, deleted automatically once six calendar months have
  passed (checked and deleted on read/update), by Clear key, on token
  rejection, or when remember is unchecked while active; (3) owner-approved
  (2026-12-29) per-watchlist Random Movie Picker metadata caches
  (`project-shovel.watchlist-metadata.v1`): matched `FilmMetadata` values and
  unmatched/ambiguous/year-mismatch markers by film dedupe key (errors, tokens,
  and CSV text never saved) in at most 10 caches, keyed by the normalized
  Letterboxd username parsed from `letterboxd-<username>-YYYY-MM-DD-HH.MM.SS.csv`
  filenames or a shared `default` slot for other names, with 2,000 entries per
  cache and about 1.5 MB total limits (oldest-entry/cache eviction), six-calendar-month
  expiry refreshed on update, corrupt/unknown-version/expired-entry pruning, a
  visible **Clear saved metadata** control, and an optional **Also clear saved
  watchlist metadata when I choose Clear key** checkbox. The Group
  Watchlist Picker caches no files or metadata (multiple participants/labels;
  fairness). Request counting (WI-26) increments on every
  outbound BYOK configuration/search/retry-without-year/details fetch via
  transport observers, is shown in the key panel, scoped to the token
  lifecycle, and saved only with a remembered token. Limit-warning basis
  re-checked 2026-12-27 at
  `https://developer.themoviedb.org/docs/rate-limiting`: the legacy 40
  requests-per-10-seconds limit was disabled 2019-12-16; current upper limits
  are described as "somewhere in the 40 requests per second range", may change
  at any time, and clients must respect HTTP 429; no remaining-quota response
  headers are documented. The UI warns at 30 requests in a rolling one-second
  window (75% of the documented upper range) and reflects only actual
  `Retry-After` (or optional `x-ratelimit-*`/`ratelimit-*`) headers exposed on
  live responses instead of assuming a hard quota.
* **Poster URLs and CSP.** Poster URLs are constructed by shared core logic
  under `https://image.tmdb.org/t/p/` at fixed sizes (`w500`, `w342`) and
  validated again in the browser; poster bytes are never proxied or rehosted.
  The uniform CSP allows images only from `img-src 'self' data:
  https://image.tmdb.org` and connections only from `connect-src 'self'
  https://api.themoviedb.org` (the single BYOK transport module; HTTP mode makes
  no direct browser TMDb calls); `worker-src 'self'` and all other directives are
  unchanged. On image error, missing poster, unmatched film, or inactive
  metadata, the original deterministic poster renders.
* **Untrusted metadata and token disclosure.** Metadata text (director, tagline,
  synopsis, genre names, and CSV titles) is rendered as escaped text nodes
  (`dir="auto"`, `overflow-wrap: anywhere`), never `{@html}` or inline
  scripts/styles. The key panel uses `type="password"` with
  autocomplete/spellcheck disabled, clears its draft on submit, never echoes or
  renders the token, and discloses that a script running on the page (for
  example via an XSS flaw) could read a token held in memory or in the optional
  remembered browser-storage record; Clear key wipes the in-memory copy and
  saved token, and the Random page option also deletes saved metadata caches
  (Clear saved metadata deletes them at any time).
* **Attribution and terms.** The UI shows the exact notice with the "TMDB"
  spelling: "This website uses TMDB and the TMDB APIs but is not endorsed,
  certified, or otherwise approved by TMDB." The local logo
  `web/public/assets/tmdb-logo.svg` is the unmodified official TMDB "Alt short
  (blue)" SVG (2,065 bytes, SHA-256
  `8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c`)
  downloaded from the official Logos & Attribution page
  (`https://www.themoviedb.org/about/logos-attribution`), and
  `web/public/licenses/TMDB.txt` records the notice, source, terms, and the
  retrieval/re-check dates. No remote logo is used. TMDB and the TMDB logo are
  trademarks/service marks of The Movie Database (TMDB), operated by TiVo
  Platform Technologies LLC; the logo is not covered by this project's MIT
  license. TMDB API terms (`https://www.themoviedb.org/api-terms-of-use`) permit
  free non-commercial use only: any commercial use of a deployment with metadata
  enabled requires a separate written agreement with TMDB, BYOK does not move
  that obligation to visitors, and monetization (ads, sponsorships, donations,
  paid features, or app sales) requires a prior written agreement or disabling
  TMDB metadata. No derivatives, ML/AI use, or sublicensing is permitted; the
  live terms and logo are re-checked at ship date.
* **Terms re-check (2026-12-26).** Re-fetched the public API Terms of Use,
  Logos & Attribution, developer FAQ, Rate Limiting, Image Basics, and Privacy
  Policy (URLs in `NOTICE`). Confirmed the required notice and unmodified
  approved logo (replaced with exact official Alt short (blue) bytes after a
  prior modified copy was found), non-commercial restriction with a separate
  written agreement for commercial use, no derivatives or ML/AI use, no
  sublicensing, prohibition on caching longer than six months (the only TMDb
  content cache is the owner-approved 2026-12-29 Random per-watchlist local
  browser cache, which expires within six months and can be cleared on demand;
  the optional remembered visitor token also expires within six months),
  respect for HTTP 429 (upper range roughly 40 requests/second),
  `https://image.tmdb.org/t/p/` image URL construction, and TMDb's collection of
  API usage/IP data under its privacy policy. Public TMDB
  staff guidance (2026-07-21) confirms that monetizing an app requires a
  commercial agreement even when visitors supply their own BYOK keys; this
  remains subject to owner/legal confirmation. No material conflict with the
  bounded local metadata cache, memory-only HTTP handling, or opt-in HTTP
  architecture was found; owner ship-date re-confirmation remains WI-05.
  Rate-limiting and errors docs
  were re-checked on 2026-12-27 (see the local-browser-storage bullet above):
  no documented remaining-quota headers and an upper range of roughly 40
  requests/second that may change at any time.

## Bundled fonts

Three variable font families are self-hosted as unmodified WOFF2 files copied
from pinned Fontsource packages. All three are licensed under the SIL Open Font
License, Version 1.1 (OFL-1.1), which is separate from and does not relicense
the fonts under the project's MIT license.

| Family | Package | Copyright | License |
|---|---|---|---|
| Archivo Variable | `@fontsource-variable/archivo@5.3.1` | Copyright 2020 The Archivo Project Authors (https://github.com/Omnibus-Type/Archivo) | OFL-1.1 |
| DM Sans Variable | `@fontsource-variable/dm-sans@5.3.1` | Copyright 2014 The DM Sans Project Authors (https://github.com/googlefonts/dm-fonts) | OFL-1.1 |
| JetBrains Mono Variable | `@fontsource-variable/jetbrains-mono@5.3.1` | Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) | OFL-1.1 |

* Shipped attribution manifest: `web/public/licenses/FONTS.txt`.
* Shipped full OFL-1.1 text: `web/public/licenses/OFL-1.1.txt`.
* Per-package license copies: `web/src/assets/fonts/LICENSE-Archivo.txt`,
  `LICENSE-DM-Sans.txt`, and `LICENSE-JetBrains-Mono.txt`.
* The fonts are not sold by themselves, are not renamed, and are not modified.

## License posture

Because no GPL-licensed code is copied or adapted, the combined work is not a
GPL derivative and is released under the MIT license (see `LICENSE`). The
user-facing behaviors (single-file random draw, group overlap table) are
independently reimplemented in Rust, Svelte, and TypeScript. The bundled fonts
remain under OFL-1.1 in their own license files; `LICENSE` covers the project
code and original design assets only. The TMDB attribution logo
(`web/public/assets/tmdb-logo.svg`) remains TMDB's mark, is not covered by the
MIT license, and is shipped only for the required attribution described above.

## Optional API and metadata dependencies

The optional, un-deployed Axum API adapter in `crates/api` uses permissive
MIT/Apache-2.0 Rust crates (axum, tokio, tower, tower-http, tower_governor,
tracing, tracing-subscriber, and test-only http-body-util); the static WASM
site remains the default build and deployment. The optional adapter's design
rationale is summarized in tracked form in `docs/http-mode.md` (same-origin
only, opt-in, un-deployed).

The opt-in TMDB metadata client adds an async HTTP/TLS dependency tree,
resolved in `Cargo.lock` on 2026-12-25: `reqwest` 0.12.28 (rustls-tls + json
features, default features off), `rustls` 0.23.49, `ring` 0.17.14,
`webpki-roots` 1.0.12 (licensed under the permissive Community Data License
Agreement - Permissive 2.0, CDLA-Permissive-2.0, and allowed in `deny.toml`),
plus transitive `hyper`, `hyper-util`, `tokio-rustls`, `rustls-webpki`, and
`rustls-pki-types`, and a transitive `tower-http` 0.6.x alongside the direct
`tower-http` 0.7.1 used by the adapter. These crates are MIT and/or Apache-2.0
except where noted; `cargo deny` and `cargo audit` in CI are authoritative for
license and advisory checks. None of these crates is part of the browser/WASM
bundle.

The CI-only nightly fuzz workspace in `fuzz/` is an isolated Cargo workspace
excluded from the main workspace, from `cargo deny` license policy, and from
the shipped site. It uses `libfuzzer-sys` under `(MIT OR Apache-2.0) AND NCSA`
plus its transitive fuzz-only crates (`arbitrary`, `jobserver`, `cc`). The NCSA
obligation and nightly-only toolchain are why `fuzz/` stays outside the
stable-workspace `deny.toml` allowlist; adding `NCSA` to `deny.toml` was
rejected to avoid widening the license policy for shipped dependencies. The
residual risk of fuzz-only dependency advisories is accepted and bounded: the
workspace is CI-only, never deployed or published, runs with `contents: read`
and no secrets, and its lockfile is scanned by `cargo audit` in
`.github/workflows/fuzz.yml`. Neither the API nor the fuzz workspace adds
runtime third-party data, analytics, remote assets, or user-data transmission
to the shipped static site. The BYOK metadata transport adds no browser runtime
dependency (native `fetch` plus shared Rust/WASM logic) and makes no request
without a visitor-supplied token; HTTP mode metadata remains opt-in and
operator-configured. No Cloudflare Worker or other project proxy is used.

The product codename is Project Shovel. The UI carries an explicit unofficial
and unaffiliated notice, and no Letterboxd or Toolboxd branding is used.
