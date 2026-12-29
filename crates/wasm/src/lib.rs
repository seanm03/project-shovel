#![forbid(unsafe_code)]

//! Browser boundary: JSON in, JSON out, no panics across the boundary.

use js_sys::{Array, Uint8Array};
use toolboxd_core::limits::{
    MAX_FILE_BYTES, MAX_FILES_GROUP, MAX_TOTAL_ROWS_GROUP, MIN_FILES_GROUP,
};
use toolboxd_core::{
    BYOK_METADATA_MAX_CANDIDATES, CoreError, CoreErrorBody, ParticipantInput, SeedError,
    SeedSource, capabilities as core_capabilities, compare_watchlists as core_compare_watchlists,
    count_eligible as core_count_eligible,
    count_eligible_with_metadata as core_count_eligible_with_metadata, parse_group_options_json,
    parse_metadata_map_json, parse_random_options_json, parse_watchlist as core_parse_watchlist,
    pick_random as core_pick_random, pick_random_with_metadata as core_pick_random_with_metadata,
    prepare_tmdb_lookup, resolve_tmdb_details, resolve_tmdb_search, select_metadata_candidates,
};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

struct WasmSeedSource;

impl SeedSource for WasmSeedSource {
    fn next_seed(&self) -> Result<u64, SeedError> {
        getrandom::u64().map_err(|_| SeedError {
            message: "The browser random source is unavailable.".to_owned(),
        })
    }
}

fn fallback_error_json(code: &str) -> String {
    format!("{{\"error\":{{\"code\":\"{code}\",\"message\":\"Internal error.\",\"details\":[]}}}}")
}

fn error_json(err: &CoreError) -> String {
    serde_json::to_string(&CoreErrorBody::from(err))
        .unwrap_or_else(|_| fallback_error_json("INTERNAL_ERROR"))
}

fn to_json<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| fallback_error_json("INTERNAL_ERROR"))
}

#[wasm_bindgen]
pub fn parse_watchlist(bytes: &[u8], filename: &str) -> String {
    match core_parse_watchlist(bytes, filename) {
        Ok(parsed) => to_json(&parsed.stats),
        Err(err) => error_json(&err),
    }
}

#[wasm_bindgen]
pub fn count_eligible(bytes: &[u8], filename: &str, options_json: &str) -> String {
    let result = (|| -> Result<String, CoreError> {
        let options = parse_random_options_json(options_json)?;
        let parsed = core_parse_watchlist(bytes, filename)?;
        let count = core_count_eligible(&parsed, options.filters.as_ref())?;
        Ok(to_json(&count))
    })();
    match result {
        Ok(json) => json,
        Err(err) => error_json(&err),
    }
}

#[wasm_bindgen]
pub fn pick_random(bytes: &[u8], filename: &str, options_json: &str) -> String {
    let result = (|| -> Result<String, CoreError> {
        let options = parse_random_options_json(options_json)?;
        let parsed = core_parse_watchlist(bytes, filename)?;
        let output = core_pick_random(&parsed, &options, &WasmSeedSource)?;
        Ok(to_json(&output))
    })();
    match result {
        Ok(json) => json,
        Err(err) => error_json(&err),
    }
}

fn extract_label(value: &JsValue) -> Result<String, CoreError> {
    value
        .as_string()
        .ok_or_else(|| CoreError::InvalidLabel("labels must be text".to_owned()))
}

fn extract_filename(value: &JsValue) -> Result<String, CoreError> {
    value
        .as_string()
        .ok_or_else(|| CoreError::InvalidMultipart("filenames must be text".to_owned()))
}

fn extract_bytes(value: &JsValue) -> Result<Vec<u8>, CoreError> {
    let view = value.dyn_ref::<Uint8Array>().ok_or_else(|| {
        CoreError::InvalidMultipart("watchlist files must be byte arrays".to_owned())
    })?;
    if view.length() as usize > MAX_FILE_BYTES {
        return Err(CoreError::FileTooLarge {
            limit: MAX_FILE_BYTES,
        });
    }
    Ok(view.to_vec())
}

#[wasm_bindgen]
pub fn compare_watchlists(
    files: Array,
    labels: Array,
    filenames: Array,
    options_json: &str,
) -> String {
    let result = (|| -> Result<String, CoreError> {
        let file_values: Vec<JsValue> = files.iter().collect();
        let label_values: Vec<JsValue> = labels.iter().collect();
        let filename_values: Vec<JsValue> = filenames.iter().collect();
        if file_values.len() != label_values.len() {
            return Err(CoreError::LabelCountMismatch {
                labels: label_values.len(),
                files: file_values.len(),
            });
        }
        if file_values.len() != filename_values.len() {
            return Err(CoreError::InvalidMultipart(
                "filename count must match file count".to_owned(),
            ));
        }
        if file_values.len() < MIN_FILES_GROUP {
            return Err(CoreError::InsufficientParticipants {
                count: file_values.len(),
                min: MIN_FILES_GROUP,
            });
        }
        if file_values.len() > MAX_FILES_GROUP {
            return Err(CoreError::TooManyFiles {
                count: file_values.len(),
                max: MAX_FILES_GROUP,
            });
        }
        let options = parse_group_options_json(options_json)?;
        let mut participants: Vec<ParticipantInput> = Vec::with_capacity(file_values.len());
        let mut total_rows = 0usize;
        for ((file_value, label_value), filename_value) in file_values
            .iter()
            .zip(label_values.iter())
            .zip(filename_values.iter())
        {
            let label = extract_label(label_value)?;
            let filename = extract_filename(filename_value)?;
            let bytes = extract_bytes(file_value)?;
            let parsed = core_parse_watchlist(&bytes, &filename)?;
            total_rows += parsed.stats.row_count;
            if total_rows > MAX_TOTAL_ROWS_GROUP {
                return Err(CoreError::TooManyRows {
                    limit: MAX_TOTAL_ROWS_GROUP,
                });
            }
            participants.push(ParticipantInput { label, parsed });
        }
        let output = core_compare_watchlists(&participants, &options)?;
        Ok(to_json(&output))
    })();
    match result {
        Ok(json) => json,
        Err(err) => error_json(&err),
    }
}

#[wasm_bindgen]
pub fn capabilities() -> String {
    to_json(&core_capabilities())
}

/// Lists metadata enrichment candidates using CSV-native filters only.
///
/// `options_json` is parsed with the random-picker options schema, but only
/// `filters` is used; runtime and genre filters are rejected with
/// `INVALID_OPTIONS`. The response mirrors `MetadataCandidateList` and lists
/// up to `BYOK_METADATA_MAX_CANDIDATES` films while `total_candidates` counts
/// every matching unique film.
#[wasm_bindgen]
pub fn list_metadata_candidates(bytes: &[u8], filename: &str, options_json: &str) -> String {
    let result = (|| -> Result<String, CoreError> {
        let options = parse_random_options_json(options_json)?;
        let parsed = core_parse_watchlist(bytes, filename)?;
        let candidates = select_metadata_candidates(
            &parsed,
            options.filters.as_ref(),
            BYOK_METADATA_MAX_CANDIDATES,
        )?;
        Ok(to_json(&candidates))
    })();
    match result {
        Ok(json) => json,
        Err(err) => error_json(&err),
    }
}

/// Counts eligible films with metadata-backed runtime and genre filters.
///
/// `metadata_json` is validated by `parse_metadata_map_json` (512 KiB cap,
/// canonical genres, poster allowlist, positive runtime, text caps). Runtime
/// and genre constraints require a non-empty metadata map; films without a
/// matching entry are excluded while such a constraint is active.
#[wasm_bindgen]
pub fn count_eligible_with_metadata(
    bytes: &[u8],
    filename: &str,
    options_json: &str,
    metadata_json: &str,
) -> String {
    let result = (|| -> Result<String, CoreError> {
        let options = parse_random_options_json(options_json)?;
        let metadata = parse_metadata_map_json(metadata_json)?;
        let parsed = core_parse_watchlist(bytes, filename)?;
        let count =
            core_count_eligible_with_metadata(&parsed, options.filters.as_ref(), Some(&metadata))?;
        Ok(to_json(&count))
    })();
    match result {
        Ok(json) => json,
        Err(err) => error_json(&err),
    }
}

/// Samples eligible films with metadata-backed runtime and genre filters.
///
/// Accepts the same options and metadata payloads as
/// [`count_eligible_with_metadata`], preserves seeded sampling order, and
/// attaches `metadata` to sampled films that have a metadata entry.
#[wasm_bindgen]
pub fn pick_random_with_metadata(
    bytes: &[u8],
    filename: &str,
    options_json: &str,
    metadata_json: &str,
) -> String {
    let result = (|| -> Result<String, CoreError> {
        let options = parse_random_options_json(options_json)?;
        let metadata = parse_metadata_map_json(metadata_json)?;
        let parsed = core_parse_watchlist(bytes, filename)?;
        let output =
            core_pick_random_with_metadata(&parsed, &options, &WasmSeedSource, Some(&metadata))?;
        Ok(to_json(&output))
    })();
    match result {
        Ok(json) => json,
        Err(err) => error_json(&err),
    }
}

/// Prepares the first TMDb lookup step for a film title and optional year.
///
/// `year` maps from a JS number or `undefined`/`null` to `Option<u16>`. The
/// response is `{"kind":"search","url":...}` or
/// `{"kind":"done","status":"unmatched"}`.
#[wasm_bindgen]
pub fn tmdb_prepare_lookup(title: &str, year: Option<u16>) -> String {
    to_json(&prepare_tmdb_lookup(title, year))
}

/// Resolves a TMDb search response into a details fetch, retry, or terminal
/// status.
///
/// Core validation errors (oversized or malformed search JSON) use the
/// standard error envelope.
#[wasm_bindgen]
pub fn tmdb_resolve_search(search_json: &str, title: &str, year: Option<u16>) -> String {
    match resolve_tmdb_search(search_json, title, year) {
        Ok(decision) => to_json(&decision),
        Err(err) => error_json(&err),
    }
}

/// Resolves a TMDb details response into a final status and optional metadata.
///
/// `requested_id` maps from a JS `BigInt` to `u64`; `expected_year` maps from
/// a JS number or `undefined`/`null` to `Option<u16>`. Oversized or malformed
/// details yield `{"status":"error","metadata":null}` rather than an error
/// envelope.
#[wasm_bindgen]
pub fn tmdb_resolve_details(
    details_json: &str,
    requested_id: u64,
    title: &str,
    expected_year: Option<u16>,
) -> String {
    to_json(&resolve_tmdb_details(
        details_json,
        requested_id,
        title,
        expected_year,
    ))
}
