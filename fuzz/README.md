# Project Shovel fuzz workspace

This directory is an independent Cargo workspace (excluded from the root workspace) for
nightly `cargo-fuzz` targets against `toolboxd-core`. It is never part of required pull
request checks and is not compiled by `cargo clippy/test --workspace` in `ci.yml`.

## Targets

* `parse_watchlist` - arbitrary bytes through `parse_watchlist(data, "watchlist.csv")`,
  asserting no panic and core stats/film invariants on success.
* `canonical_key` - valid UTF-8 strings through title normalization, fallback key,
  URI parsing, strict URI checks, and `FilmKey::new`, asserting idempotence and determinism.

## Running in GitHub Actions only

Rust and fuzz toolchains are never run locally. `.github/workflows/fuzz.yml` runs nightly
at 07:17 UTC and on `workflow_dispatch`, seeds `fuzz/corpus/` from the synthetic
`fixtures/csv/` fixtures with `node scripts/prepare-fuzz-corpus.mjs`, fuzzes each target for
5 minutes, and uploads `fuzz/artifacts` for 7 days.

To run manually, push the branch and dispatch:

```powershell
gh workflow run fuzz.yml --ref <branch>
gh run list --workflow fuzz.yml --limit 5
```

A crash fails that isolated workflow run and never blocks pull requests. Triage artifacts
locally, add a minimized regression fixture or unit test under `crates/core`, and do not
auto-commit evolved corpus data. `fuzz/Cargo.lock` is committed for reproducibility and is
regenerated with `.github/workflows/bootstrap-lockfile.yml`.
