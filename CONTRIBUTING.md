# Contributing

## Ground rules

* Never commit real user data. Every CSV under `fixtures/csv/` must be
  synthetic.
* Never add analytics, telemetry, third-party scripts, or network calls that
  send user data anywhere. The only approved exceptions are the opt-in
  same-origin HTTP metadata path (`POST /api/v1/metadata/enrich` through the
  operator-run API, which makes server-side TMDB lookups after explicit user
  consent) and poster image loads from `https://image.tmdb.org` after opt-in.
  The default static/WASM/fake build must stay no-network.
* All domain logic belongs in `crates/core`; the UI only maps form state to
  DTOs.
* Clean-room rule: do not copy code, CSS, markup, copy, logos, wordmarks, icons,
  art, screenshots, stills, posters, fonts, or trade dress from Letterboxd,
  Toolboxd, or any third-party site. Original art and posters are authored here.
  The only third-party logo is the unmodified official TMDB attribution logo
  required by TMDB's terms (`web/public/assets/tmdb-logo.svg`); never substitute
  a remote logo or an unofficial copy.
* Never add remote assets, remote fonts, or CDNs. The default site is
  self-hosted and same-origin only; the single approved external runtime origin
  is `https://image.tmdb.org` for opt-in TMDB poster images, reflected in the
  uniform CSP `img-src 'self' data: https://image.tmdb.org`. Keep
  `connect-src 'self'` and `worker-src 'self'` unchanged.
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
(Vite `/api` proxy in dev, reverse proxy in production) so the shipped CSP
stays `connect-src 'self'`; see [docs/http-mode.md](docs/http-mode.md).

## Metadata development and secret handling

* **Same-origin local setup.** For HTTP-mode or metadata UI work, copy
  `web/.env.http.example` to `web/.env.http.local` (ignored) and run
  `npm --prefix web run dev:http` against an API started on `127.0.0.1:3000`.
  Keep `VITE_API_BASE_URL` unset.
* **Server-side env only.** Metadata configuration (`API_METADATA_ENABLED`,
  `TMDB_READ_ACCESS_TOKEN`, `TMDB_API_KEY`, `API_METADATA_MAX_FILMS`,
  `API_METADATA_BATCH_SIZE`, `API_METADATA_CONCURRENCY`,
  `API_METADATA_UPSTREAM_TIMEOUT_SECONDS`) belongs in the API process
  environment. Never add `VITE_TMDB_*` (or any `VITE_*` TMDB credential), never
  put a token value in `web/.env.http.example`, source, tests, fixtures, or
  documentation, and never log titles, years, keys, or tokens.
* **No live TMDB in CI or tests.** Rust API tests use the mockable
  `TmdbTransport`; Playwright metadata tests intercept same-origin
  `/api/v1/metadata/enrich` and mock `https://image.tmdb.org` responses
  (including 404/abort fallback). Default fake/static e2e tests must keep
  asserting no external network, no metadata controls, and no `.results img` or
  `.results svg`. No TMDB token is required for any automated test.
* **Manual smoke only.** A non-production TMDB read token may be supplied from
  the operator shell for the manual smoke steps in `docs/http-mode.md`; never
  commit it, paste it into issues, or save screenshots containing private
  watchlist data.
* **Secret leaks.** If a token is ever exposed, rotate it in the TMDB account
  immediately and remove it from history before pushing.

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
