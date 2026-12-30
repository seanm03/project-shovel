# Contributing

## Ground rules

* Never commit real user data. Every CSV under `fixtures/csv/` must be
  synthetic.
* Never add analytics, telemetry, third-party scripts, or network calls that
  send user data anywhere. The only approved runtime exceptions are:
  * the default GitHub Pages/WASM BYOK metadata transport: direct browser
    requests to the exact allowlisted `https://api.themoviedb.org` endpoints
    using a visitor-supplied TMDB API Read Access Token (memory-only unless the
    visitor opts in to remember it on the device for up to six months) sent only
    as `Authorization: Bearer`, plus TMDB poster images from
    `https://image.tmdb.org`;
  * the opt-in same-origin HTTP metadata path (`POST /api/v1/metadata/enrich`
    through the operator-run API, which makes server-side TMDB lookups when
    enabled), plus the same poster image host; and
  * the shared Rust core/WASM metadata logic that builds and resolves those
    strict TMDB lookups.
  Without a visitor token the default static/WASM build (and the local `fake`
  adapter) stays no-network; CSV-only picking/export must always remain usable.
* All domain logic belongs in `crates/core`; the UI only maps form state to
  DTOs. Strict TMDB URL construction/matching, normalized metadata, poster URL
  validation, and candidate selection live once in `crates/core` and are
  shared by the HTTP API and WASM boundary; do not duplicate matching rules in
  TypeScript.
* Clean-room rule: do not copy code, CSS, markup, copy, logos, wordmarks, icons,
  art, screenshots, stills, posters, fonts, or trade dress from Letterboxd,
  Toolboxd, or any third-party site. Original art and posters are authored here.
  The only third-party logo is the unmodified official TMDB attribution logo
  ("Alt short (blue)", exact bytes; `web/public/assets/tmdb-logo.svg`); never substitute
  a remote logo or an unofficial copy.
* Never add remote assets, remote fonts, or CDNs. Fonts and visual assets stay
  self-hosted. The only approved external runtime origins are exact literals:
  `https://image.tmdb.org` for TMDB poster images in
  `img-src 'self' data: https://image.tmdb.org`, and `https://api.themoviedb.org`
  for the single BYOK metadata transport module in
  `connect-src 'self' https://api.themoviedb.org` (HTTP mode itself calls only
  same-origin `/api/v1/...`). No wildcard origin is allowed, and
  `worker-src 'self'` stays unchanged.
* Third-party assets must use a compatible license (for example OFL-1.1 for
  fonts or Apache-2.0) and keep their license text and attribution records.
  Never relicense bundled fonts under MIT; keep `web/public/licenses/FONTS.txt`
  and `OFL-1.1.txt` current, and retain per-package license copies under
  `web/src/assets/fonts/`.
* `docs/launch-checklist.md` is intentionally local-only and ignored by
  `.gitignore`. Do not commit it.
* Local-only UI governance and planning artifacts
  (`.github/skills/project-shovel-ui/`, `.copilot-tracking/`,
  `project-architecture-doc.md`, and `.github/copilot-instructions.md`) stay
  ignored and out of commits.
* Never commit the local reference screenshot under `.copilot-tracking/`.

## Local loop (frontend only)

Rust is never compiled locally. Use the fake core adapter for local frontend
work and tests:

```powershell
npm --prefix web ci
npm --prefix web run typecheck
npm --prefix web test -- --run
$env:VITE_CORE_MODE = 'fake'; npm --prefix web run build
```

## Rust and WebAssembly loop (CI only)

Do not run `cargo` or `wasm-pack` on your machine. Push a branch, open a draft
pull request, or dispatch the workflow manually:

```powershell
gh workflow run ci.yml --ref <branch>
gh run list --workflow ci.yml --limit 5
gh run watch <run-id>
```

If you change `Cargo.toml` dependencies, regenerate `Cargo.lock` with the
`bootstrap-lockfile` workflow, download the `cargo-lockfile` artifact, and
commit it.

The optional Axum API adapter (`crates/api`) is un-deployed and opt-in, never
required for normal development. When used it is consumed same-origin only
(Vite `/api` proxy in dev, reverse proxy in production); the shipped CSP allows
the exact `https://api.themoviedb.org` connection origin solely for the default
BYOK transport, while HTTP mode makes no direct browser TMDb calls. See
[docs/http-mode.md](docs/http-mode.md).

## Metadata development and secret handling

* **BYOK default path.** Default GitHub Pages/WASM metadata works without any
  API process. Keep the token panel and transport rules intact: `#tmdb-key-input`
  is `type="password"` with `autocomplete="off"`, `autocapitalize="off"`,
  `autocorrect="off"`, `spellcheck="false"`, clears its draft on submit, and
  never renders/logs the token (memory-only unless the visitor opts in to
  remember it in the local-only `browser-storage.ts` record for up to six
  months; that module also holds the Random watchlist cache and the bounded
  per-watchlist metadata caches described in `README.md` and `SECURITY.md`).
  `web/src/lib/core/tmdb-byok.ts` is the
  only browser module allowed to call `https://api.themoviedb.org`; it accepts
  only the allowlisted `/3/configuration`, `/3/search/movie`, and
  `/3/movie/{id}` GET endpoints, sends `Authorization: Bearer` (never `api_key`),
  and enforces the 512 KiB response cap, batches of 25, concurrency 4, and 4 s
  timeout. The 250-candidate HTTP/Group cap is defined by
  `METADATA_MAX_CANDIDATES` in `crates/core/src/limits.rs` (mirrored by the
  transport's `TMDB_MAX_CANDIDATES`). The default BYOK Random picker lists
  candidates through `list_metadata_candidates` up to
  `BYOK_METADATA_MAX_CANDIDATES` (the 10,000-row watchlist limit) and enforces a
  per-Pick request budget in `RandomPage.svelte` using
  `TMDB_PICK_REQUEST_BUDGET` and `TMDB_PICK_MAX_CANDIDATE_CHECKS` from
  `tmdb-byok.ts` (1,200 requests / 400 unchecked candidates). Never move
  matching or URL construction into TypeScript or add another network-calling
  module without updating `docs/provenance.md`, the CSP, and the guards.
* **Same-origin local setup (HTTP mode).** For HTTP-mode metadata UI work, copy
  `web/.env.http.example` to `web/.env.http.local` (ignored) and run
  `npm --prefix web run dev:http` against an API started on `127.0.0.1:3000`.
  Keep `VITE_API_BASE_URL` unset. HTTP mode uses the same automatic metadata UI
  without a key panel.
* **Server-side env only (HTTP mode).** Metadata configuration
  (`API_METADATA_ENABLED`, `TMDB_READ_ACCESS_TOKEN`, `TMDB_API_KEY`,
  `API_METADATA_MAX_FILMS`, `API_METADATA_BATCH_SIZE`,
  `API_METADATA_CONCURRENCY`, `API_METADATA_UPSTREAM_TIMEOUT_SECONDS`) belongs in
  the API process environment. Never add `VITE_TMDB_*` (or any `VITE_*` TMDB
  credential), never put a token value in `web/.env.http.example`, source, tests,
  fixtures, or documentation, and never log titles, years, keys, or tokens.
* **No live TMDB in CI or tests.** Rust tests use the mockable `TmdbTransport`.
  `web/tests/e2e/byok-metadata.spec.ts` runs against the real-WASM build with
  Playwright `page.route` interceptors for `https://api.themoviedb.org/**` and
  `https://image.tmdb.org/**` and the clearly fake token
  `test-read-access-token`; the helper validates every request is GET, has no
  body, uses `Authorization: Bearer`, has no `api_key`, and only uses
  allowlisted parameters/paths. Fake-mode HTTP tests intercept the same-origin
  `/api/v1/metadata/enrich`. Mock poster responses cover SVG success, 404/abort
  fallback, XSS metadata, failure/429/timeout, cancellation, and no-storage
  checks. Default no-key e2e tests must still assert zero external requests,
  disabled (or absent in fake mode) metadata controls, and no `.results img`.
  Never use a real token in tests, fixtures, or CI; no TMDB token is required
  for any automated test.
* **Manual smoke only.** A non-production personal TMDB API Read Access Token
  may be typed into the local BYOK panel for the manual smoke in
  `docs/launch-checklist.md`, or supplied from the operator shell for the
  HTTP-mode smoke in `docs/http-mode.md`. Never commit it, paste it into
  issues/logs, or save screenshots containing private watchlist data or a
  visible token.
* **Secret leaks.** If a token is ever exposed, rotate it in the TMDB account
  immediately and remove it from history before pushing.

## Workflow and Actions policy rules

* The `workflows` CI job lints every file in `.github/workflows/` with
  `actionlint` (includes `shellcheck` for `run:` scripts), and checks the
  Actions policy registry and the actionlint pin. Run the same checks before
  pushing: `actionlint` (or install it with
  `go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.12`)
  and `node scripts/check-actions-policy.mjs`.
* actionlint is a downloaded tarball (`.github/workflows/ci.yml`
  `ACTIONLINT_VERSION`/`ACTIONLINT_SHA256`), not a `uses:` action, so Dependabot
  does not bump it. `node scripts/check-actionlint-pin.mjs` (run in CI) checks
  the pin is well formed and wired to the URL and `sha256sum` check;
  `node scripts/check-actionlint-pin.mjs --live` compares it with the latest
  rhysd/actionlint release and its checksums. Bump both env values in `ci.yml`,
  then confirm with `--live` before pushing.
* `node scripts/check-repo-settings.mjs --live` compares the live
  `main-branch-protection` ruleset (rule types, required checks, strict mode),
  default branch, and auto-merge setting with `.github/repo-settings.json`
  (requires `gh` admin access). Update the manifest and the ruleset together.
* GitHub's default Actions policy blocks the `pull_request_target` event in
  public repositories; a workflow that uses it fails at startup with
  `startup_failure` and no jobs. Each such workflow needs a repository Actions
  policy (`restrict_action_events` allowing the event, scoped to the workflow
  path). Register it in `.github/actions-policies.json`
  (`name`, `id`, `workflow`, `allowedEvents`) so
  `scripts/check-actions-policy.mjs` passes in CI. Verify the live policy
  matches the registry with `node scripts/check-actions-policy.mjs --live`
  (requires `gh` authentication with admin access).
* CodeQL runs through default setup on `main` pushes, the weekly schedule, and
  human-triggered pull requests. Dependabot-authored pull requests do not get a
  CodeQL analysis (their token is read-only and cannot upload SARIF), so their
  `CodeQL` check stays `neutral`; `dependency-review` is the required security
  gate for those PRs instead. Do not add a `pull_request_target` or
  `workflow_run` CodeQL workflow to cover them. The local decision record is
  `docs/decisions/0020-codeql-dependabot-pull-request-scanning.md` (ignored by
  git, like the other ADRs).

## Base path and custom domain readiness

The site is built for a repository base path by default (`/<repository-name>/`).
Set the repository variable `VITE_BASE_PATH` to `/` when serving from a custom
domain or origin root, and keep the deployed `robots.txt` reachable at the
origin root. No domain-specific hostname, verification token, or `CNAME` file is
committed to this repository; domain and search-console steps remain owner
operations.

## Tests

* Rust unit, property, and fixture tests live beside the modules they cover
  and in `crates/core/tests/`.
* Component tests live in `web/tests/unit/` and use the fake adapter.
* End-to-end specs live in `web/tests/e2e/`.
