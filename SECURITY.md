# Security Policy

## Reporting a vulnerability

Report security issues privately through GitHub's private vulnerability
reporting on this repository (Security tab -> Report a vulnerability). Please
do not open a public issue for a suspected vulnerability.

Include a description, reproduction steps, and any relevant browser details.

## Scope

The default deployment is a static, client-only site. It has no accounts and
no server-side storage. The only browser storage is local to the site and
limited to the three records described below: the Random Movie Picker's
latest uploaded watchlist, per-watchlist Runtime/Genres metadata caches, and a
visitor-opted-in remembered TMDB token with its request count.

* In the default `wasm` core mode, uploaded CSV files are read and processed in
  the browser and are never sent over the network. Without a visitor-supplied
  TMDB token the default build makes no external requests. In the default
  `wasm` build the Random Movie Picker and Group Watchlist Picker offer optional
  bring-your-own-key (BYOK) TMDB metadata only after the visitor enters their
  own TMDB API Read Access Token; see the BYOK threat model below. The local `fake` adapter used
  by unit/e2e tests makes no metadata network calls and exposes no key panel.
* An optional, un-deployed Axum API adapter (`crates/api`) and opt-in
  `VITE_CORE_MODE=http` client exist for operators who choose to run them. They
  are disabled by default and never required for the static site. When enabled
  as documented in `docs/http-mode.md`, uploaded CSV files are sent to the
  configured same-origin API and processed in memory without persistent
  storage; TLS termination, network exposure, and deployment hardening of that
  operator-run service are the operator's responsibility.
* The deployed pages carry a Content Security Policy that restricts scripts,
  styles, fonts, and workers to the same origin. The exact directives allow
  external poster images only from `img-src 'self' data: https://image.tmdb.org`
  and external connections only to `connect-src 'self' https://api.themoviedb.org`
  (the allowlisted BYOK metadata transport). There are no wildcard origins,
  remote fonts, remote scripts, or inline styles/scripts. HTTP mode makes no
  direct browser TMDb calls.
* Project Shovel does not log file contents, titles, labels, filenames, tokens,
  or metadata results. The optional API uses static-allowlist request logging
  and does not log upload contents or user data.

### Default GitHub Pages BYOK TMDB metadata threat model

The default static/WASM build can call TMDb directly only when a visitor
supplies their own TMDB API Read Access Token in the Random Movie Picker or
Group Watchlist Picker key panel.

* **Visitor-supplied token only.** Project Shovel has no project TMDB
  credential, Worker, proxy, `VITE_METADATA_PROXY_URL`, or `VITE_TMDB_*`
  variable. The token is tied to the visitor's own TMDB account and rate limit.
  The panel explains that a token held in page memory or in the optional
  remembered browser record can be read by any script running on the page (for
  example through an XSS flaw) and advises visitors to use their own token and
  clear it when finished.
* **Memory-only token lifecycle by default.** The token is stored only in a
  private field of the in-page `ByokMetadataTransport` and cleared on
  `Clear key`, file/page teardown, or a mid-session `401`/`403`. It is never
  written to `sessionStorage`, IndexedDB, cookies, caches, logs, the DOM,
  status messages, exports, or URLs. Token input uses `type="password"` with
  autocomplete/autocapitalize/autocorrect/spellcheck disabled, trims input,
  rejects control characters, caps length at 1,024 characters, clears its draft
  immediately on submit, and shows only static error messages (never echoing
  the value).
* **Opt-in remembered token (local-only).** Only when the visitor ticks
  **Remember this token on this device** is the validated token saved in
  `localStorage` under `project-shovel.tmdb-session.v1` together with its
  `savedAt` timestamp and a TMDb request count. The record expires after six
  calendar months (UTC, month-end day clamping) and is deleted on read or
  update once expired; it is removed by `Clear key`, on a `401`/`403` token
  rejection, or when the visitor unchecks the box while a token is active. It
  is never synced or sent anywhere. Because a script running on the page
  (for example through an XSS flaw) could read a stored token, the key panel
  discloses the memory-and-storage XSS exposure and advises visitors to use
  their own token and clear it when finished.
* **Random watchlist cache (local-only).** The Random Movie Picker keeps the
  latest uploaded CSV (filename, saved-at, raw text) in `localStorage` under
  `project-shovel.watchlist-cache.v1` so the watchlist reopens on the next
  visit. It is replaced by a newer upload and removed by **Remove file**. The
  Group Watchlist Picker never caches files.
* **Random saved metadata caches (local-only).** The Random Movie Picker saves
  Runtime/Genres candidate lookup results in `localStorage` under
  `project-shovel.watchlist-metadata.v1`: matched `FilmMetadata` fields and
  unmatched/ambiguous/year-mismatch markers keyed by film dedupe key, grouped
  into at most 10 watchlist caches. A CSV named like the Letterboxd export
  (`letterboxd-<username>-YYYY-MM-DD-HH.MM.SS.csv`) keys a separate cache per
  normalized username; plain `watchlist.csv` and other names share one default
  cache. Each cache and each entry expires six calendar months after its last
  update, the serialized record is capped at about 1.5 MB with at most 2,000
  entries per cache (oldest entries/caches evicted first), and quota failures
  are non-blocking. Errors, tokens, and CSV text are never saved. **Clear saved
  metadata** on the Random page deletes all saved metadata caches, and the
  Random key panel offers **Also clear saved watchlist metadata when I choose
  Clear key**. Corrupt, unknown-version, expired, and future-dated data is
  pruned on read. The Group Watchlist Picker never stores metadata. All three
  local records are confined to the single annotated storage module
  `web/src/lib/core/browser-storage.ts` and are never synced, logged, or sent
  over the network.
* **Bearer-only, exact-origin transport.** The token is sent only as
  `Authorization: Bearer` to `https://api.themoviedb.org`; the legacy `api_key`
  query parameter is never used. Only the single allowlisted metadata module
  (`web/src/lib/core/tmdb-byok.ts`) may call that origin, and only three
  endpoint shapes are accepted: `GET /3/configuration` (no query),
  `GET /3/search/movie` (allowlisted query parameters only), and
  `GET /3/movie/{id}` (`language=en-US`, `append_to_response=credits`). URLs are
  built by the shared Rust core and re-validated by the transport; only `GET`
  is used with no request body, `credentials: 'omit'`, `cache: 'no-store'`,
  `redirect: 'error'`, and `referrerPolicy: 'no-referrer'`. Response size is
  capped at 512 KiB per request, concurrency at 4, batches at 25, timeout at
  4 seconds. Each Random Movie Picker **Pick for me** action with Runtime or
  Genres selected is limited to 400 unchecked candidate films (up to about
  1,200 TMDb requests at the 3-request worst case per candidate); cached
  lookups are reused and **Retry** continues with the remaining films. The
  operator HTTP metadata path and Group Watchlist Picker retain the
  250-candidate/matched-film limit. 401/403 clears the
  token; 429/timeout/5xx show explicit retry notices without automatic request
  storms.
* **Memory-only film details, bounded local metadata cache, no shared cache, no logging.**
  Picked-film metadata (posters, director, tagline, synopsis) and the in-memory
  candidate cache stay in memory for the active page/watchlist and are cleared
  on file change, Clear key, or unmount. Runtime/Genres candidate lookup
  results for the Random Movie Picker are persisted only in the local-only
  metadata record above, for up to six months; no database, server cache, or
  service-worker cache is used, and no TMDb metadata is stored in HTTP mode.
  The browser sends picked titles/years (1-10), candidate titles/years checked
  lazily for Runtime/Genres (at most 400 unchecked candidates per Random Pick,
  drawn from up to 10,000 listed candidates; cached lookups are reused), and up
  to 250 Group matched shared titles/years directly to TMDb; those requests
  and poster loads expose the visitor's IP address, the token in the header,
  and the queried titles/years or chosen poster to TMDb and its CDN. Project
  Shovel does not log them.
  Caching TMDb content longer than six months is prohibited and this project's
  local metadata caches expire after at most six months.
* **Untrusted metadata and poster URLs.** Titles, director, tagline, synopsis
  (`overview`), and genre names from TMDb remain untrusted escaped text nodes
  (`dir="auto"`, `overflow-wrap: anywhere`), never `{@html}`, inline
  styles/scripts, or HTML.
  Poster URLs are constructed by shared core logic only under
  `https://image.tmdb.org/t/p/` at fixed sizes (`w500`, `w342`), re-validated in
  the browser, rendered with `alt=""`, `referrerpolicy="no-referrer"`, and
  `loading="lazy"` except the first card, and fall back to the deterministic
  `FilmPoster` on missing or failed images. CSP `img-src` and `connect-src`
  allowances are exact origin literals enforced by source/dist guards and tests.
* **Ship-date review.** Attribution uses the unmodified official TMDB "Alt
  short (blue)" logo (exact bytes, SHA-256 `8e7b30f7...f6c`, replaced
  2026-12-26 after a prior modified copy was found) and the exact required
  notice. The live terms, attribution guidance, rate limits, image basics, and
  privacy policy were re-checked on 2026-12-26; non-commercial use and ship-date
  re-confirmation remain owner obligations (WI-05/WI-06). BYOK does not move
  TMDB's commercial-use obligation to visitors; monetization (ads, sponsorships,
  donations, paid features, or app sales) requires a prior written TMDB
  agreement or disabling TMDB metadata (both BYOK key panels and HTTP
  metadata). TMDB terms prohibit derivatives, ML/AI use, sublicensing, and
  caching longer than six months; the only TMDb content cache is the optional
  Random per-watchlist local metadata cache with a six-month expiry and clear
  controls.

### Opt-in HTTP TMDB metadata threat model (operator-run API)

HTTP-mode metadata is off by default and is available only when the operator
enables `API_METADATA_ENABLED` and configures a server-side TMDB credential. The
browser holds no TMDB token in this mode.

* **Server-side credential only.** The TMDB credential (`TMDB_READ_ACCESS_TOKEN`
  preferred, `TMDB_API_KEY` fallback) lives only in the API process
  environment. It is never placed in client code, `VITE_*` variables,
  `web/.env.http.example`, build output, logs, or error envelopes. Startup
  configuration errors name the variable and expected form only, never the
  supplied value.
* **No title/token logging, no titles in URLs.** Titles, years, and dedupe keys
  travel only in the POST multipart body, never in URLs. The metadata route logs
  the static label `metadata.enrich` only; outbound TMDB URLs and bodies are not
  logged at info level and are redacted/omitted at debug. Metadata responses
  carry `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and
  `Referrer-Policy: no-referrer`.
* **Memory-only.** Metadata is deduplicated per request in memory only. There is
  no shared server cache, database, or browser storage in HTTP mode (the
  default BYOK Random metadata cache is local-only and disabled here), and the
  browser clears its in-memory metadata map on file change, file removal, or
  unmount.
* **Untrusted metadata text.** Titles, director, tagline, and genre names from
  TMDB are treated as untrusted: they are rendered as escaped text nodes with
  `dir="auto"` and `overflow-wrap: anywhere`, never via `{@html}`, inline
  styles, inline scripts, or HTML injection.
* **Poster URLs and CSP.** Poster URLs are constructed server-side only under
  `https://image.tmdb.org/t/p/` at fixed sizes (`w500`, `w342`), validated again
  in the browser, and fall back to the deterministic `FilmPoster` on any error.
  The CSP `img-src` allowance is defense in depth; poster bytes are never
  proxied or rehosted. When HTTP metadata is enabled and used through the
  automatic pick/Runtime-Genres flows, browser poster loads expose the user's
  IP address and the chosen poster to TMDB's CDN. HTTP mode makes no direct
  browser TMDb API calls.
* **Operator hardening.** `API_METADATA_ENABLED` should stay off unless needed.
  Same-origin CORS is not an authentication boundary: public deployments should
  add reverse-proxy rate limits and access controls in front of
  `/api/v1/metadata/enrich`, keep `API_RATE_LIMIT_*`, `API_MAX_CONCURRENCY`,
  body caps, and `API_METADATA_*` limits conservative, enable
  `API_TRUST_PROXY=true` only behind a trusted reverse proxy, and monitor for
  429/503/504 abuse. TMDB API usage is non-commercial unless a separate written
  commercial agreement is in place; if the deployment becomes monetized, obtain
  that agreement first or disable TMDB metadata (leave `API_METADATA_ENABLED`
  off and do not ship the BYOK metadata path). BYOK does not shift this
  obligation to visitors.

### GitHub Actions and repository policy

The CI/CD surface is intentionally small and auditable:

* **Least-privilege `GITHUB_TOKEN`.** The repository default for workflow
  tokens is read-only and workflows may not create or approve pull requests.
  Every workflow declares its own `permissions:` block: `contents: read` for
  `ci`, `bootstrap-lockfile`, and `fuzz`; `deploy` has `contents: read`,
  `pages: write`, and `id-token: write` for the Pages deployment;
  `dependency-review` has `contents: read` and `pull-requests: write`;
  `dependabot-auto-merge` has `contents: write` and `pull-requests: write`. The
  only secret referenced by
  any workflow is the built-in `secrets.GITHUB_TOKEN`; no project secrets are
  configured for CI, and no TMDB credential is used in CI or tests.
* **Pinned actions and workflow linting.** Third-party actions are pinned to
  full-length commit SHAs with version comments, and Dependabot's
  `github-actions` ecosystem opens weekly grouped update pull requests for them.
  The `workflows` CI job runs `actionlint` (with `shellcheck` for `run:`
  scripts) and the repository settings guards over `.github/workflows/`. The
  actionlint binary is downloaded directly (not a `uses:` action) and verified
  against a pinned SHA-256 in `ci.yml`; `scripts/check-actionlint-pin.mjs`
  validates that pin.
* **`pull_request_target` policy.** GitHub's default Actions policy blocks
  `pull_request_target` in public repositories. The single repository Actions
  policy (`dependabot-auto-merge-pull-request-target`, active) allows only
  `pull_request_target` and only for
  `.github/workflows/dependabot-auto-merge.yml`. That workflow runs the
  base-branch workflow definition, never checks out or executes pull-request
  code, and only runs `gh pr merge --auto --rebase` for `dependabot[bot]` pull
  requests whose head is in this repository. Do not widen this policy or add a
  `pull_request_target`/`workflow_run` workflow that checks out untrusted code
  without revisiting the threat model. The policy registry is
  `.github/actions-policies.json`, enforced by
  `scripts/check-actions-policy.mjs`.
* **`main` branch ruleset.** `main-branch-protection` requires linear history,
  blocks deletion and force-pushes, and requires the `workflows`, `rust`,
  `wasm`, `web`, `e2e`, and `dependency-review` status checks in strict
  up-to-date mode (repository admins can bypass). `.github/repo-settings.json`
  records the expected ruleset and is compared to live settings by
  `scripts/check-repo-settings.mjs --live`.
* **Code scanning.** CodeQL runs through default setup on `main` pushes, the
  weekly schedule, and human-triggered pull requests. Dependabot-authored pull
  requests do not get a CodeQL analysis (their token is read-only and cannot
  upload SARIF), so `dependency-review` is the required security gate for those
  dependency-only PRs.

Out of scope: issues that require a modified browser, extensions, or a
compromised device; vulnerabilities in GitHub Pages itself; operator
misconfiguration of the opt-in API or metadata deployment (including leaked
operator credentials or public exposure without rate limits); visitor
mismanagement of their own TMDB token or TMDB account/rate limit; TMDB upstream
availability, privacy practices, or data accuracy.
