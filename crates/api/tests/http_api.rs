mod common;

use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderValue, Method, Request, StatusCode};
use axum::middleware::from_fn;
use axum::routing::get;
use serde_json::json;
use toolboxd_api::ApiConfig;
use toolboxd_api::AppState;
use toolboxd_api::build_router;
use toolboxd_api::build_router_with_state;
use toolboxd_api::middleware::normalize_error_envelopes;
use toolboxd_core::GroupRequestOptions;
use toolboxd_core::MetadataCapabilities;
use toolboxd_core::NativeSeedSource;
use toolboxd_core::ParticipantInput;
use toolboxd_core::RandomRequestOptions;
use toolboxd_core::SeedError;
use toolboxd_core::SeedSource;
use toolboxd_core::capabilities as core_capabilities;
use toolboxd_core::compare_watchlists;
use toolboxd_core::limits::MAX_FILE_BYTES;
use toolboxd_core::limits::MAX_OPTIONS_BYTES;
use toolboxd_core::limits::MAX_ROWS_PER_FILE;
use toolboxd_core::limits::MAX_TOTAL_ROWS_GROUP;
use toolboxd_core::parse_watchlist;
use toolboxd_core::pick_random;
use tower::ServiceBuilder;
use tower_http::timeout::TimeoutLayer;

use common::*;

struct FixedSeed(u64);

impl SeedSource for FixedSeed {
    fn next_seed(&self) -> Result<u64, SeedError> {
        Ok(self.0)
    }
}

struct BlockingSeedSource {
    started: Mutex<mpsc::Sender<()>>,
    release: Arc<(Mutex<bool>, Condvar)>,
}

impl SeedSource for BlockingSeedSource {
    fn next_seed(&self) -> Result<u64, SeedError> {
        {
            let started = self.started.lock().expect("started lock");
            let _ = started.send(());
        }
        let (lock, condvar) = &*self.release;
        let mut released = lock.lock().expect("release lock");
        while !*released {
            released = condvar.wait(released).expect("release wait");
        }
        Ok(777)
    }
}

fn forwarded_request(ip: &'static str) -> Request<Body> {
    let mut request = get_request("/api/v1/health");
    request
        .headers_mut()
        .insert("x-forwarded-for", HeaderValue::from_static(ip));
    request
}

fn parse_request(fixture_name: &str, filename: &str) -> Request<Body> {
    let bytes = fixture(fixture_name);
    let parts = [Part::file(filename, &bytes)];
    multipart_request("/api/v1/watchlist/parse", &parts)
}

fn options_request(path: &str, fixture_name: &str, options: &str) -> Request<Body> {
    let bytes = fixture(fixture_name);
    let parts = [Part::file("watchlist.csv", &bytes), Part::options(options)];
    multipart_request(path, &parts)
}

fn group_request(parts: &[Part], options: Option<&str>) -> Request<Body> {
    let mut all_parts = parts.to_vec();
    if let Some(options) = options {
        all_parts.push(Part::options(options));
    }
    multipart_request("/api/v1/group-watchlist", &all_parts)
}

async fn assert_parse_error(
    fixture_name: &str,
    filename: &str,
    expected_status: StatusCode,
    expected_code: &str,
) {
    let request = parse_request(fixture_name, filename);
    let (status, headers, body) = call_default(request).await;
    assert_error(status, &headers, &body, expected_status, expected_code);
}

#[tokio::test]
async fn health_returns_ok_with_security_headers() {
    let (status, headers, body) = call_default(get_request("/api/v1/health")).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    assert_eq!(json_body(&body), json!({ "status": "ok" }));
    assert_eq!(
        header_value(&headers, "cache-control").as_deref(),
        Some("no-store")
    );
    assert_eq!(
        header_value(&headers, "x-content-type-options").as_deref(),
        Some("nosniff")
    );
    assert_eq!(
        header_value(&headers, "referrer-policy").as_deref(),
        Some("no-referrer")
    );
}

#[tokio::test]
async fn capabilities_matches_core() {
    let (status, headers, body) = call_default(get_request("/api/v1/capabilities")).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    let mut expected_capabilities = core_capabilities();
    expected_capabilities.metadata = Some(MetadataCapabilities::default());
    let expected = serde_json::to_value(expected_capabilities).expect("capabilities serialize");
    assert_eq!(json_body(&body), expected);
    assert_eq!(json_body(&body)["metadata"], json!({ "enabled": false }));
}

#[tokio::test]
async fn parse_valid_watchlist_matches_core_stats() {
    let request = parse_request("valid_small.csv", "watchlist.csv");
    let (status, headers, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    let expected = parse_watchlist(&fixture("valid_small.csv"), "watchlist.csv")
        .expect("core parse")
        .stats;
    assert_eq!(
        json_body(&body),
        serde_json::to_value(expected).expect("stats")
    );
    let parsed = json_body(&body);
    assert_eq!(parsed["row_count"], 5);
    assert_eq!(parsed["requires_confirmation"].as_bool(), Some(false));
}

#[tokio::test]
async fn parse_renamed_watchlist_requires_confirmation_and_basename() {
    let request = parse_request("valid_small.csv", "incoming/my-watchlist.csv");
    let (status, _, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["requires_confirmation"].as_bool(), Some(true));
    assert_eq!(parsed["filename_display"], "my-watchlist.csv");

    let request = parse_request("valid_small.csv", "watchlist-2026.csv");
    let (status, _, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json_body(&body)["requires_confirmation"].as_bool(),
        Some(false)
    );
}

#[tokio::test]
async fn parse_passes_raw_filename_to_core() {
    assert_parse_error(
        "renamed_bad_year.csv",
        "renamed_bad_year.csv",
        StatusCode::BAD_REQUEST,
        "WRONG_EXPORT_TYPE",
    )
    .await;
    assert_parse_error(
        "renamed_extra_column.csv",
        "renamed_extra_column.csv",
        StatusCode::BAD_REQUEST,
        "INVALID_HEADER",
    )
    .await;
}

#[tokio::test]
async fn parse_accepts_utf8_titles() {
    let request = parse_request("unicode_titles.csv", "watchlist.csv");
    let (status, _, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["row_count"], 11);
    assert_eq!(parsed["unique_film_count"], 11);
}

#[tokio::test]
async fn parse_rejects_malformed_and_invalid_inputs() {
    assert_parse_error(
        "unterminated_quote.csv",
        "watchlist.csv",
        StatusCode::BAD_REQUEST,
        "MALFORMED_CSV",
    )
    .await;
    assert_parse_error(
        "truncated_row.csv",
        "watchlist.csv",
        StatusCode::BAD_REQUEST,
        "MALFORMED_CSV",
    )
    .await;
    assert_parse_error(
        "non_utf8_latin1.csv",
        "watchlist.csv",
        StatusCode::BAD_REQUEST,
        "INVALID_UTF8",
    )
    .await;
    assert_parse_error(
        "ratings.csv",
        "ratings.csv",
        StatusCode::BAD_REQUEST,
        "WRONG_EXPORT_TYPE",
    )
    .await;
    assert_parse_error(
        "missing_uri_column.csv",
        "watchlist.csv",
        StatusCode::BAD_REQUEST,
        "MISSING_COLUMNS",
    )
    .await;
}

#[tokio::test]
async fn parse_missing_columns_has_details_and_never_echoes_input() {
    let request = parse_request("missing_uri_column.csv", "secret-file-name.csv");
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "MISSING_COLUMNS",
    );
    let parsed = json_body(&body);
    assert_eq!(parsed["error"]["details"], json!(["Letterboxd URI"]));
    let body_text = text(&body);
    assert!(!body_text.contains("secret-file-name"));
    assert!(!body_text.contains("No Uri Film"));
}

#[tokio::test]
async fn non_multipart_content_type_returns_415() {
    let request = post_request("/api/v1/watchlist/parse", "application/json", b"{}");
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "UNSUPPORTED_MEDIA_TYPE",
    );
}

#[tokio::test]
async fn missing_boundary_returns_invalid_multipart() {
    let request = post_request("/api/v1/watchlist/parse", "multipart/form-data", b"");
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_MULTIPART",
    );
}

#[tokio::test]
async fn multipart_field_validation_errors() {
    let bytes = fixture("valid_small.csv");

    let parts = [Part::nameless_file(&bytes)];
    let request = multipart_request("/api/v1/watchlist/parse", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_MULTIPART",
    );

    let parts = [Part::raw("evil_field", b"secret-value")];
    let request = multipart_request("/api/v1/watchlist/parse", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_MULTIPART",
    );
    assert!(!text(&body).contains("evil_field"));
    assert!(!text(&body).contains("secret-value"));

    let parts = [
        Part::file("watchlist.csv", &bytes),
        Part::options("{}"),
        Part::options("{}"),
    ];
    let request = multipart_request("/api/v1/random-picker", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "UNEXPECTED_FIELD",
    );

    let parts = [Part::file("watchlist.csv", &bytes), Part::label("Alice")];
    let request = multipart_request("/api/v1/random-picker", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "UNEXPECTED_FIELD",
    );

    let parts = [Part::options("{}")];
    let request = multipart_request("/api/v1/random-picker", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "MISSING_REQUIRED_FIELD",
    );

    let parts = [Part::file("watchlist.csv", &bytes), Part::options("{}")];
    let request = multipart_request("/api/v1/watchlist/parse", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "UNEXPECTED_FIELD",
    );
}

#[tokio::test]
async fn parse_rejects_multiple_watchlist_files() {
    let bytes = fixture("valid_small.csv");
    let parts = [
        Part::file("watchlist.csv", &bytes),
        Part::file("watchlist-two.csv", &bytes),
    ];
    let request = multipart_request("/api/v1/watchlist/parse", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "TOO_MANY_FILES",
    );
}

#[tokio::test]
async fn options_over_limit_is_rejected() {
    let options = " ".repeat(MAX_OPTIONS_BYTES + 1);
    let request = options_request("/api/v1/random-picker", "valid_small.csv", &options);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_OPTIONS",
    );
}

#[tokio::test]
async fn file_over_limit_returns_413_file_too_large() {
    let data: Vec<u8> = std::iter::repeat_n(b'a', MAX_FILE_BYTES + 1).collect();
    let parts = [Part::file("watchlist.csv", &data)];
    let request = multipart_request("/api/v1/watchlist/parse", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::PAYLOAD_TOO_LARGE,
        "FILE_TOO_LARGE",
    );
}

#[tokio::test]
async fn request_body_over_limit_returns_413_envelope() {
    let config = ApiConfig {
        request_body_limit: 256,
        ..ApiConfig::default()
    };
    let request = parse_request("valid_small.csv", "watchlist.csv");
    let (status, headers, body) = call_with(config, request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::PAYLOAD_TOO_LARGE,
        "REQUEST_TOO_LARGE",
    );
    let parsed = json_body(&body);
    let message = parsed["error"]["message"].as_str().unwrap_or_default();
    assert!(
        message.contains("256-byte limit"),
        "expected configured limit in message, got {message}"
    );
}

#[tokio::test]
async fn count_eligible_applies_filters() {
    let bytes = fixture("valid_small.csv");
    let parts = [Part::file("watchlist.csv", &bytes)];
    let request = multipart_request("/api/v1/watchlist/count-eligible", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    assert_eq!(json_body(&body), json!(5));

    let options = "{\"filters\":{\"year_from\":2003,\"year_to\":2004}}";
    let request = options_request(
        "/api/v1/watchlist/count-eligible",
        "valid_small.csv",
        options,
    );
    let (status, _, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body), json!(2));

    let options = "{\"filters\":{\"decades\":[1990]}}";
    let request = options_request(
        "/api/v1/watchlist/count-eligible",
        "valid_small.csv",
        options,
    );
    let (status, _, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body), json!(1));
}

#[tokio::test]
async fn count_eligible_rejects_invalid_options() {
    let options = "{\"filters\":{\"year_from\":2004,\"year_to\":2000}}";
    let request = options_request(
        "/api/v1/watchlist/count-eligible",
        "valid_small.csv",
        options,
    );
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_OPTIONS",
    );

    let request = options_request(
        "/api/v1/watchlist/count-eligible",
        "valid_small.csv",
        "{not-json}",
    );
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_OPTIONS",
    );
}

#[tokio::test]
async fn random_picker_seeded_output_matches_core() {
    let options = "{\"sample_count\":3,\"seed\":\"123456789\"}";
    let request = options_request("/api/v1/random-picker", "valid_small.csv", options);
    let (status, headers, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);

    let parsed = parse_watchlist(&fixture("valid_small.csv"), "watchlist.csv").expect("parse");
    let request_options = RandomRequestOptions {
        sample_count: Some(3),
        seed: Some("123456789".to_owned()),
        filters: None,
    };
    let expected = pick_random(&parsed, &request_options, &NativeSeedSource).expect("core pick");
    assert_eq!(
        json_body(&body),
        serde_json::to_value(&expected).expect("random output")
    );
    let output = json_body(&body);
    assert_eq!(output["seed"], "123456789");
    assert_eq!(output["results"].as_array().map(Vec::len), Some(3));
}

#[tokio::test]
async fn random_picker_uses_injected_seed_source_and_defaults() {
    let state = AppState::new(FixedSeed(777));
    let (app, _cleanup) = build_router_with_state(ApiConfig::default(), state);
    let bytes = fixture("valid_small.csv");
    let parts = [Part::file("watchlist.csv", &bytes)];
    let request = multipart_request("/api/v1/random-picker", &parts);
    let (status, _, body) = send(app, request).await;
    assert_eq!(status, StatusCode::OK);
    let output = json_body(&body);
    assert_eq!(output["seed"], "777");
    assert_eq!(output["sample_count"], 1);
    assert_eq!(output["eligible_count"], 5);
    assert_eq!(output["results"].as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn random_picker_error_paths() {
    let request = options_request(
        "/api/v1/random-picker",
        "valid_small.csv",
        "{\"sample_count\":0}",
    );
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_OPTIONS",
    );

    let request = options_request(
        "/api/v1/random-picker",
        "valid_small.csv",
        "{\"sample_count\":10}",
    );
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::UNPROCESSABLE_ENTITY,
        "INSUFFICIENT_ELIGIBLE_FILMS",
    );

    let empty = b"Date,Name,Year,Letterboxd URI\n".to_vec();
    let parts = [Part::file("watchlist.csv", &empty)];
    let request = multipart_request("/api/v1/random-picker", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::UNPROCESSABLE_ENTITY,
        "NO_VALID_FILMS",
    );
}

#[tokio::test]
async fn group_two_participants_matches_core() {
    let alice = fixture("group_alice.csv");
    let bob = fixture("group_bob.csv");
    let parts = [
        Part::file("group_alice.csv", &alice),
        Part::label("Alice"),
        Part::file("group_bob.csv", &bob),
        Part::label("Bob"),
    ];
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);

    let alice_parsed = parse_watchlist(&alice, "group_alice.csv").expect("alice parses");
    let bob_parsed = parse_watchlist(&bob, "group_bob.csv").expect("bob parses");
    let expected = compare_watchlists(
        &[
            ParticipantInput {
                label: "Alice".to_owned(),
                parsed: alice_parsed,
            },
            ParticipantInput {
                label: "Bob".to_owned(),
                parsed: bob_parsed,
            },
        ],
        &GroupRequestOptions::default(),
    )
    .expect("core compare");
    assert_eq!(
        json_body(&body),
        serde_json::to_value(&expected).expect("group output")
    );
    let parsed = json_body(&body);
    assert_eq!(parsed["participant_count"], 2);
    assert_eq!(parsed["match_count"], 3);
}

#[tokio::test]
async fn group_pairs_labels_and_files_in_arrival_order() {
    let alice = fixture("group_alice.csv");
    let bob = fixture("group_bob.csv");
    let parts = [
        Part::label("  Alice  "),
        Part::file("group_alice.csv", &alice),
        Part::label("Bob"),
        Part::file("group_bob.csv", &bob),
    ];
    let (status, _, body) = call_default(group_request(&parts, None)).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["participants"][0]["label"], "Alice");
    assert_eq!(parsed["participants"][1]["label"], "Bob");
    assert_eq!(parsed["participants"][0]["index"], 0);
    assert_eq!(parsed["participants"][1]["index"], 1);
    assert_eq!(parsed["participant_count"], 2);
    assert_eq!(parsed["match_count"], 3);
}

#[tokio::test]
async fn group_ten_participants_are_supported() {
    let bytes = fixture("valid_small.csv");
    let mut parts: Vec<Part> = Vec::with_capacity(20);
    for index in 0..10 {
        parts.push(Part::file("watchlist.csv", &bytes));
        parts.push(Part::label(&format!("P{index}")));
    }
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    let parsed = json_body(&body);
    assert_eq!(parsed["participant_count"], 10);
    assert_eq!(parsed["match_count"], 5);
    assert_eq!(parsed["participants"][0]["label"], "P0");
    assert_eq!(parsed["participants"][9]["label"], "P9");
    assert_eq!(parsed["matches"][0]["overlap_count"], 10);
}

#[tokio::test]
async fn group_rejects_eleven_participants() {
    let bytes = fixture("valid_small.csv");
    let mut parts: Vec<Part> = Vec::with_capacity(22);
    for index in 0..11 {
        parts.push(Part::file("watchlist.csv", &bytes));
        parts.push(Part::label(&format!("P{index}")));
    }
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "TOO_MANY_FILES",
    );
}

#[tokio::test]
async fn group_label_validation_errors() {
    let alice = fixture("group_alice.csv");
    let bob = fixture("group_bob.csv");

    let parts = [
        Part::file("group_alice.csv", &alice),
        Part::file("group_bob.csv", &bob),
        Part::label("Alice"),
    ];
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "LABEL_COUNT_MISMATCH",
    );

    let parts = [
        Part::file("group_alice.csv", &alice),
        Part::label("Alice"),
        Part::file("group_bob.csv", &bob),
        Part::label("alice"),
    ];
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "DUPLICATE_PARTICIPANT_LABEL",
    );

    let parts = [Part::file("group_alice.csv", &alice), Part::label("A")];
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INSUFFICIENT_PARTICIPANTS",
    );

    let long_label = "x".repeat(51);
    let parts = [
        Part::file("group_alice.csv", &alice),
        Part::label(&long_label),
        Part::file("group_bob.csv", &bob),
        Part::label("Bob"),
    ];
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_LABEL",
    );
    assert!(!text(&body).contains(&long_label));
}

#[tokio::test]
async fn group_threshold_errors() {
    let alice = fixture("group_alice.csv");
    let bob = fixture("group_bob.csv");
    let parts = [
        Part::file("group_alice.csv", &alice),
        Part::label("Alice"),
        Part::file("group_bob.csv", &bob),
        Part::label("Bob"),
    ];

    let request = group_request(&parts, Some("{\"threshold\":3}"));
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::UNPROCESSABLE_ENTITY,
        "THRESHOLD_EXCEEDS_PARTICIPANTS",
    );

    let request = group_request(&parts, Some("{\"threshold\":1}"));
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_OPTIONS",
    );

    let request = group_request(&parts, Some("{not json}"));
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_OPTIONS",
    );
}

#[tokio::test]
async fn group_rejects_total_rows_over_limit() {
    let rows_per_file = (MAX_TOTAL_ROWS_GROUP / 10) + 1;
    let bytes = synthetic_watchlist(rows_per_file);
    let mut parts: Vec<Part> = Vec::with_capacity(20);
    for index in 0..10 {
        parts.push(Part::file("watchlist.csv", &bytes));
        parts.push(Part::label(&format!("P{index}")));
    }
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::PAYLOAD_TOO_LARGE,
        "TOO_MANY_ROWS",
    );
}

#[tokio::test]
async fn parse_rejects_file_over_row_limit() {
    let bytes = synthetic_watchlist(MAX_ROWS_PER_FILE + 1);
    let parts = [Part::file("watchlist.csv", &bytes)];
    let request = multipart_request("/api/v1/watchlist/parse", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::PAYLOAD_TOO_LARGE,
        "TOO_MANY_ROWS",
    );
}

#[tokio::test]
async fn group_parse_error_does_not_echo_input() {
    let header = "Date,Name,Year,Letterboxd URI\n";
    let rows = "2024-01-01,\"Unterminated Secret,2000,https://boxd.it/zz01\n";
    let malformed = format!("{header}{rows}").into_bytes();
    let alice = fixture("group_alice.csv");
    let parts = [
        Part::file("secret-first.csv", &alice),
        Part::label("Secret Label"),
        Part::file("secret-second.csv", &malformed),
        Part::label("Other"),
    ];
    let (status, headers, body) = call_default(group_request(&parts, None)).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "MALFORMED_CSV",
    );
    let body_text = text(&body);
    assert!(!body_text.contains("Secret"));
    assert!(!body_text.contains("secret-"));
}

#[tokio::test]
async fn unknown_route_returns_404_envelope() {
    let (status, headers, body) = call_default(get_request("/api/v1/unknown")).await;
    assert_error(status, &headers, &body, StatusCode::NOT_FOUND, "NOT_FOUND");
}

#[tokio::test]
async fn method_not_allowed_returns_405_envelope_with_allow() {
    let (status, headers, body) = call_default(get_request("/api/v1/random-picker")).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::METHOD_NOT_ALLOWED,
        "METHOD_NOT_ALLOWED",
    );
    let allow = header_value(&headers, "allow").expect("allow header");
    assert!(allow.contains("POST"));

    let request = post_request("/api/v1/health", "application/json", b"{}");
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::METHOD_NOT_ALLOWED,
        "METHOD_NOT_ALLOWED",
    );
    let allow = header_value(&headers, "allow").expect("allow header");
    assert!(allow.contains("GET"));
}

#[tokio::test]
async fn request_timeout_returns_408_envelope() {
    let timeout_layer =
        TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, Duration::from_millis(20));
    let app = Router::new()
        .route(
            "/slow",
            get(|| async { std::future::pending::<()>().await }),
        )
        .layer(
            ServiceBuilder::new()
                .layer(from_fn(normalize_error_envelopes))
                .layer(timeout_layer),
        );
    let request = Request::builder()
        .method(Method::GET)
        .uri("/slow")
        .body(Body::empty())
        .expect("request builds");
    let (status, headers, body) = send(app, request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::REQUEST_TIMEOUT,
        "REQUEST_TIMEOUT",
    );
}

#[tokio::test]
async fn configured_request_timeout_returns_408_through_router() {
    let config = ApiConfig {
        request_timeout: Duration::from_nanos(1),
        ..ApiConfig::default()
    };
    let request = parse_request("valid_small.csv", "watchlist.csv");
    let (status, headers, body) = call_with(config, request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::REQUEST_TIMEOUT,
        "REQUEST_TIMEOUT",
    );
}

#[tokio::test]
async fn default_rate_limit_ignores_forwarded_for_and_trust_proxy_keys_on_it() {
    let peer_config = ApiConfig {
        trust_proxy: false,
        rate_limit_burst: 1,
        rate_limit_period_seconds: 60,
        ..ApiConfig::default()
    };
    let peer_app = build_router(peer_config);
    let (first_status, _, _) = send(peer_app.clone(), forwarded_request("203.0.113.10")).await;
    assert_eq!(first_status, StatusCode::OK);
    let (second_status, headers, body) = send(peer_app, forwarded_request("203.0.113.11")).await;
    assert_error(
        second_status,
        &headers,
        &body,
        StatusCode::TOO_MANY_REQUESTS,
        "RATE_LIMITED",
    );

    let proxy_config = ApiConfig {
        trust_proxy: true,
        rate_limit_burst: 1,
        rate_limit_period_seconds: 60,
        ..ApiConfig::default()
    };
    let proxy_app = build_router(proxy_config);
    let (first_status, _, _) = send(proxy_app.clone(), forwarded_request("203.0.113.20")).await;
    assert_eq!(first_status, StatusCode::OK);
    let (second_status, headers, body) =
        send(proxy_app.clone(), forwarded_request("203.0.113.20")).await;
    assert_error(
        second_status,
        &headers,
        &body,
        StatusCode::TOO_MANY_REQUESTS,
        "RATE_LIMITED",
    );
    let (other_status, _, _) = send(proxy_app, forwarded_request("203.0.113.21")).await;
    assert_eq!(other_status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_max_concurrency_serializes_processing_requests() {
    let (started_tx, started_rx) = mpsc::channel();
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    let state = AppState::new(BlockingSeedSource {
        started: Mutex::new(started_tx),
        release: release.clone(),
    });
    let config = ApiConfig {
        max_concurrency: 1,
        rate_limit_burst: 100,
        ..ApiConfig::default()
    };
    let (app, _cleanup) = build_router_with_state(config, state);
    let bytes = fixture("valid_small.csv");
    let first_parts = [Part::file("watchlist.csv", &bytes)];
    let second_parts = [Part::file("watchlist.csv", &bytes)];
    let first_request = multipart_request("/api/v1/random-picker", &first_parts);
    let second_request = multipart_request("/api/v1/random-picker", &second_parts);

    let first = tokio::spawn(send(app.clone(), first_request));
    let started = tokio::task::spawn_blocking(move || started_rx.recv()).await;
    started
        .expect("join start signal")
        .expect("handler started");
    let second = tokio::spawn(send(app.clone(), second_request));
    std::thread::sleep(Duration::from_millis(100));
    assert!(
        !second.is_finished(),
        "second request must wait for the concurrency slot"
    );

    {
        let (lock, condvar) = &*release;
        let mut released = lock.lock().expect("release lock");
        *released = true;
        condvar.notify_all();
    }
    let (first_status, _, first_body) = first.await.expect("join first request");
    let (second_status, _, second_body) = second.await.expect("join second request");
    assert_eq!(first_status, StatusCode::OK);
    assert_eq!(second_status, StatusCode::OK);
    assert_eq!(json_body(&first_body)["seed"], "777");
    assert_eq!(json_body(&second_body)["seed"], "777");
}

#[tokio::test]
async fn rate_limit_returns_429_json_with_retry_after() {
    let config = ApiConfig {
        rate_limit_period_seconds: 2,
        rate_limit_burst: 1,
        ..ApiConfig::default()
    };
    let app = build_router(config);
    let (first_status, _, _) = send(app.clone(), get_request("/api/v1/health")).await;
    assert_eq!(first_status, StatusCode::OK);
    let (second_status, headers, body) = send(app, get_request("/api/v1/health")).await;
    assert_error(
        second_status,
        &headers,
        &body,
        StatusCode::TOO_MANY_REQUESTS,
        "RATE_LIMITED",
    );
    let retry_after = header_value(&headers, "retry-after").expect("retry-after header");
    let seconds: u64 = retry_after.parse().expect("retry-after is numeric");
    assert!(seconds >= 1);
}

#[tokio::test]
async fn missing_connect_info_returns_internal_error_envelope() {
    let request = get_request_without_connect_info("/api/v1/health");
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::INTERNAL_SERVER_ERROR,
        "INTERNAL_ERROR",
    );
}

#[tokio::test]
async fn cors_allows_exact_configured_origin_with_vary() {
    let config = ApiConfig {
        allowed_origins: vec!["https://app.example.test".to_owned()],
        ..ApiConfig::default()
    };
    let request = with_origin(get_request("/api/v1/health"), "https://app.example.test");
    let (status, headers, _) = call_with(config, request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        header_value(&headers, "access-control-allow-origin").as_deref(),
        Some("https://app.example.test")
    );
    let vary = header_value(&headers, "vary").expect("vary header");
    assert!(vary.to_ascii_lowercase().contains("origin"));
    assert!(header_value(&headers, "access-control-allow-credentials").is_none());
}

#[tokio::test]
async fn cors_preflight_allows_get_and_post() {
    let config = ApiConfig {
        allowed_origins: vec!["https://app.example.test".to_owned()],
        ..ApiConfig::default()
    };
    let request = preflight_request("/api/v1/health", "https://app.example.test", "POST");
    let (status, headers, _) = call_with(config, request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        header_value(&headers, "access-control-allow-origin").as_deref(),
        Some("https://app.example.test")
    );
    let methods = header_value(&headers, "access-control-allow-methods").expect("methods header");
    assert!(methods.contains("GET"));
    assert!(methods.contains("POST"));
}

#[tokio::test]
async fn cors_disallows_unlisted_origin_without_wildcard() {
    let config = ApiConfig {
        allowed_origins: vec!["https://app.example.test".to_owned()],
        ..ApiConfig::default()
    };
    let request = with_origin(get_request("/api/v1/health"), "https://evil.example");
    let (status, headers, _) = call_with(config, request).await;
    assert_eq!(status, StatusCode::OK);
    assert!(header_value(&headers, "access-control-allow-origin").is_none());
    assert!(header_value(&headers, "access-control-allow-credentials").is_none());

    let request = with_origin(get_request("/api/v1/health"), "https://evil.example");
    let (_, headers, _) = call_default(request).await;
    assert!(header_value(&headers, "access-control-allow-origin").is_none());
}
