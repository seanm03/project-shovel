use js_sys::{Array, Uint8Array};
use serde_json::Value;
use toolboxd_wasm::{
    capabilities, compare_watchlists, count_eligible, parse_watchlist, pick_random,
};
use wasm_bindgen::JsValue;
use wasm_bindgen_test::wasm_bindgen_test;

const VALID_SMALL: &[u8] = include_bytes!("../../../fixtures/csv/valid_small.csv");
const GROUP_ALICE: &[u8] = include_bytes!("../../../fixtures/csv/group_alice.csv");
const GROUP_BOB: &[u8] = include_bytes!("../../../fixtures/csv/group_bob.csv");
const GROUP_CAROL: &[u8] = include_bytes!("../../../fixtures/csv/group_carol.csv");
const MY_WATCHLIST: &[u8] = include_bytes!("../../../fixtures/csv/my-watchlist.csv");

fn parse_json(raw: &str) -> Value {
    serde_json::from_str(raw).expect("valid JSON response")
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
    let zero = count_eligible(
        VALID_SMALL,
        "watchlist.csv",
        r#"{"filters":{"title_contains":"no-such-title"}}"#,
    );
    assert_eq!(parse_json(&zero), 0);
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
