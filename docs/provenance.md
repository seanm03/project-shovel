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

## Deliberately skipped metadata

Film enrichment metadata is intentionally absent because it is not present in
the uploaded CSV export and the project makes no external metadata requests.
The UI does not show real poster images, director, cast, tagline, synopsis,
runtime, genres, ratings, release dates, IMDb or TMDb data, usernames, or API
and scraping results. Displayed data is limited to the CSV title and year, a
validated Letterboxd link, CSV-derived counts, the uploaded filename, and
user-entered participant labels; all of it stays in memory and is never logged
or transmitted. The typographic poster placeholders and monograms are generated
locally from a finite decorative palette: their hash uses only the visible title
and year to vary the visuals, and palettes never represent genre, rating, or
other metadata or fetch external data.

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
code and original design assets only.

## Optional API and fuzz dependencies

The optional, un-deployed Axum API adapter in `crates/api` uses permissive
MIT/Apache-2.0 Rust crates (axum, tokio, tower, tower-http, tower_governor,
tracing, tracing-subscriber, and test-only http-body-util); the static WASM
site remains the default build and deployment. The optional adapter's design
rationale is summarized in tracked form in `docs/http-mode.md` (same-origin
only, opt-in, un-deployed) and in the local-only ADR 0002 under
`docs/decisions/`.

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
to the shipped static site. The full fuzz decision record is kept locally
(gitignored) as ADR 0004 under `docs/decisions/`.

The product codename is Project Shovel. The UI carries an explicit unofficial
and unaffiliated notice, and no Letterboxd or Toolboxd branding is used.
