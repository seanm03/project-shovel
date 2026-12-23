# Provenance

Project Shovel is a clean-room implementation. This record documents the public
sources inspected while deciding scope and the boundaries kept to preserve an
MIT-licensed codebase.

## Sources inspected

* `dtquandt/letterboxd-tools` - GPL-3.0-only (no "or later" grant, sole
  contributor). Inspected for public behavior parity only.
* `dtquandt/lbxd` - MIT. An API client; not used because this project never
  calls the Letterboxd API.
* The archived `letterboxd.tools` site - no license or terms found. Inspected
  for behavior notes only; no UI, CSS, JavaScript, or assets were reused.

## What was not reused

* No source code, snippets, comments, or test data from either repository.
* No `film_data.p`, `user_data.p`, or `model.p` files.
* No UI markup, styles, scripts, logos, or demo snapshots from the archived
  site.
* No real user watchlists, usernames, or Letterboxd demo data. All fixtures in
  `fixtures/csv/` are synthetic.

## License posture

Because no GPL-licensed code is copied or adapted, the combined work is not a
GPL derivative and is released under the MIT license (see `LICENSE`). The
user-facing behaviors (single-file random draw, group overlap table) are
independently reimplemented in Rust, Svelte, and TypeScript.

The product codename is Project Shovel. The UI carries an explicit unofficial
and unaffiliated notice, and no Letterboxd or Toolboxd branding is used.
