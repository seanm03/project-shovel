# Contributing

## Ground rules

* Never commit real user data. Every CSV under `fixtures/csv/` must be
  synthetic.
* Never add analytics, telemetry, third-party scripts, or network calls that
  send user data anywhere.
* All domain logic belongs in `crates/core`; the UI only maps form state to
  DTOs.
* Clean-room rule: do not copy code, CSS, markup, copy, logos, wordmarks, icons,
  art, screenshots, stills, posters, fonts, or trade dress from Letterboxd,
  Toolboxd, or any third-party site. Original art and posters are authored here.
* Never add remote assets, remote fonts, or CDNs. The site is self-hosted and
  same-origin only.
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
