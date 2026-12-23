//! Browser boundary: JSON in, JSON out, no panics across the boundary.

use js_sys::{Array, Uint8Array};
use toolboxd_core::{
    CoreError, CoreErrorBody, ParticipantInput, SeedError, SeedSource,
    capabilities as core_capabilities, compare_watchlists as core_compare_watchlists,
    parse_group_options_json, parse_random_options_json, parse_watchlist as core_parse_watchlist,
    pick_random as core_pick_random,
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

fn extract_bytes(value: &JsValue) -> Result<Vec<u8>, CoreError> {
    let view = value.dyn_ref::<Uint8Array>().ok_or_else(|| {
        CoreError::InvalidMultipart("watchlist files must be byte arrays".to_owned())
    })?;
    Ok(view.to_vec())
}

#[wasm_bindgen]
pub fn compare_watchlists(files: Array, labels: Array, options_json: &str) -> String {
    let result = (|| -> Result<String, CoreError> {
        let file_values: Vec<JsValue> = files.iter().collect();
        let label_values: Vec<JsValue> = labels.iter().collect();
        if file_values.len() != label_values.len() {
            return Err(CoreError::LabelCountMismatch {
                labels: label_values.len(),
                files: file_values.len(),
            });
        }
        let options = parse_group_options_json(options_json)?;
        let mut participants: Vec<ParticipantInput> = Vec::with_capacity(file_values.len());
        for (file_value, label_value) in file_values.iter().zip(label_values.iter()) {
            let label = extract_label(label_value)?;
            let bytes = extract_bytes(file_value)?;
            let parsed = core_parse_watchlist(&bytes, "watchlist.csv")?;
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
