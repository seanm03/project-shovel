use std::fs;

use toolboxd_core::film_key::is_strict_watchlist_uri;
use toolboxd_core::{FilmKey, parse_watchlist};

fn fixture(name: &str) -> Vec<u8> {
    let path = format!("{}/../../fixtures/csv/{}", env!("CARGO_MANIFEST_DIR"), name);
    fs::read(path).expect("fixture exists")
}

fn parse(name: &str) -> Result<toolboxd_core::ParsedWatchlist, toolboxd_core::CoreError> {
    parse_as("watchlist.csv", name)
}

fn parse_as(
    filename: &str,
    name: &str,
) -> Result<toolboxd_core::ParsedWatchlist, toolboxd_core::CoreError> {
    parse_watchlist(&fixture(name), filename)
}

#[test]
fn accepts_valid_realistic() {
    let parsed = parse("valid_realistic.csv").expect("valid");
    assert_eq!(parsed.films.len(), 200);
    assert_eq!(parsed.stats.row_count, 200);
    assert!(!parsed.stats.requires_confirmation);
}

#[test]
fn accepts_bom_line_endings_and_no_trailing_newline() {
    for name in [
        "bom_utf8.csv",
        "crlf.csv",
        "mixed_line_endings.csv",
        "no_trailing_newline.csv",
        "trailing_blank_lines.csv",
    ] {
        let parsed = parse(name).unwrap_or_else(|e| panic!("{name} failed: {}", e.message()));
        assert!(!parsed.films.is_empty(), "{name}");
    }
}

#[test]
fn parses_quotes_and_unicode() {
    let quoted = parse("quoted_commas_quotes.csv").unwrap();
    assert_eq!(quoted.films[0].title, "Girl, Interrupted");
    assert_eq!(quoted.films[1].title, "A \"Quoted\" Title");

    let unicode = parse("unicode_titles.csv").unwrap();
    assert_eq!(unicode.films.len(), 11);
    assert!(unicode.films.iter().any(|f| f.title == "WALL·E"));
    assert!(unicode.films.iter().any(|f| f.title == "8½"));
    assert!(
        unicode
            .films
            .iter()
            .any(|f| f.title == "🎬 Synthetic Emoji")
    );
}

#[test]
fn year_handling_and_stats() {
    let missing = parse("missing_year.csv").unwrap();
    assert_eq!(missing.stats.missing_year_rows, 2);
    assert_eq!(missing.films[0].year, None);
    assert_eq!(missing.films[2].year, Some(1999));

    let invalid = parse("invalid_year.csv").unwrap();
    assert_eq!(invalid.stats.missing_year_rows, 3);
    assert!(invalid.films.iter().all(|f| f.year.is_none()));

    let future = parse("future_year.csv").unwrap();
    assert_eq!(future.films[0].year, Some(2027));
}

#[test]
fn duplicates_dedupe_but_distinct_codes_and_years_stay() {
    let parsed = parse("duplicates.csv").unwrap();
    assert_eq!(parsed.stats.row_count, 8);
    assert_eq!(parsed.stats.duplicates_removed, 1);
    assert_eq!(parsed.films.len(), 7);
    let titles: Vec<&str> = parsed.films.iter().map(|f| f.title.as_str()).collect();
    assert_eq!(titles.iter().filter(|t| **t == "Suspiria").count(), 2);
    assert!(parsed.films.iter().any(|f| f.key.dedupe_key == "boxd:1jzg"));
    assert!(parsed.films.iter().any(|f| f.key.dedupe_key == "boxd:1JzG"));
}

#[test]
fn empty_files_and_headers() {
    let header_only = parse("empty_header_only.csv").unwrap();
    assert!(header_only.films.is_empty());
    assert_eq!(header_only.stats.row_count, 0);

    for name in ["empty_zero_bytes.csv", "whitespace_only.csv"] {
        assert_eq!(parse(name).unwrap_err().code(), "EMPTY_WATCHLIST", "{name}");
    }
}

#[test]
fn columns_by_name_and_extra_columns() {
    let parsed = parse("reordered_extra_columns.csv").unwrap();
    assert_eq!(parsed.films.len(), 2);
    assert_eq!(parsed.films[0].title, "Reordered One");
    assert_eq!(parsed.films[0].year, Some(1985));
}

#[test]
fn wrong_export_columns_rejected() {
    for name in [
        "wrong_columns_rating.csv",
        "wrong_columns_diary.csv",
        "wrong_columns_review.csv",
        "wrong_columns_comments.csv",
    ] {
        assert_eq!(
            parse(name).unwrap_err().code(),
            "WRONG_EXPORT_TYPE",
            "{name}"
        );
    }
}

#[test]
fn invalid_encodings_rejected() {
    for name in ["non_utf8_latin1.csv", "utf16_le.csv"] {
        assert_eq!(parse(name).unwrap_err().code(), "INVALID_UTF8", "{name}");
    }
}

#[test]
fn malformed_and_header_errors() {
    assert_eq!(
        parse("truncated_row.csv").unwrap_err().code(),
        "MALFORMED_CSV"
    );
    assert_eq!(
        parse("unterminated_quote.csv").unwrap_err().code(),
        "MALFORMED_CSV"
    );
    assert_eq!(
        parse("missing_uri_column.csv").unwrap_err().code(),
        "MISSING_COLUMNS"
    );
    assert_eq!(
        parse("duplicate_header_name.csv").unwrap_err().code(),
        "INVALID_HEADER"
    );
    assert_eq!(
        parse("long_field.csv").unwrap_err().code(),
        "FIELD_TOO_LONG"
    );
}

#[test]
fn uri_normalization_fixtures() {
    let slug = parse("slug_uri.csv").unwrap();
    assert_eq!(slug.films[0].key.dedupe_key, "film:parasite-2019");
    assert_eq!(slug.films[1].key.dedupe_key, "film:another-slug");

    let variants = parse("uri_variants.csv").unwrap();
    let keys: Vec<&str> = variants
        .films
        .iter()
        .map(|f| f.key.dedupe_key.as_str())
        .collect();
    assert_eq!(
        keys,
        vec!["boxd:25ds", "boxd:25dS", "boxd:ws03", "boxd:qf04"]
    );

    let bad = parse("bad_uri_scheme.csv").unwrap();
    assert_eq!(bad.stats.invalid_uri_rows, 4);
    assert!(bad.films.iter().all(|f| f.letterboxd_uri.is_none()));
}

#[test]
fn whitespace_is_trimmed() {
    let parsed = parse("whitespace_fields.csv").unwrap();
    assert_eq!(parsed.films[0].title, "Spaced Title");
    assert_eq!(parsed.films[0].year, Some(1999));
    assert_eq!(parsed.films[1].title, "Another Spaced");
    assert_eq!(parsed.films[1].year, None);
}

#[test]
fn wrong_file_fixtures_rejected() {
    for name in [
        "watched.csv",
        "ratings.csv",
        "diary.csv",
        "reviews.csv",
        "comments.csv",
        "profile.csv",
    ] {
        assert_eq!(
            parse_as(name, name).unwrap_err().code(),
            "WRONG_EXPORT_TYPE",
            "{name}"
        );
    }
    assert_eq!(
        parse_watchlist(&fixture("deleted_sample.csv"), "deleted/deleted_sample.csv")
            .unwrap_err()
            .code(),
        "WRONG_EXPORT_TYPE"
    );
    assert_eq!(
        parse_watchlist(
            &fixture("orphaned_sample.csv"),
            "orphaned/orphaned_sample.csv"
        )
        .unwrap_err()
        .code(),
        "WRONG_EXPORT_TYPE"
    );
    assert_eq!(
        parse_watchlist(&fixture("watched.csv"), "likes/films.csv")
            .unwrap_err()
            .code(),
        "WRONG_EXPORT_TYPE"
    );
    assert_eq!(
        parse("lists_sample.csv").unwrap_err().code(),
        "MISSING_COLUMNS"
    );
}

#[test]
fn cross_namespace_and_case_sensitive_matching() {
    let slug = parse("cross_namespace_slug.csv").unwrap();
    let code = parse("cross_namespace_code.csv").unwrap();
    assert_eq!(slug.films[0].key.dedupe_key, "film:parasite-2019");
    assert_eq!(code.films[0].key.dedupe_key, "boxd:para19");
    assert!(slug.films[0].key.matches(&code.films[0].key));

    let different = parse("same_titleyear_different_codes.csv").unwrap();
    assert_eq!(different.films.len(), 2);
    assert!(!different.films[0].key.matches(&different.films[1].key));

    let typed = FilmKey::new(Some("https://boxd.it/rmkA"), "Remake Test", Some(2000));
    assert!(is_strict_watchlist_uri("https://boxd.it/rmkA"));
    assert_eq!(typed.dedupe_key, "boxd:rmkA");
}

#[test]
fn renamed_file_guardrails() {
    let accepted = parse_as(
        "watchlist-synthetic-user-2026-12-22.csv",
        "watchlist-synthetic-user-2026-12-22.csv",
    )
    .unwrap();
    assert!(!accepted.stats.requires_confirmation);

    for name in ["my-watchlist.csv", "export.csv"] {
        let parsed = parse_as(name, name).unwrap();
        assert!(parsed.stats.requires_confirmation, "{name}");
    }

    assert_eq!(
        parse_as("renamed_extra_column.csv", "renamed_extra_column.csv")
            .unwrap_err()
            .code(),
        "INVALID_HEADER"
    );
    for name in [
        "renamed_bad_uri.csv",
        "renamed_bad_date.csv",
        "renamed_bad_year.csv",
        "renamed_blank_name.csv",
    ] {
        assert_eq!(
            parse_as(name, name).unwrap_err().code(),
            "WRONG_EXPORT_TYPE",
            "{name}"
        );
    }
}

#[test]
fn xss_and_formula_titles_kept_literal() {
    let xss = parse("xss_titles.csv").unwrap();
    assert_eq!(xss.films.len(), 4);
    assert_eq!(xss.films[0].title, "<script>window.__xss=1</script>");
    assert_eq!(xss.films[2].title, "\"><svg/onload=alert(1)>");

    let formula = parse("formula_injection_titles.csv").unwrap();
    assert_eq!(
        formula.films[0].title,
        "=HYPERLINK(\"http://example.invalid\")"
    );
}
