use js_sys::{Array, Uint8Array};
use serde_json::Value;
use toolboxd_wasm::{
    capabilities, compare_watchlists, count_eligible, count_eligible_with_metadata,
    list_metadata_candidates, parse_watchlist, pick_random, pick_random_with_metadata,
    tmdb_prepare_lookup, tmdb_resolve_details, tmdb_resolve_search,
};
use wasm_bindgen::JsValue;
use wasm_bindgen_test::wasm_bindgen_test;

const VALID_SMALL: &[u8] = include_bytes!("../../../fixtures/csv/valid_small.csv");
const GROUP_ALICE: &[u8] = include_bytes!("../../../fixtures/csv/group_alice.csv");
const GROUP_BOB: &[u8] = include_bytes!("../../../fixtures/csv/group_bob.csv");
const GROUP_CAROL: &[u8] = include_bytes!("../../../fixtures/csv/group_carol.csv");
const MY_WATCHLIST: &[u8] = include_bytes!("../../../fixtures/csv/my-watchlist.csv");

/// Inline watchlist with a duplicate URI, a missing year, and CSV order that
/// differs from dedupe-key order.
const CANDIDATE_CSV: &[u8] = b"Date,Name,Year,Letterboxd URI\n2024-01-05,Second Wind,2002,https://boxd.it/bb02\n2024-01-06,First Light,2001,https://boxd.it/aa01\n2024-01-07,Duplicate Wind,2009,https://boxd.it/bb02\n2024-01-08,No Year Film,,https://boxd.it/nn02\n2024-01-09,Fourth Estate,2004,https://boxd.it/dd04\n";

/// Inline metadata map matching `VALID_SMALL` keys plus one unknown key.
const METADATA_MAP: &str = r#"{
    "boxd:aa01": {
        "tmdb_id": 101,
        "runtime_minutes": 120,
        "genres": [{"id": 28, "name": "Action"}],
        "director": "Director A",
        "tagline": "Tagline A",
        "overview": "Overview A",
        "poster_url": "https://image.tmdb.org/t/p/w500/aa01.jpg",
        "poster_thumb_url": "https://image.tmdb.org/t/p/w342/aa01.jpg"
    },
    "boxd:bb02": {
        "tmdb_id": 102,
        "runtime_minutes": 95,
        "genres": [{"id": 35, "name": "Comedy"}]
    },
    "boxd:dd04": {
        "tmdb_id": 103,
        "runtime_minutes": 140,
        "genres": [{"id": 18, "name": "Drama"}]
    },
    "unknown:key": {
        "tmdb_id": 999,
        "runtime_minutes": 60,
        "genres": [{"id": 27, "name": "Horror"}]
    }
}"#;

fn parse_json(raw: &str) -> Value {
    serde_json::from_str(raw).expect("valid JSON response")
}

fn many_films_csv(count: usize) -> Vec<u8> {
    let mut csv = String::from("Date,Name,Year,Letterboxd URI\n");
    for index in 0..count {
        csv.push_str(&format!(
            "2024-01-05,Film {index:03},2001,https://boxd.it/m{index:03}\n"
        ));
    }
    csv.into_bytes()
}

fn candidate_keys(value: &Value) -> Vec<&str> {
    value["films"]
        .as_array()
        .expect("films array")
        .iter()
        .filter_map(|film| film["key"].as_str())
        .collect()
}

fn js_bytes(bytes: &[u8]) -> JsValue {
    let array = Uint8Array::new_with_length(bytes.len() as u32);
    array.copy_from(bytes);
    JsValue::from(array)
}

fn js_strings(values: &[&str]) -> Array {
    let array = Array::new();
    for value in values {
        array.push(&JsValue::from_str(value));
    }
    array
}

#[wasm_bindgen_test]
fn parse_valid_fixture_returns_stats() {
    let json = parse_watchlist(VALID_SMALL, "watchlist.csv");
    let value = parse_json(&json);
    assert_eq!(value["unique_film_count"], 5);
    assert_eq!(value["row_count"], 5);
    assert_eq!(value["requires_confirmation"], false);
    assert!(value["error"].is_null());
}

#[wasm_bindgen_test]
fn parse_wrong_file_returns_error_envelope() {
    let json = parse_watchlist(VALID_SMALL, "watched.csv");
    let value = parse_json(&json);
    assert_eq!(value["error"]["code"], "WRONG_EXPORT_TYPE");
    assert!(value["error"]["message"].is_string());
}

#[wasm_bindgen_test]
fn seeded_pick_is_reproducible_and_matches_golden_order() {
    let options = r#"{"sample_count":2,"seed":"123456789"}"#;
    let first = pick_random(VALID_SMALL, "watchlist.csv", options);
    let second = pick_random(VALID_SMALL, "watchlist.csv", options);
    assert_eq!(first, second);
    let value = parse_json(&first);
    assert_eq!(value["seed"], "123456789");
    assert_eq!(value["results"].as_array().map(|a| a.len()), Some(2));
    assert_eq!(value["results"][0]["title"], "Second Wind");
    assert_eq!(value["results"][1]["title"], "Fifth Element");
}

#[wasm_bindgen_test]
fn unseeded_pick_returns_decimal_seed() {
    let json = pick_random(VALID_SMALL, "watchlist.csv", "{}");
    let value = parse_json(&json);
    let seed = value["seed"].as_str().expect("seed is a string");
    assert!(!seed.is_empty() && seed.chars().all(|c| c.is_ascii_digit()));
    assert_eq!(value["results"].as_array().map(|a| a.len()), Some(1));
}

#[wasm_bindgen_test]
fn invalid_options_return_error_envelope() {
    let json = pick_random(VALID_SMALL, "watchlist.csv", r#"{"sample_count":99}"#);
    let value = parse_json(&json);
    assert_eq!(value["error"]["code"], "INVALID_OPTIONS");
}

#[wasm_bindgen_test]
fn count_eligible_reports_filtered_total() {
    let json = count_eligible(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"filters":{"year_from":2003,"year_to":2004}}"#,
    );
    assert_eq!(parse_json(&json), 2);
    let removed_title_filter = count_eligible(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"filters":{"title_contains":"no-such-title"}}"#,
    );
    assert_eq!(
        parse_json(&removed_title_filter)["error"]["code"],
        "INVALID_OPTIONS"
    );
    let invalid = count_eligible(VALID_SMALL, "watched.csv", "{}");
    assert_eq!(parse_json(&invalid)["error"]["code"], "WRONG_EXPORT_TYPE");
}

#[wasm_bindgen_test]
fn compare_watchlists_produces_expected_overlap() {
    let files = Array::new();
    for bytes in [GROUP_ALICE, GROUP_BOB, GROUP_CAROL] {
        files.push(&js_bytes(bytes));
    }
    let labels = js_strings(&["Alice", "Bob", "Carol"]);
    let filenames = js_strings(&[
        "watchlist-alice.csv",
        "watchlist-bob.csv",
        "watchlist-carol.csv",
    ]);
    let json = compare_watchlists(files, labels, filenames, r#"{"threshold":2}"#);
    let value = parse_json(&json);
    assert_eq!(value["threshold"], 2);
    assert_eq!(value["participant_count"], 3);
    assert_eq!(value["match_count"], 3);
    assert_eq!(value["matches"][0]["title"], "Charlie Meridian");
    assert_eq!(value["matches"][0]["overlap_count"], 3);
    assert_eq!(value["participants"][0]["label"], "Alice");
    assert_eq!(value["participants"][0]["index"], 0);
    assert_eq!(
        value["participants"][0]["filename_display"],
        "watchlist-alice.csv"
    );
    assert_eq!(value["participants"][0]["requires_confirmation"], false);
}

#[wasm_bindgen_test]
fn compare_watchlists_uses_real_filenames_and_strict_renamed_checks() {
    let files = Array::new();
    files.push(&js_bytes(GROUP_ALICE));
    files.push(&js_bytes(MY_WATCHLIST));
    let labels = js_strings(&["Alice", "Renamed"]);
    let filenames = js_strings(&["watchlist-alice.csv", "my-watchlist.csv"]);
    let json = compare_watchlists(files, labels, filenames, "{}");
    let value = parse_json(&json);
    assert_eq!(
        value["participants"][1]["filename_display"],
        "my-watchlist.csv"
    );
    assert_eq!(value["participants"][1]["requires_confirmation"], true);

    let files = Array::new();
    files.push(&js_bytes(GROUP_ALICE));
    files.push(&js_bytes(MY_WATCHLIST));
    let json = compare_watchlists(
        files,
        js_strings(&["Alice", "Renamed"]),
        js_strings(&["watchlist-alice.csv", "watched.csv"]),
        "{}",
    );
    let value = parse_json(&json);
    assert_eq!(value["error"]["code"], "WRONG_EXPORT_TYPE");
}

#[wasm_bindgen_test]
fn compare_watchlists_validates_boundaries_before_copying_files() {
    let one_file = Array::new();
    one_file.push(&js_bytes(GROUP_ALICE));
    let json = compare_watchlists(
        one_file,
        js_strings(&["Alice"]),
        js_strings(&["watchlist-alice.csv"]),
        "{}",
    );
    assert_eq!(
        parse_json(&json)["error"]["code"],
        "INSUFFICIENT_PARTICIPANTS"
    );

    let files = Array::new();
    files.push(&js_bytes(GROUP_ALICE));
    files.push(&js_bytes(GROUP_BOB));
    let json = compare_watchlists(
        files,
        js_strings(&["Alice", "Bob"]),
        js_strings(&["watchlist-alice.csv"]),
        "{}",
    );
    assert_eq!(parse_json(&json)["error"]["code"], "INVALID_MULTIPART");

    let files = Array::new();
    files.push(&js_bytes(GROUP_ALICE));
    files.push(&js_bytes(GROUP_BOB));
    let json = compare_watchlists(
        files,
        js_strings(&["Alice", "Bob"]),
        js_strings(&["watchlist-alice.csv", "watchlist-bob.csv"]),
        "{}",
    );
    assert_eq!(parse_json(&json)["participant_count"], 2);

    let files = Array::new();
    files.push(&js_bytes(GROUP_ALICE));
    files.push(&JsValue::from_str("not bytes"));
    let json = compare_watchlists(
        files,
        js_strings(&["Alice", "Bob"]),
        js_strings(&["watchlist-alice.csv", "watchlist-bob.csv"]),
        "{}",
    );
    assert_eq!(parse_json(&json)["error"]["code"], "INVALID_MULTIPART");

    let files = Array::new();
    files.push(&js_bytes(GROUP_ALICE));
    files.push(&js_bytes(GROUP_BOB));
    let json = compare_watchlists(
        files,
        Array::new(),
        js_strings(&["watchlist-alice.csv", "watchlist-bob.csv"]),
        "{}",
    );
    assert_eq!(parse_json(&json)["error"]["code"], "LABEL_COUNT_MISMATCH");

    let files = Array::new();
    files.push(&js_bytes(GROUP_ALICE));
    files.push(&js_bytes(GROUP_BOB));
    let json = compare_watchlists(
        files,
        js_strings(&["Alice", "Bob"]),
        js_strings(&["watchlist-alice.csv", "watchlist-bob.csv"]),
        "{}",
    );
    assert_eq!(parse_json(&json)["match_count"], 3);
}

#[wasm_bindgen_test]
fn capabilities_returns_limits() {
    let value = parse_json(&capabilities());
    assert_eq!(value["max_file_bytes"], 2 * 1024 * 1024);
    assert_eq!(value["max_files_group"], 10);
    assert_eq!(value["default_threshold"], 2);
}

#[wasm_bindgen_test]
fn metadata_candidates_preserve_csv_order_and_dedupe() {
    let value = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        "{}",
    ));
    assert_eq!(value["total_candidates"], 4);
    assert_eq!(value["max_candidates"], 10_000);
    let films = value["films"].as_array().expect("films array");
    assert_eq!(films.len(), 4);
    assert_eq!(
        candidate_keys(&value),
        vec!["boxd:bb02", "boxd:aa01", "boxd:nn02", "boxd:dd04"]
    );
    assert_eq!(films[0]["title"], "Second Wind");
    assert_eq!(films[0]["year"], 2002);
    assert_eq!(films[1]["title"], "First Light");
    assert_eq!(films[1]["year"], 2001);
    assert!(films[2]["year"].is_null());
    assert!(films[0].get("runtime_minutes").is_none());

    // Sample count and seed are random-picker options; candidate listing
    // ignores them and returns every matching unique film.
    let with_random_options = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        r#"{"sample_count":2,"seed":"123456789"}"#,
    ));
    assert_eq!(with_random_options["total_candidates"], 4);
}

#[wasm_bindgen_test]
fn metadata_candidates_apply_csv_native_filters() {
    let year_range = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        r#"{"filters":{"year_from":2001,"year_to":2004}}"#,
    ));
    assert_eq!(year_range["total_candidates"], 3);
    assert_eq!(
        candidate_keys(&year_range),
        vec!["boxd:bb02", "boxd:aa01", "boxd:dd04"]
    );

    let decades = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        r#"{"filters":{"decades":[2000]}}"#,
    ));
    assert_eq!(decades["total_candidates"], 3);

    let removed_title_filter = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        r#"{"filters":{"title_contains":"wind"}}"#,
    ));
    assert_eq!(removed_title_filter["error"]["code"], "INVALID_OPTIONS");

    let no_match = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        r#"{"filters":{"year_from":1800,"year_to":1801}}"#,
    ));
    assert_eq!(no_match["total_candidates"], 0);
    assert_eq!(no_match["films"].as_array().map(Vec::len), Some(0));

    // Missing years are excluded once a year constraint is active.
    let missing_year = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        r#"{"filters":{"year_from":1900}}"#,
    ));
    assert_eq!(missing_year["total_candidates"], 3);
    assert_eq!(
        candidate_keys(&missing_year),
        vec!["boxd:bb02", "boxd:aa01", "boxd:dd04"]
    );
}

#[wasm_bindgen_test]
fn metadata_candidates_reject_metadata_filters_and_invalid_options() {
    for options in [
        r#"{"filters":{"runtime_from":90}}"#,
        r#"{"filters":{"runtime_to":120}}"#,
        r#"{"filters":{"genres":[28]}}"#,
        r#"{"filters":{"genres":[]}}"#,
    ] {
        let value = parse_json(&list_metadata_candidates(
            CANDIDATE_CSV,
            "watchlist.csv",
            options,
        ));
        assert_eq!(
            value["error"]["code"], "INVALID_OPTIONS",
            "runtime and genre filters must be rejected: {options}"
        );
        assert_eq!(
            value["error"]["message"],
            "Invalid options: runtime and genre filters are applied after metadata lookup"
        );
    }

    let invalid_filter = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        r#"{"filters":{"year_from":2004,"year_to":2000}}"#,
    ));
    assert_eq!(invalid_filter["error"]["code"], "INVALID_OPTIONS");

    let bad_json = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        "{not json",
    ));
    assert_eq!(bad_json["error"]["code"], "INVALID_OPTIONS");

    let oversized_options = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watchlist.csv",
        &" ".repeat(16 * 1024 + 1),
    ));
    assert_eq!(oversized_options["error"]["code"], "INVALID_OPTIONS");

    let wrong_file = parse_json(&list_metadata_candidates(
        CANDIDATE_CSV,
        "watched.csv",
        "{}",
    ));
    assert_eq!(wrong_file["error"]["code"], "WRONG_EXPORT_TYPE");
}

#[wasm_bindgen_test]
fn metadata_candidates_list_past_the_previous_250_candidate_cap() {
    let csv = many_films_csv(251);
    let value = parse_json(&list_metadata_candidates(&csv, "watchlist.csv", "{}"));
    assert_eq!(value["total_candidates"], 251);
    assert_eq!(value["max_candidates"], 10_000);
    let films = value["films"].as_array().expect("films array");
    assert_eq!(films.len(), 251);
    assert_eq!(films[0]["key"], "boxd:m000");
    assert_eq!(films[249]["key"], "boxd:m249");
    assert_eq!(films[250]["key"], "boxd:m250");
}

#[wasm_bindgen_test]
fn metadata_count_applies_runtime_and_genre_filters_and_excludes_missing_entries() {
    let count = |options: &str, metadata: &str| {
        parse_json(&count_eligible_with_metadata(
            VALID_SMALL,
            "watchlist.csv",
            options,
            metadata,
        ))
    };

    // No metadata constraints: metadata presence never excludes films.
    assert_eq!(count("{}", METADATA_MAP), 5);
    assert_eq!(count("{}", ""), 5);

    // Runtime 90..140: aa01 (120), bb02 (95), dd04 (140). cc03 and ee05 have
    // no metadata entry and are excluded while a runtime constraint is active.
    assert_eq!(
        count(
            r#"{"filters":{"runtime_from":90,"runtime_to":140}}"#,
            METADATA_MAP
        ),
        3
    );
    assert_eq!(count(r#"{"filters":{"runtime_to":100}}"#, METADATA_MAP), 1);

    // Genres are OR-ed: Action (28) and Drama (18) match aa01 and dd04.
    assert_eq!(count(r#"{"filters":{"genres":[28,18]}}"#, METADATA_MAP), 2);
    // Genre 27 only exists under an unknown key, which is ignored.
    assert_eq!(count(r#"{"filters":{"genres":[27]}}"#, METADATA_MAP), 0);

    // CSV-native and metadata filters combine with AND semantics.
    assert_eq!(
        count(
            r#"{"filters":{"year_to":2003,"runtime_from":100}}"#,
            METADATA_MAP
        ),
        1
    );

    // Runtime and genre constraints require a non-empty metadata map.
    assert_eq!(
        count(r#"{"filters":{"runtime_from":90}}"#, "{}")["error"]["code"],
        "INVALID_OPTIONS"
    );
    assert_eq!(
        count(r#"{"filters":{"genres":[28]}}"#, "  ")["error"]["code"],
        "INVALID_OPTIONS"
    );

    let wrong_file = parse_json(&count_eligible_with_metadata(
        VALID_SMALL,
        "watched.csv",
        "{}",
        METADATA_MAP,
    ));
    assert_eq!(wrong_file["error"]["code"], "WRONG_EXPORT_TYPE");
}

#[wasm_bindgen_test]
fn metadata_count_and_pick_reject_invalid_metadata_maps() {
    let invalid_maps = [
        "{not json".to_owned(),
        r#"{"boxd:aa01":{"runtime_minutes":90}}"#.to_owned(),
        r#"{"boxd:aa01":{"tmdb_id":1,"runtime_minutes":0}}"#.to_owned(),
        r#"{"boxd:aa01":{"tmdb_id":1,"genres":[{"id":999,"name":"Unknown"}]}}"#.to_owned(),
        r#"{"boxd:aa01":{"tmdb_id":1,"genres":[{"id":28,"name":"Action!"}]}}"#.to_owned(),
        r#"{"boxd:aa01":{"tmdb_id":1,"poster_url":"https://evil.example/poster.jpg"}}"#.to_owned(),
        r#"{"boxd:aa01":{"tmdb_id":1,"poster_thumb_url":"https://image.tmdb.org/t/p/w780/aa01.jpg"}}"#
            .to_owned(),
        " ".repeat(512 * 1024 + 1),
    ];
    for metadata in &invalid_maps {
        let counted = parse_json(&count_eligible_with_metadata(
            VALID_SMALL,
            "watchlist.csv",
            "{}",
            metadata,
        ));
        assert_eq!(
            counted["error"]["code"], "INVALID_OPTIONS",
            "count should reject invalid metadata"
        );
        let picked = parse_json(&pick_random_with_metadata(
            VALID_SMALL,
            "watchlist.csv",
            r#"{"sample_count":1,"seed":"1"}"#,
            metadata,
        ));
        assert_eq!(
            picked["error"]["code"], "INVALID_OPTIONS",
            "pick should reject invalid metadata"
        );
    }

    let oversized = parse_json(&count_eligible_with_metadata(
        VALID_SMALL,
        "watchlist.csv",
        "{}",
        &" ".repeat(512 * 1024 + 1),
    ));
    assert_eq!(
        oversized["error"]["message"],
        "Invalid options: metadata payload is too large"
    );
}

#[wasm_bindgen_test]
fn metadata_pick_preserves_seeded_selection_and_attaches_metadata() {
    let options = r#"{"sample_count":2,"seed":"123456789"}"#;
    let baseline_raw = pick_random(VALID_SMALL, "watchlist.csv", options);
    let baseline = parse_json(&baseline_raw);
    let raw = pick_random_with_metadata(VALID_SMALL, "watchlist.csv", options, METADATA_MAP);
    let value = parse_json(&raw);
    assert_eq!(value["seed"], "123456789");
    assert_eq!(value["seed"], baseline["seed"]);
    assert_eq!(value["sample_count"], 2);
    assert_eq!(value["eligible_count"], 5);
    assert_eq!(value["results"].as_array().map(Vec::len), Some(2));
    assert_eq!(value["results"][0]["title"], "Second Wind");
    assert_eq!(
        value["results"][0]["title"],
        baseline["results"][0]["title"]
    );
    assert_eq!(value["results"][0]["metadata"]["tmdb_id"], 102);
    assert_eq!(value["results"][0]["metadata"]["runtime_minutes"], 95);
    assert_eq!(value["results"][0]["metadata"]["genres"][0]["id"], 35);
    assert_eq!(value["results"][0]["metadata"]["overview"], Value::Null);
    assert_eq!(value["results"][1]["title"], "Fifth Element");
    assert_eq!(
        value["results"][1]["title"],
        baseline["results"][1]["title"]
    );
    // Fifth Element has no metadata entry: the field is omitted entirely.
    assert!(value["results"][1].get("metadata").is_none());
    assert!(!baseline_raw.contains("metadata"));

    // An empty metadata map without metadata constraints keeps legacy output.
    let empty_map = pick_random_with_metadata(VALID_SMALL, "watchlist.csv", options, "{}");
    let empty_value = parse_json(&empty_map);
    assert_eq!(empty_value["results"][0]["title"], "Second Wind");
    assert!(!empty_map.contains("metadata"));

    let invalid_options = parse_json(&pick_random_with_metadata(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"sample_count":0}"#,
        METADATA_MAP,
    ));
    assert_eq!(invalid_options["error"]["code"], "INVALID_OPTIONS");
}

#[wasm_bindgen_test]
fn metadata_pick_filters_by_runtime_and_genres_before_sampling() {
    let genres = parse_json(&pick_random_with_metadata(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"sample_count":2,"seed":"123456789","filters":{"genres":[28,18]}}"#,
        METADATA_MAP,
    ));
    assert_eq!(genres["eligible_count"], 2);
    let results = genres["results"].as_array().expect("results array");
    assert_eq!(results.len(), 2);
    for result in results {
        let title = result["title"].as_str().expect("title string");
        assert!(
            matches!(title, "First Light" | "Fourth Estate"),
            "unexpected picked title: {title}"
        );
        assert!(result["metadata"].is_object());
    }
    // Unconditional passthrough assertion for the non-null overview value.
    let first_light = results
        .iter()
        .find(|result| result["title"] == "First Light")
        .expect("First Light is sampled in the genre-filtered pick");
    assert_eq!(first_light["metadata"]["overview"], "Overview A");

    let runtime = parse_json(&pick_random_with_metadata(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"sample_count":1,"seed":"7","filters":{"runtime_to":100}}"#,
        METADATA_MAP,
    ));
    assert_eq!(runtime["eligible_count"], 1);
    assert_eq!(runtime["results"][0]["title"], "Second Wind");
    assert_eq!(runtime["results"][0]["metadata"]["runtime_minutes"], 95);

    let missing_metadata = parse_json(&pick_random_with_metadata(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"sample_count":1,"seed":"7","filters":{"runtime_to":100}}"#,
        "{}",
    ));
    assert_eq!(missing_metadata["error"]["code"], "INVALID_OPTIONS");

    let insufficient = parse_json(&pick_random_with_metadata(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"sample_count":3,"seed":"7","filters":{"genres":[28,18]}}"#,
        METADATA_MAP,
    ));
    assert_eq!(insufficient["error"]["code"], "INSUFFICIENT_ELIGIBLE_FILMS");
}

#[wasm_bindgen_test]
fn tmdb_prepare_builds_search_url_and_handles_unusable_titles() {
    let value = parse_json(&tmdb_prepare_lookup("  Dune  ", Some(2001)));
    assert_eq!(value["kind"], "search");
    assert_eq!(
        value["url"],
        "https://api.themoviedb.org/3/search/movie?query=dune&include_adult=false&language=en-US&page=1&year=2001"
    );

    let no_year = parse_json(&tmdb_prepare_lookup("First Light", None));
    assert_eq!(no_year["kind"], "search");
    let url = no_year["url"].as_str().expect("search url");
    assert!(url.starts_with("https://api.themoviedb.org/3/search/movie?query=first"));
    assert!(url.contains("include_adult=false"));
    assert!(url.contains("language=en-US"));
    assert!(url.contains("page=1"));
    assert!(!url.contains("year="));

    let blank = parse_json(&tmdb_prepare_lookup("   \u{feff} ", Some(2001)));
    assert_eq!(
        blank,
        serde_json::json!({"kind": "done", "status": "unmatched"})
    );

    let too_long = "a".repeat(201);
    let long = parse_json(&tmdb_prepare_lookup(&too_long, None));
    assert_eq!(
        long,
        serde_json::json!({"kind": "done", "status": "unmatched"})
    );

    let at_limit = "b".repeat(200);
    let limit = parse_json(&tmdb_prepare_lookup(&at_limit, None));
    assert_eq!(limit["kind"], "search");
}

#[wasm_bindgen_test]
fn tmdb_resolve_search_returns_details_retry_and_terminal_decisions() {
    let search = r#"{
        "page": 1,
        "results": [
            {"id": 840, "title": "Dune", "release_date": "1984-12-14"},
            {"id": 438631, "title": "Dune", "original_title": "Dune", "release_date": "2021-09-15"}
        ],
        "total_results": 2
    }"#;
    let details = parse_json(&tmdb_resolve_search(search, "Dune", Some(2021)));
    assert_eq!(details["kind"], "details");
    assert_eq!(details["tmdb_id"], 438631);
    assert_eq!(
        details["details_url"],
        "https://api.themoviedb.org/3/movie/438631?language=en-US&append_to_response=credits"
    );
    assert_eq!(details["expected_year"], 2021);

    let retry = parse_json(&tmdb_resolve_search(
        r#"{"results":[],"total_results":0}"#,
        "  Dune ",
        Some(2021),
    ));
    assert_eq!(retry["kind"], "retry_without_year");
    assert_eq!(
        retry["url"],
        "https://api.themoviedb.org/3/search/movie?query=dune&include_adult=false&language=en-US&page=1"
    );

    let without_year = parse_json(&tmdb_resolve_search(
        r#"{"results":[{"id": 438631, "title": "Dune", "release_date": "2021-09-15"}],"total_results": 1}"#,
        "Dune",
        None,
    ));
    assert_eq!(without_year["kind"], "details");
    assert_eq!(without_year["tmdb_id"], 438631);
    assert_eq!(without_year["expected_year"], Value::Null);
    assert!(
        without_year
            .as_object()
            .is_some_and(|object| object.contains_key("expected_year"))
    );

    let original_title = parse_json(&tmdb_resolve_search(
        r#"{"results":[{"id": 438631, "title": "Dune: Part One", "original_title": "Dune", "release_date": "2021-09-15"}],"total_results": 1}"#,
        "Dune",
        Some(2021),
    ));
    assert_eq!(original_title["kind"], "details");
    assert_eq!(original_title["tmdb_id"], 438631);

    let hidden_pages = parse_json(&tmdb_resolve_search(
        r#"{"results":[{"id": 438631, "title": "Dune", "release_date": "2021-09-15"}],"total_results": 5}"#,
        "Dune",
        None,
    ));
    assert_eq!(hidden_pages["kind"], "done");
    assert_eq!(hidden_pages["status"], "ambiguous");

    let year_mismatch = parse_json(&tmdb_resolve_search(
        r#"{"results":[{"id": 840, "title": "Dune", "release_date": "1984-12-14"}],"total_results": 1}"#,
        "Dune",
        Some(2021),
    ));
    assert_eq!(year_mismatch["kind"], "done");
    assert_eq!(year_mismatch["status"], "year_mismatch");

    let ambiguous = parse_json(&tmdb_resolve_search(
        r#"{"results":[{"id": 1, "title": "Dune", "release_date": "2021-01-01"},{"id": 2, "title": "Dune", "release_date": "2021-10-22"}],"total_results": 2}"#,
        "Dune",
        Some(2021),
    ));
    assert_eq!(ambiguous["kind"], "done");
    assert_eq!(ambiguous["status"], "ambiguous");

    let unmatched = parse_json(&tmdb_resolve_search(
        r#"{"results":[{"id": 3, "title": "Other Film", "release_date": "2021-01-01"}],"total_results": 1}"#,
        "Dune",
        Some(2021),
    ));
    assert_eq!(unmatched["kind"], "done");
    assert_eq!(unmatched["status"], "unmatched");
}

#[wasm_bindgen_test]
fn tmdb_resolve_search_errors_use_standard_error_envelope() {
    let bad = parse_json(&tmdb_resolve_search(
        "{not json",
        "Secret Title",
        Some(2021),
    ));
    assert_eq!(bad["error"]["code"], "INVALID_OPTIONS");
    assert!(bad.get("kind").is_none());
    let message = bad["error"]["message"].as_str().expect("error message");
    assert!(!message.contains("Secret Title"));

    let mut oversized = String::from(r#"{"results":[],"total_results":0}"#);
    oversized.push_str(&" ".repeat(512 * 1024));
    let big = parse_json(&tmdb_resolve_search(&oversized, "Dune", Some(2021)));
    assert_eq!(big["error"]["code"], "INVALID_OPTIONS");
    assert_eq!(
        big["error"]["message"],
        "Invalid options: search response is too large"
    );
}

#[wasm_bindgen_test]
fn tmdb_helpers_sequence_lookup_to_matched_metadata() {
    let prep = parse_json(&tmdb_prepare_lookup("  Dune  ", Some(2021)));
    assert_eq!(prep["kind"], "search");

    let search = r#"{"results":[{"id": 438631, "title": "Dune", "original_title": "Dune", "release_date": "2021-09-15"}],"total_results": 1}"#;
    let decision = parse_json(&tmdb_resolve_search(search, "Dune", Some(2021)));
    assert_eq!(decision["kind"], "details");
    assert_eq!(decision["tmdb_id"], 438631);

    let details = r#"{
        "id": 438631,
        "title": "Dune",
        "original_title": "Dune",
        "release_date": "2021-09-15",
        "runtime": 155,
        "genres": [{"id": 878}, {"id": 18}, {"id": 999}],
        "tagline": "Long live the fighters.",
        "overview": "Long live the fighters.",
        "poster_path": "/d5NXSklXo0qyIYkgV94XAgMIckC.jpg",
        "credits": {"crew": [
            {"job": "Producer", "department": "Production", "name": "Producer Person"},
            {"job": "Director", "department": "Directing", "name": "Denis Villeneuve"}
        ]}
    }"#;
    let resolution = parse_json(&tmdb_resolve_details(details, 438631, "Dune", Some(2021)));
    assert_eq!(resolution["status"], "matched");
    let metadata = &resolution["metadata"];
    assert_eq!(metadata["tmdb_id"], 438631);
    assert_eq!(metadata["runtime_minutes"], 155);
    let genres = metadata["genres"].as_array().expect("genres array");
    assert_eq!(genres.len(), 2);
    assert_eq!(genres[0]["id"], 18);
    assert_eq!(genres[0]["name"], "Drama");
    assert_eq!(genres[1]["id"], 878);
    assert_eq!(genres[1]["name"], "Science Fiction");
    assert_eq!(metadata["director"], "Denis Villeneuve");
    assert_eq!(metadata["tagline"], "Long live the fighters.");
    assert_eq!(metadata["overview"], "Long live the fighters.");
    assert_eq!(
        metadata["poster_url"],
        "https://image.tmdb.org/t/p/w500/d5NXSklXo0qyIYkgV94XAgMIckC.jpg"
    );
    assert_eq!(
        metadata["poster_thumb_url"],
        "https://image.tmdb.org/t/p/w342/d5NXSklXo0qyIYkgV94XAgMIckC.jpg"
    );

    let blank_overview = r#"{"id": 438631, "title": "Dune", "release_date": "2021-09-15", "runtime": 155, "overview": "   "}"#;
    let resolution = parse_json(&tmdb_resolve_details(
        blank_overview,
        438631,
        "Dune",
        Some(2021),
    ));
    assert_eq!(resolution["status"], "matched");
    assert_eq!(resolution["metadata"]["overview"], Value::Null);
}

#[wasm_bindgen_test]
fn tmdb_resolve_details_reports_non_matched_statuses_and_never_errors() {
    let details_with = |title: &str, release_date: &str| {
        serde_json::json!({
            "id": 438631,
            "title": title,
            "release_date": release_date,
            "runtime": 155
        })
        .to_string()
    };

    let unmatched = parse_json(&tmdb_resolve_details(
        &details_with("Dune", "2021-09-15"),
        438631,
        "Dune Part Two",
        Some(2021),
    ));
    assert_eq!(
        unmatched,
        serde_json::json!({"status": "unmatched", "metadata": null})
    );

    let year_mismatch = parse_json(&tmdb_resolve_details(
        &details_with("Dune", "2021-09-15"),
        438631,
        "Dune",
        Some(2020),
    ));
    assert_eq!(
        year_mismatch,
        serde_json::json!({"status": "year_mismatch", "metadata": null})
    );

    let no_year = parse_json(&tmdb_resolve_details(
        &details_with("Dune", "1984-12-14"),
        438631,
        "Dune",
        None,
    ));
    assert_eq!(no_year["status"], "matched");
    assert_eq!(no_year["metadata"]["tmdb_id"], 438631);

    let fallback_id = parse_json(&tmdb_resolve_details(
        r#"{"id": 0, "title": "Dune", "runtime": 0, "poster_path": "/../secret.jpg"}"#,
        555,
        "Dune",
        None,
    ));
    assert_eq!(fallback_id["status"], "matched");
    assert_eq!(fallback_id["metadata"]["tmdb_id"], 555);
    assert!(fallback_id["metadata"]["runtime_minutes"].is_null());
    assert!(fallback_id["metadata"]["poster_url"].is_null());
    assert!(fallback_id["metadata"]["poster_thumb_url"].is_null());

    let malformed = parse_json(&tmdb_resolve_details("{not json", 1, "Dune", None));
    assert_eq!(
        malformed,
        serde_json::json!({"status": "error", "metadata": null})
    );
    assert!(malformed.get("error").is_none());

    let mut oversized = details_with("Dune", "2021-09-15");
    oversized.push_str(&" ".repeat(512 * 1024));
    let too_large = parse_json(&tmdb_resolve_details(
        &oversized,
        438631,
        "Dune",
        Some(2021),
    ));
    assert_eq!(
        too_large,
        serde_json::json!({"status": "error", "metadata": null})
    );
}

#[wasm_bindgen_test]
fn legacy_exports_remain_metadata_free_and_unchanged() {
    let caps = parse_json(&capabilities());
    assert!(caps.get("metadata").is_none());
    assert_eq!(caps["max_sample_count"], 10);
    assert_eq!(caps["max_file_bytes"], 2 * 1024 * 1024);

    let stats = parse_json(&parse_watchlist(VALID_SMALL, "watchlist.csv"));
    assert_eq!(stats["unique_film_count"], 5);
    assert_eq!(stats["row_count"], 5);

    assert_eq!(
        parse_json(&count_eligible(VALID_SMALL, "watchlist.csv", "{}")),
        5
    );
    // The legacy CSV-only count path still rejects metadata-dependent filters.
    let runtime = parse_json(&count_eligible(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"filters":{"runtime_from":90}}"#,
    ));
    assert_eq!(runtime["error"]["code"], "INVALID_OPTIONS");

    let picked_raw = pick_random(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"sample_count":1,"seed":"42"}"#,
    );
    assert!(!picked_raw.contains("metadata"));
    let picked = parse_json(&picked_raw);
    assert_eq!(picked["seed"], "42");
    assert_eq!(picked["results"].as_array().map(Vec::len), Some(1));
    assert!(picked["results"][0].get("metadata").is_none());
}
