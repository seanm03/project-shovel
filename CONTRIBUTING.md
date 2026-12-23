# Contributing

## Ground rules

* Never commit real user data. Every CSV under `fixtures/csv/` must be
  synthetic.
* Never add analytics, telemetry, third-party scripts, or network calls that
  send user data anywhere.
* All domain logic belongs in `crates/core`; the UI only maps form state to
  DTOs.
* `docs/launch-checklist.md` is intentionally local-only and ignored by
  `.gitignore`. Do not commit it.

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

## Tests

* Rust unit, property, and fixture tests live beside the modules they cover
  and in `crates/core/tests/`.
* Component tests live in `web/tests/unit/` and use the fake adapter.
* End-to-end specs live in `web/tests/e2e/`.
