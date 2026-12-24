# Synthetic CSV fixtures

Every file in this directory is fully synthetic and written for this project.
No real user watchlists, usernames, or Letterboxd demo data appear here. These
fixtures are shared by the Rust core tests, Vitest component tests, and
Playwright end-to-end tests.

Canonical header: `Date,Name,Year,Letterboxd URI`.

| Fixture | Test IDs | Expected outcome |
|---------|----------|------------------|
| `valid_small.csv` | W-01 | Accepted; 5 films; canonical header |
| `valid_realistic.csv` | W-21 (small variant) | Accepted; 200 films; mixed `boxd.it` and slug URIs |
| `bom_utf8.csv` | W-02 | UTF-8 BOM stripped; accepted |
| `crlf.csv` | W-03 | CRLF accepted |
| `mixed_line_endings.csv` | W-04 | Mixed CRLF/LF accepted |
| `no_trailing_newline.csv` | W-05 | Accepted without trailing newline |
| `trailing_blank_lines.csv` | W-06 | Multiple trailing blank lines ignored; accepted |
| `quoted_commas_quotes.csv` | W-07, W-08 | Quoted commas, doubled quotes, quoted newline parsed |
| `unicode_titles.csv` | W-09..W-12 | Unicode titles preserved; one blank-year future entry not present |
| `missing_year.csv` | W-13 | Blank year becomes `null`; `missing_year_rows` = 2 |
| `invalid_year.csv` | W-14 | Non-4-digit years become `null`; rows retained |
| `future_year.csv` | W-15 | Year 2027 accepted |
| `duplicates.csv` | W-16..W-18 | Duplicate URI deduped; same title/different year and case-different codes kept distinct |
| `empty_header_only.csv` | W-19 | Valid empty watchlist (0 films) |
| `empty_zero_bytes.csv` | W-20 | Rejected with `EMPTY_WATCHLIST` |
| `whitespace_only.csv` | W-20 | Rejected with `EMPTY_WATCHLIST` |
| `reordered_extra_columns.csv` | W-22, W-23 | Accepted; columns matched by name; extra column ignored |
| `wrong_columns_rating.csv` | W-24, W-37 | Rejected with `WRONG_EXPORT_TYPE` |
| `wrong_columns_diary.csv` | W-24, W-38 | Rejected with `WRONG_EXPORT_TYPE` |
| `wrong_columns_review.csv` | W-24, W-39 | Rejected with `WRONG_EXPORT_TYPE` |
| `wrong_columns_comments.csv` | W-24, W-40 | Rejected with `WRONG_EXPORT_TYPE` |
| `non_utf8_latin1.csv` | W-25 | Rejected with `INVALID_UTF8` |
| `utf16_le.csv` | W-26 | Rejected with `INVALID_UTF8` |
| `truncated_row.csv` | W-27 | Rejected with `MALFORMED_CSV` |
| `unterminated_quote.csv` | W-28 | Rejected with `MALFORMED_CSV` |
| `missing_uri_column.csv` | W-29 | Rejected with `MISSING_COLUMNS` |
| `duplicate_header_name.csv` | W-30 | Rejected with `INVALID_HEADER` |
| `slug_uri.csv` | W-31 | Accepted; slug URIs normalized to `film:<slug>` |
| `uri_variants.csv` | W-32 | Accepted; scheme/host/trailing slash/whitespace normalized |
| `bad_uri_scheme.csv` | W-33 | Rows fall back to title+year or are counted as `invalid_uri_rows` |
| `whitespace_fields.csv` | W-34 | Fields trimmed deterministically |
| `watched.csv` | W-35, W-36 | Rejected by filename (`WRONG_EXPORT_TYPE`); also covers the `likes/films.csv` path-hint rejection |
| `ratings.csv` | W-37 | Rejected by filename and `Rating` column |
| `diary.csv` | W-38 | Rejected by filename and diary columns |
| `reviews.csv` | W-39 | Rejected by filename and `Review` column |
| `comments.csv` | W-40 | Rejected with `WRONG_EXPORT_TYPE` |
| `profile.csv` | W-40 | Rejected; never ingested or logged |
| `lists_sample.csv` | W-41 | Rejected with `MISSING_COLUMNS` (list export columns `Title`/`Description`/`URL`) |
| `deleted_sample.csv` | W-42 | Rejected with `WRONG_EXPORT_TYPE` when uploaded with a `deleted/` path hint |
| `orphaned_sample.csv` | W-42 | Rejected with `WRONG_EXPORT_TYPE` when uploaded with an `orphaned/` path hint |
| `cross_namespace_slug.csv`, `cross_namespace_code.csv` | W-43 | Different URI namespaces; fallback title+year used across namespaces |
| `same_titleyear_different_codes.csv` | W-44 | Two distinct codes are never merged by fallback |
| `group_alice.csv`, `group_bob.csv`, `group_carol.csv` | Group | Charlie Meridian and Delta Orchard in 3 lists; Bravo Junction in 2 |
| `group_one_empty.csv` | Group | Header-only participant contributes nothing |
| `watchlist-synthetic-user-2026-12-22.csv` | Renamed | Accepted variant filename (`watchlist*.csv`); no confirmation needed |
| `my-watchlist.csv`, `export.csv` | Renamed | Valid renamed files; parse succeeds with `requires_confirmation = true` |
| `renamed_extra_column.csv` | Renamed | Confirmation not offered; strict verification fails (`INVALID_HEADER`) |
| `renamed_bad_uri.csv` | Renamed | Confirmation not offered; strict verification fails with `WRONG_EXPORT_TYPE` |
| `renamed_bad_date.csv` | Renamed | Confirmation not offered; strict verification fails |
| `renamed_bad_year.csv` | Renamed | Confirmation not offered; strict verification fails |
| `renamed_blank_name.csv` | Renamed | Confirmation not offered; strict verification fails |
| `xss_titles.csv` | UI | Titles render as literal text; no script execution |
| `formula_injection_titles.csv` | UI | Titles render as literal text (no export exists in v1) |
| `long_field.csv` | Limits | Rejected with `FIELD_TOO_LONG` |

Large fixtures (10,000 rows and 50,000 rows) are generated deterministically in
test code instead of being committed. This directory contains 58 tracked CSV
fixtures plus this catalog.
