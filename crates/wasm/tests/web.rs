use js_sys::{Array, Uint8Array};
use serde_json::Value;
use wasm_bindgen::JsValue;
use toolboxd_wasm::{capabilities, compare_watchlists, parse_watchlist, pick_random};
use wasm_bindgen_test::wasm_bindgen_test;

const VALID_SMALL: &[u8] = include_bytes!("../../../fixtures/csv/valid_small.csv");
const GROUP_ALICE: &[u8] = include_bytes!("../../../fixtures/csv/group_alice.csv");
const GROUP_BOB: &[u8] = include_bytes!("../../../fixtures/csv/group_bob.csv");
const GROUP_CAROL: &[u8] = include_bytes!("../../../fixtures/csv/group_carol.csv");

fn parse_json(raw: &str) -> Value {
    serde_json::from_str(raw).expect("valid JSON response")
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
fn seeded_pick_is_reproducible() {
    let options = r#"{"sample_count":2,"seed":"123456789"}"#;
    let first = pick_random(VALID_SMALL, "watchlist.csv", options);
    let second = pick_random(VALID_SMALL, "watchlist.csv", options);
    assert_eq!(first, second);
    let value = parse_json(&first);
    assert_eq!(value["seed"], "123456789");
    assert_eq!(value["results"].as_array().map(|a| a.len()), Some(2));
}

#[wasm_bindgen_test]
fn invalid_options_return_error_envelope() {
    let json = pick_random(VALID_SMALL, "watchlist.csv", r#"{"sample_count":99}"#);
    let value = parse_json(&json);
    assert_eq!(value["error"]["code"], "INVALID_OPTIONS");
}

#[wasm_bindgen_test]
fn compare_watchlists_produces_expected_overlap() {
    let files = Array::new();
    for bytes in [GROUP_ALICE, GROUP_BOB, GROUP_CAROL] {
        let array = Uint8Array::new_with_length(bytes.len() as u32);
        array.copy_from(bytes);
        files.push(&JsValue::from(array));
    }
    let labels = Array::new();
    for label in ["Alice", "Bob", "Carol"] {
        labels.push(&JsValue::from_str(label));
    }
    let json = compare_watchlists(files, labels, r#"{"threshold":2}"#);
    let value = parse_json(&json);
    assert_eq!(value["threshold"], 2);
    assert_eq!(value["participant_count"], 3);
    assert_eq!(value["match_count"], 3);
    assert_eq!(value["matches"][0]["title"], "Charlie Meridian");
    assert_eq!(value["matches"][0]["overlap_count"], 3);
    assert_eq!(value["participants"][0]["label"], "Alice");
    assert_eq!(value["participants"][0]["index"], 0);
}

#[wasm_bindgen_test]
fn capabilities_returns_limits() {
    let value = parse_json(&capabilities());
    assert_eq!(value["max_file_bytes"], 2 * 1024 * 1024);
    assert_eq!(value["max_files_group"], 10);
    assert_eq!(value["default_threshold"], 2);
}
