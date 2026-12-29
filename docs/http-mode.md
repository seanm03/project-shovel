# Opt-in HTTP Core Mode

Project Shovel ships as a static, browser-only site: the default `wasm` core mode runs
the Rust core in the browser and requires no server. In the default GitHub Pages build,
the Random Movie Picker and Group Watchlist Picker also offer optional bring-your-own-key (BYOK) TMDB metadata:
without a visitor-supplied token it makes no external requests, and with a visitor's own
token (memory-only unless optionally remembered on the device for up to 6 months) it
calls only the exact allowlisted `https://api.themoviedb.org` endpoints directly. The optional Axum adapter in `crates/api` is an **opt-in,
un-deployed** alternative. It is never required for normal development, tests, or
deployment.

HTTP mode can additionally expose an operator-configured TMDB metadata service
(`POST /api/v1/metadata/enrich`). The metadata service is disabled by default: it
activates only when the operator sets `API_METADATA_ENABLED=true` and a server-side TMDB
credential. HTTP mode uses the same automatic metadata UI without a key panel and makes
no direct browser TMDb API calls; its browser requests stay same-origin `/api/v1/...`.
No `VITE_METADATA_PROXY_URL`, Cloudflare Worker, or project-held client credential is
used. The default static/WASM build never calls the HTTP metadata endpoint; its BYOK
path is separate and requires a visitor token.

## Same-origin topology only

Every page ships a strict CSP with `connect-src 'self' https://api.themoviedb.org`
(exact, all four pages). The `https://api.themoviedb.org` connection allowance exists
solely for the default BYOK metadata transport module; HTTP mode itself still requires
the browser and the API to share one origin and calls only same-origin `/api/v1/...`:

* **Local development**: the Vite dev server proxies `/api` to the API on
  `http://127.0.0.1:3000`, so requests stay same-origin even though the two processes use
  different ports.
* **Production / preview**: serve `web/dist` and the API behind one origin with a reverse
  proxy that maps `/api/` to the API process.

A cross-origin `VITE_API_BASE_URL` (for example `http://127.0.0.1:3000` from a page served
on another port) is **not supported**: the browser blocks it under the exact CSP. The
shipped CSP allows only the exact `https://api.themoviedb.org` connection origin for the
single BYOK metadata transport module, not arbitrary API targets or wildcards; a
different API origin would require an explicit, out-of-scope deployment change to both
CSP and `API_ALLOWED_ORIGINS`.

In HTTP mode, the browser calls only the same-origin
`POST /api/v1/metadata/enrich`; the API process (not the browser) calls
`https://api.themoviedb.org/3` over HTTPS. The default BYOK path (GitHub Pages/WASM) is
separate: it calls the exact allowlisted TMDb API endpoints directly with the visitor's
Bearer token (memory-only unless optionally remembered locally). All four HTML pages and the test CSP constant carry the exact
uniform policies `img-src 'self' data: https://image.tmdb.org` and `connect-src 'self'
https://api.themoviedb.org`, while `worker-src 'self'`, `default-src 'self'`, and every
other directive stay byte-identical. No wildcard origin, remote font, remote script, or
inline style/script is added.

## Local development

1. Start the API on its default bind address `127.0.0.1:3000` (`API_BIND_ADDR` overrides
   it). This repository's CI compiles and tests `crates/api` but publishes no binary
   artifact; run the API binary only where the Rust toolchain is permitted. Local frontend
   development never requires the API.
2. Copy `web/.env.http.example` to `web/.env.http.local` (ignored by `*.local`). It sets
   `VITE_CORE_MODE=http` and keeps `VITE_API_BASE_URL` unset (same-origin). The metadata
   variables documented there are **API process environment variables**; and `web/.env.*`
   files never carry TMDB tokens or any `VITE_TMDB_*` variables.
3. Run `npm --prefix web run dev:http` (or build with `VITE_CORE_MODE=http` and run
   `npm --prefix web run preview:http` for a built HTTP-mode bundle). The scripts pass
   `--mode http` to Vite, which loads `.env.http.local`; plain `dev`/`preview` load
   `.env.development` (`VITE_CORE_MODE=fake`) or the production build mode instead. Both
   Vite `server.proxy` and `preview.proxy` forward `/api` to the API target.

The proxy target defaults to `http://127.0.0.1:3000` and can be overridden for local
experiments with `SHOVEL_API_PROXY_TARGET`. The proxy is dev/preview-only and does not
change the build, base path, CSP, or worker configuration.

## Production reverse proxy

Build with `VITE_CORE_MODE=http` (and no `VITE_API_BASE_URL`), serve `web/dist` as static
files, and route `/api/` on the same origin to the API process. Same-origin proxied
requests need no `API_ALLOWED_ORIGINS` entry.

## Configuration

| Variable | Default | Notes |
|----------|---------|-------|
| `VITE_CORE_MODE` | `wasm` | `http` selects `HttpCoreClient`; `fake` is the local test adapter. |
| `VITE_API_BASE_URL` | empty (same origin) | Leave unset; a cross-origin value is blocked by CSP. |
| `VITE_METADATA_ENABLED` | enabled (`true` when unset) | Build-time metadata kill switch for both BYOK and HTTP paths. Set `false` (also `0`/`off`/`no`) to hide the key panel, skip metadata requests, and show a "TMDB metadata is currently unavailable." notice. |
| `SHOVEL_API_PROXY_TARGET` | `http://127.0.0.1:3000` | Dev/preview Vite proxy target only. |
| `API_BIND_ADDR` | `127.0.0.1:3000` | API listen address. |
| `API_ALLOWED_ORIGINS` | empty | Exact-origin CORS allowlist for deliberate cross-origin deployments only; not needed for same-origin requests. |
| `API_REQUEST_TIMEOUT_SECONDS` | `10` | Per-request timeout enforced by the API middleware; keep below the 15 s client timeout. |
| `API_REQUEST_BODY_LIMIT_BYTES` | core `MAX_REQUEST_BODY_BYTES` | Request body cap; the configured value is reported in 413 envelopes. |
| `API_MAX_CONCURRENCY` | `8` | Concurrent processing requests allowed by the API. |
| `API_RATE_LIMIT_PERIOD_SECONDS` | `2` | Rate-limit replenishment period per client key. |
| `API_RATE_LIMIT_BURST` | `10` | Rate-limit burst size per client key. |
| `API_TRUST_PROXY` | `false` | When `true`, rate limiting keys on proxy-forwarded client addresses; enable only behind a trusted reverse proxy. |
| `API_LOG` | `toolboxd_api=info` | Tracing filter for the API process. |
| `API_METADATA_ENABLED` | `false` | Enables `POST /api/v1/metadata/enrich` when `true` and a server-side TMDB credential is set. Otherwise metadata endpoints return 503 `METADATA_UNAVAILABLE` and capabilities report `metadata.enabled: false`. |
| `TMDB_READ_ACCESS_TOKEN` | unset | **Server-only secret.** TMDB API v3 read access token (preferred; sent upstream as `Authorization: Bearer`). Set only in the API process environment; never in `VITE_*`, client code, logs, or committed files. |
| `TMDB_API_KEY` | unset | **Server-only secret.** Optional TMDB API v3 key fallback when no read access token is set (the API appends it as `api_key` on its outbound request). |
| `API_METADATA_MAX_FILMS` | `250` | Maximum candidate films per filter-enrichment request before any upstream call; above this returns 422 `METADATA_LIMIT_EXCEEDED`. |
| `API_METADATA_BATCH_SIZE` | `25` | Default and maximum page size (`limit`) per enrichment response; must not exceed `API_METADATA_MAX_FILMS`. |
| `API_METADATA_CONCURRENCY` | `4` | Maximum concurrent upstream TMDB requests per enrichment request. |
| `API_METADATA_UPSTREAM_TIMEOUT_SECONDS` | `4` | Per-upstream-request timeout; mapped to 504 `UPSTREAM_TIMEOUT`. Must be less than `API_REQUEST_TIMEOUT_SECONDS` and greater than zero. |

Metadata configuration is validated at startup: all numeric values must be greater than
zero, `API_METADATA_BATCH_SIZE` must not exceed `API_METADATA_MAX_FILMS`, and
`API_METADATA_UPSTREAM_TIMEOUT_SECONDS` must be less than `API_REQUEST_TIMEOUT_SECONDS`.
`API_METADATA_ENABLED=true` requires either `TMDB_READ_ACCESS_TOKEN` or `TMDB_API_KEY`.
Configuration errors log the variable name and expected form only, never supplied values.

`HttpCoreClient` applies a 15-second client-side timeout (`DEFAULT_HTTP_TIMEOUT_MS` in
`web/src/lib/core/http.ts`) and classifies caller aborts as `CANCELLED` and timeouts as
`API_UNAVAILABLE`. Keep `API_REQUEST_TIMEOUT_SECONDS` below 15 seconds (the default is 10)
so the API returns its own 408 envelope before the client timeout fires; the client timeout
is fixed and has no environment override. Requests are deliberately not retried
automatically: batch operations can be expensive, and the UI surfaces the error so the
user can retry explicitly.

A request that reaches `API_REQUEST_TIMEOUT_SECONDS` returns the 408 envelope promptly, but
core parse/compare work already running inside `tokio::task::spawn_blocking` cannot be
preempted. That work continues to completion in the background within the core caps
(2 MiB per file, 10,000 rows per file, 50,000 total group rows, 24 MiB request body) and
the request's concurrency permit is released when the response future is dropped. Treat
`API_MAX_CONCURRENCY` as a limit on active request futures rather than a hard bound on
background CPU work after timeouts.

## API surface

The adapter reuses the transport-neutral core DTOs and error envelopes:

* `GET /api/v1/health`
* `GET /api/v1/capabilities`
* `POST /api/v1/watchlist/parse`
* `POST /api/v1/watchlist/count-eligible`
* `POST /api/v1/random-picker`
* `POST /api/v1/group-watchlist`
* `POST /api/v1/metadata/enrich` (opt-in; see "Opt-in TMDB metadata" below)

`POST /api/v1/watchlist/count-eligible` and `POST /api/v1/random-picker` also accept an
optional `metadata` multipart field: a JSON object keyed by opaque film dedupe keys (at
most 512 KiB) that the API validates, drops unknown keys from, and passes to core
metadata-aware filter matching. Malformed or oversized content returns `INVALID_OPTIONS`
(400); a field larger than 512 KiB returns `REQUEST_TOO_LARGE` (413).

`GET /api/v1/capabilities` includes a `metadata` object with `enabled`, `max_films`,
`batch_size`, `concurrency`, and `upstream_timeout_seconds`. The static WASM and fake
adapters omit this server capability: the default WASM build drives BYOK metadata from
the visitor's token instead (key panel and automatic/lazy flows), while the local fake
adapter has no TMDb matcher and hides metadata controls. In HTTP mode with metadata
disabled/unreachable, the UI shows a muted explanation and never silently returns zero
matches. There is no `VITE_METADATA_PROXY_URL` and no Cloudflare Worker or project TMDB
credential; BYOK requires no new environment variables.

Request-body, field, and row caps, a concurrency limit, rate limiting, request timeouts,
`credentials: 'omit'`/`cache: 'no-store'`, and static-allowlist request logging are
implemented in `crates/api` and `web/src/lib/core/http.ts`.

Design rationale (tracked summary): the adapter is an un-deployed opt-in alternative so the
static WASM site remains the default and requires no server. HTTP mode supports only
same-origin API requests through the Vite dev/preview proxy or a production reverse proxy;
the shipped CSP's exact `connect-src 'self' https://api.themoviedb.org` allowance is
reserved for the single default-build BYOK transport module, so HTTP mode still makes no
direct browser TMDb API calls and all other cross-origin API targets remain rejected.
Body/field/row caps, concurrency, rate limiting, timeout envelopes, `credentials: 'omit'`,
`cache: 'no-store'`, and static-allowlist logging bound resource use and avoid logging user
data. This summary is the tracked reference for that decision.

## Opt-in TMDB metadata

HTTP-mode metadata enrichment is available only when the operator enables
`API_METADATA_ENABLED` and a server-side TMDB credential. The UI is aligned with the
default BYOK build: there are no per-session opt-in checkboxes and no key panel in HTTP
mode. When metadata is active:

* **Automatic results enrichment** (Random Movie Picker results): picking 1-10 films
  automatically sends only those picked titles and years (opaque dedupe keys) to
  `POST /api/v1/metadata/enrich` with `options={"keys":[...]}`. Posters, director,
  runtime, non-empty tagline, and non-empty synopsis are shown on exact
  matches; otherwise the deterministic typographic poster and CSV-only text
  remain.
* **Deferred filter enrichment** (Random Movie Picker filters): Runtime and genre controls
  are available when metadata is enabled and stay editable regardless of enrichment state.
  Changing Runtime or Genres makes no API request; pressing **Pick for me** applies
  CSV-native filters (`year_from`, `year_to`, and `decades`)
  server-side, checks the candidate count against `API_METADATA_MAX_FILMS`, and enriches
  candidates in pages of `API_METADATA_BATCH_SIZE` (or a smaller requested `limit`) with
  `options={"filters":{...},"offset":0,"limit":25}`. CSV-native filter changes drop stale
  candidate metadata without requesting anything; the next Pick applies the new filters.
  The match summary shows matched, ambiguous, year mismatch,
  unmatched, and error counts after enrichment. Enrichment is progressive and cancellable
  and resumes from the next offset on retry. When a failure or narrowing leaves the
  candidate metadata incomplete, runtime/genre selections stay visible and editable, Pick
  remains gated until metadata for that candidate set completes, and Retry re-runs
  enrichment. Above 250 candidates no candidate request is sent and the UI keeps the
  selection editable while asking the user to narrow filters. Status-region filter summaries only replace unrelated announcements
  (token validation, token accepted, request-rate warnings) when the summary itself
  changes.
* **Automatic Group match enrichment** (Group Watchlist Picker results): after a
  successful comparison with at least one match, matched shared film titles and years
  (using stable core dedupe keys) are sent through the same-origin items mode of
  `POST /api/v1/metadata/enrich` without re-uploading any watchlist CSV. Matches are
  paged in batches of `API_METADATA_BATCH_SIZE` (25 by default); above 250 matches no
  request is sent and the UI asks the user to raise the threshold or use fewer
  watchlists. Posters (thumbnail size), director, tagline, and synopsis render on shared rows
  while thresholds, sorting, pagination, monograms (threshold evaluated on the unfiltered
  match count), and the five-column export schema stay unchanged. Group rows keep the
  synopsis behind a native collapsed `Synopsis` disclosure. After enrichment, the Group
  page filters matched rows client-side by CSV year
  range/known-year and, once metadata completes, by inclusive runtime range and selected
  genres (OR within genres, AND across categories). Filter edits make no API or TMDb
  requests, missing metadata is excluded only while a constraint is active, runtime/genre
  controls are disabled above the 250-match limit or while loading/partial/error/cancelled,
  and the export contains the filtered rows in the current sort order. This adds no API
  contract change; aspect-ratio and release-availability filters (WI-21 Phase 2) remain
  tabled. The UI supports cancel, retry, partial/error notices, and 429 Retry-After
  throttling with no automatic request storms.

### Endpoint contract

`POST /api/v1/metadata/enrich` is multipart with:

* `watchlist` - the uploaded CSV file for `keys`/`filters` modes (existing file caps
  apply). Items mode does not accept a `watchlist` field.
* `options` - JSON object with exactly one of:
  * `keys`: 1-10 opaque dedupe keys (`MetadataMap` keys) for picked films; or
  * `filters`: `year_from`, `year_to`, and `decades` (runtime and genre
    filters are rejected here because metadata is not yet available; the removed
    `title_contains` field is also rejected), plus optional
    `offset` (default `0`) and `limit` (default and cap: `API_METADATA_BATCH_SIZE`); or
  * `items`: bounded 1-1,000 `{key, title, year?}` entries for Group matches (or
    other no-CSV clients) with optional `offset` and `limit`; items options allow up to
    128 KiB JSON while `keys`/`filters` keep the 16 KiB cap. Keys must be unique,
    control-free, non-empty and at most 256 bytes; titles must be 1-200 characters; years
    must be 0-9999. The item count is checked against `API_METADATA_MAX_FILMS` before any
    upstream call (422 `METADATA_LIMIT_EXCEEDED` above the cap).

Supplying more than one mode, neither mode, a `watchlist` with items, an empty/invalid
key list or item list, a non-positive `limit`, `title_contains`, or
`runtime_from`/`runtime_to`/`genres` inside `filters` returns 400 `INVALID_OPTIONS`.

The response is:

```json
{
  "total_candidates": 5,
  "offset": 0,
  "limit": 25,
  "next_offset": null,
  "max_films": 250,
  "films": [
    {
      "key": "boxd:aa01",
      "title": "First Light",
      "year": 2001,
      "status": "matched",
      "metadata": {
        "tmdb_id": 1,
        "runtime_minutes": 100,
        "genres": [{ "id": 28, "name": "Action" }],
        "director": "Jane Director",
        "tagline": "First tagline.",
        "overview": "First synopsis.",
        "poster_url": "https://image.tmdb.org/t/p/w500/first.jpg",
        "poster_thumb_url": "https://image.tmdb.org/t/p/w342/first.jpg"
      }
    }
  ],
  "summary": { "matched": 1, "ambiguous": 0, "year_mismatch": 0, "unmatched": 0, "error": 0 }
}
```

`status` is one of `matched`, `unmatched`, `ambiguous`, `year_mismatch`, or `error`;
`metadata` is non-null only for `matched`, and its numeric/text fields may be null. The
nullable `overview` synopsis is trimmed, non-empty, and capped at 600 characters; it
reuses the existing movie details response, so no additional TMDb request is made. No
IMDb/TMDB detail links are returned or rendered.

### Matching, fields, and limits

* Matching is strict: the normalized title must match `title` or `original_title` exactly
  and the release year must match the CSV year exactly (a missing CSV year requires a
  unique exact title with no hidden pages). One unique match is re-verified through movie
  details (`append_to_response=credits`); multiple matches are `ambiguous`, a wrong year
  is `year_mismatch`, no result is `unmatched`, and a per-item upstream failure is `error`.
  There is no fuzzy matching, ±1-year tolerance, or popularity tie-break.
* Returned fields: `tmdb_id`, nullable `runtime_minutes` (1-1440), `genres`, `director`
  (first credited Director only), nullable `tagline` (trimmed, non-empty, at most 300
  characters), nullable `overview` (synopsis, trimmed, non-empty, at most 600
  characters), and server-constructed poster URLs at fixed sizes `w500` (cards) and
  `w342` (compact/thumb) under `https://image.tmdb.org/t/p/`. Poster paths are validated
  server-side and re-validated in the browser; invalid or empty paths become `null`.
* Genres are the 19 official TMDB movie genres (stable IDs, alphabetical UI order).
  Selecting no genres means all genres; selected genres match films in any chosen genre and
  combine (AND) with year and runtime. Films missing metadata are excluded only while a
  metadata constraint (runtime or genre) is active.
* Limits: at most 10 keys per results request; at most `API_METADATA_MAX_FILMS` (default
  250) candidates per filter-enrichment request; metadata maps sent to count/pick are at
  most 512 KiB; the existing per-IP rate limiter, concurrency limit, request timeout, and
  body cap also apply.

### Error codes

| Status | Code | When |
|--------|------|------|
| 400 | `INVALID_OPTIONS` | Malformed `options`, both/neither mode, invalid `keys`, runtime/genre filters in enrichment filters, invalid metadata map, non-positive `limit`. |
| 413 | `REQUEST_TOO_LARGE` | Request body or metadata map exceeds its configured byte cap (metadata map cap: 512 KiB). |
| 422 | `METADATA_LIMIT_EXCEEDED` | Filter-enrichment candidates exceed `API_METADATA_MAX_FILMS` (details carry `limit=` and `candidates=`); narrow with CSV-native filters first. |
| 429 | `RATE_LIMITED` | API per-IP rate limit or upstream TMDB 429; `Retry-After` is forwarded when available. |
| 503 | `METADATA_UNAVAILABLE` | Metadata service disabled or no credential configured, or upstream TMDB auth/connectivity/5xx failure. |
| 504 | `UPSTREAM_TIMEOUT` | Upstream TMDB request exceeded `API_METADATA_UPSTREAM_TIMEOUT_SECONDS`. |

Existing codes (`404 NOT_FOUND`, `405 METHOD_NOT_ALLOWED`, `408 REQUEST_TIMEOUT`, `413
REQUEST_TOO_LARGE`, `500 INTERNAL_ERROR`) also apply. Error envelopes never include film
titles, keys, or tokens.

### Memory-only, privacy, and logging

* Per-request in-memory dedupe only. There is no server shared cache, no database, no
  persistent browser cache, and no `localStorage`/`sessionStorage`/IndexedDB/cookies in
  HTTP mode. The browser keeps the metadata map only in memory for the current watchlist
  and clears it on file change, file removal, or unmount. The owner-approved local-only
  browser storage added for the default GitHub Pages BYOK/WASM build (the Random Movie
  Picker's latest watchlist cache, its bounded per-watchlist metadata caches, and an
  explicitly remembered BYOK token with its TMDb request count) is disabled in HTTP mode:
  those caches require a local client, and HTTP mode has no browser token or key panel.
* Titles, years, and dedupe keys travel only in the POST multipart body, never in URLs.
  The metadata route logs the static label `metadata.enrich` only; outbound TMDB URLs and
  bodies are not logged at info level and are omitted/redacted at debug. The TMDB credential
  is applied inside the API process and never appears in logs, errors, client code, or
  build output.
* Existing response headers apply to metadata responses: `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.
* Poster `<img>` loads go directly from the browser to `https://image.tmdb.org` with
  `referrerpolicy="no-referrer"`, `alt=""`, `decoding="async"`, and lazy loading except
  the first card. This exposes the user's IP address and the chosen poster to TMDB's CDN
  when HTTP metadata is enabled and used. On image error the deterministic `FilmPoster`
  fallback renders. Metadata is rendered as escaped text nodes (`dir="auto"`,
  `overflow-wrap: anywhere`), never HTML.
* HTTP mode makes no direct browser TMDb API calls and holds no browser token. The
  default GitHub Pages BYOK path, its visitor-supplied Bearer token (optionally remembered
  on the device for up to 6 months), and its TMDb request counter are documented in the
  README/SECURITY threat model; its exact
  `connect-src 'self' https://api.themoviedb.org` allowance is not used by HTTP mode.

### Operator guidance (abuse, rate limits, terms)

* Same-origin CORS is not an authentication boundary. If the metadata endpoint is exposed
  publicly, add reverse-proxy rate limits and access controls (or authentication) in front
  of `/api/v1/metadata/enrich`, and keep `API_RATE_LIMIT_*`, `API_MAX_CONCURRENCY`,
  `API_METADATA_MAX_FILMS`, `API_METADATA_BATCH_SIZE`, `API_METADATA_CONCURRENCY`, and
  body caps conservative. Enable `API_TRUST_PROXY=true` only behind a trusted reverse
  proxy so rate limiting keys on real client addresses.
* TMDB rate limits have no SLA (upper range roughly 40 requests/second) and can change at
  any time. The API honors upstream 429 with `Retry-After`; keep metadata concurrency low
  and expect the UI to require explicit retry after 429/503/504.
* The TMDB API is free for non-commercial use only; any commercial use requires a separate
  written agreement with TMDB before enabling `API_METADATA_ENABLED`. BYOK does not move
  the developer/operator commercial-use obligation to visitors: if the deployment becomes
  monetized (ads, sponsorships, donations, paid features, or app sales), obtain a written
  TMDB agreement first or disable TMDB metadata (keep `API_METADATA_ENABLED` off and do not
  ship the BYOK metadata path). Attribution must keep the TMDB logo and the exact notice
  (see `web/public/licenses/TMDB.txt`); TMDB terms prohibit caching content for longer
  than six months (HTTP mode keeps no cache; the only TMDb content cache is the default
  BYOK Random per-watchlist local browser cache, which expires within six months and can
  be cleared on demand), derivatives, ML/AI use, and sublicensing, and require respecting
  HTTP 429. Re-check the live terms and logo at ship date (see
  `docs/launch-checklist.md`).

### Manual smoke (no committed tokens)

Run this only with a non-production TMDB credential supplied through the operator shell;
never write it to a file in the repository.

```powershell
# API process environment (values stay in this shell only)
$env:API_METADATA_ENABLED = 'true'
$env:TMDB_READ_ACCESS_TOKEN = '<non-production TMDB read access token>'
# then start the API binary on 127.0.0.1:3000
```

1. Copy `web/.env.http.example` to `web/.env.http.local`, then run
   `npm --prefix web run dev:http` (or build with `VITE_CORE_MODE=http` and run
   `npm --prefix web run preview:http`).
2. Upload a representative watchlist CSV; confirm there is no BYOK key panel and no
   opt-in checkbox in HTTP mode, and that metadata is active automatically once
   capabilities report it enabled.
3. Pick 1-10 films and verify automatic posters, director, optional tagline,
   optional synopsis, deterministic fallback for unmatched films and failed images,
   and no console CSP violations.
4. Change Runtime or Genres, confirm no request is sent and controls stay editable, then
   press Pick for me and verify enrichment in progressive batches, cancel/retry from the
   next offset, the 250-candidate limit guidance, runtime/genres
   filters, match summary, and the same-origin `/api/v1/metadata/enrich` multipart
   requests (no direct browser TMDb calls).
5. Open Group Watchlist Picker, compare 2-10 CSVs, and verify automatic matched-film
   enrichment through the options-only `items` mode of `/api/v1/metadata/enrich` (no
   watchlist re-upload), poster thumbnails/director/tagline/synopsis in the table,
   partial/cancel/retry behavior, and 250-match limit guidance with no upstream requests
   above the cap.
6. Confirm the default static GitHub Pages/WASM build shows the BYOK key panel, makes no
   external requests without a key, and renders no result images; with a visitor key it
   uses only the allowlisted direct TMDb endpoints. Complete the manual BYOK smoke in
   `docs/launch-checklist.md` separately.

### `title_contains` migration (removed)

`title_contains` has been removed from the core, WASM, HTTP, and enrichment `filters`
contracts. The web clients no longer declare or serialize it. For an explicit migration,
the JSON `Filters` schema still recognizes the field solely so legacy callers receive a
400 `INVALID_OPTIONS` error (`Invalid options: title_contains is no longer supported;
remove the filter`) instead of a silently unfiltered result; remove `title_contains` from
request options to migrate. Year, decade, runtime, and genre filters are the supported
filters. Version note: this is a contract migration in the pre-1.0 development line; no
tagged version accepted `title_contains` as a supported caller contract.

## Privacy and CSP

HTTP mode is opt-in: only a build configured with `VITE_CORE_MODE=http` sends uploads to
the configured API. The static WASM and fake builds never send files off the browser;
the fake adapter hides metadata controls, and the default WASM build makes no external
requests without a visitor-supplied BYOK token. The shipped CSP is uniform across all
four HTML pages: exact `connect-src 'self' https://api.themoviedb.org` (only the BYOK
transport module may use the TMDb API origin), exact `img-src 'self' data:
https://image.tmdb.org` for TMDB poster images, and `worker-src 'self'` unchanged. In
HTTP mode, uploads, metadata titles/keys, and upstream calls stay same-origin, and the
TMDB credential stays in the API process. No `VITE_METADATA_PROXY_URL`, Cloudflare
Worker, or project client credential exists.
