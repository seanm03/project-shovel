//! Serde DTOs shared by the WASM boundary, the frontend, and the deferred API.

use serde::{Deserialize, Serialize};

use crate::metadata::FilmMetadata;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Filters {
    #[serde(default)]
    pub year_from: Option<u16>,
    #[serde(default)]
    pub year_to: Option<u16>,
    #[serde(default)]
    pub decades: Option<Vec<u16>>,
    /// Deprecated and unsupported: retained only so legacy callers that send
    /// `title_contains` receive an explicit `INVALID_OPTIONS` error instead of
    /// a silently unfiltered result.
    #[serde(default)]
    pub title_contains: Option<String>,
    #[serde(default)]
    pub runtime_from: Option<u16>,
    #[serde(default)]
    pub runtime_to: Option<u16>,
    #[serde(default)]
    pub genres: Option<Vec<u16>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RandomRequestOptions {
    #[serde(default)]
    pub sample_count: Option<u32>,
    #[serde(default)]
    pub seed: Option<String>,
    #[serde(default)]
    pub filters: Option<Filters>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct GroupRequestOptions {
    #[serde(default)]
    pub threshold: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct WatchlistStats {
    pub row_count: usize,
    pub valid_row_count: usize,
    pub unique_film_count: usize,
    pub duplicates_removed: usize,
    pub skipped_rows: usize,
    pub invalid_uri_rows: usize,
    pub missing_year_rows: usize,
    pub year_min: Option<u16>,
    pub year_max: Option<u16>,
    pub requires_confirmation: bool,
    pub filename_display: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultFilm {
    pub title: String,
    pub year: Option<u16>,
    pub letterboxd_uri: Option<String>,
    /// Opaque core dedupe key shared with metadata map keys.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<FilmMetadata>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RandomPickerOutput {
    pub seed: String,
    pub sample_count: usize,
    pub eligible_count: usize,
    pub watchlist: WatchlistStats,
    pub results: Vec<ResultFilm>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ParticipantStats {
    pub index: usize,
    pub label: String,
    #[serde(flatten)]
    pub stats: WatchlistStats,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct GroupMatch {
    pub title: String,
    pub year: Option<u16>,
    pub letterboxd_uri: Option<String>,
    /// Opaque core dedupe key shared with metadata map keys.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key: String,
    pub overlap_count: usize,
    pub participants: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct GroupWatchlistOutput {
    pub threshold: usize,
    pub participant_count: usize,
    pub unique_film_count: usize,
    pub match_count: usize,
    pub participants: Vec<ParticipantStats>,
    pub matches: Vec<GroupMatch>,
}

/// Optional metadata-service capability reported by the API adapter. Core and
/// metadata-disabled deployments omit this object entirely.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct MetadataCapabilities {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_films: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_size: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub concurrency: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_timeout_seconds: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Capabilities {
    pub max_file_bytes: usize,
    pub max_files_random: usize,
    pub min_files_group: usize,
    pub max_files_group: usize,
    pub max_rows_per_file: usize,
    pub max_total_rows_group: usize,
    pub max_columns: usize,
    pub max_field_bytes: usize,
    pub max_options_bytes: usize,
    pub max_label_chars: usize,
    pub max_sample_count: usize,
    pub default_sample_count: usize,
    pub default_threshold: usize,
    pub max_display_filename_chars: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<MetadataCapabilities>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capabilities_without_metadata_keep_legacy_json_shape() {
        let capabilities = crate::limits::capabilities();
        let value = serde_json::to_value(&capabilities).unwrap();
        assert!(value.get("metadata").is_none());
        let legacy: Capabilities = serde_json::from_value(value).unwrap();
        assert_eq!(legacy, capabilities);
        assert_eq!(legacy.metadata, None);
    }

    #[test]
    fn metadata_capability_serde_defaults_and_omits_absent_fields() {
        let disabled: MetadataCapabilities = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert_eq!(disabled, MetadataCapabilities::default());
        assert_eq!(
            serde_json::to_string(&disabled).unwrap(),
            r#"{"enabled":false}"#
        );
        let enabled = MetadataCapabilities {
            enabled: true,
            max_films: Some(250),
            batch_size: Some(25),
            concurrency: Some(4),
            upstream_timeout_seconds: Some(4),
        };
        let value = serde_json::to_value(&enabled).unwrap();
        assert_eq!(value["enabled"], true);
        assert_eq!(value["max_films"], 250);
        assert_eq!(value["batch_size"], 25);
        assert_eq!(value["concurrency"], 4);
        assert_eq!(value["upstream_timeout_seconds"], 4);
        assert_eq!(
            serde_json::from_value::<MetadataCapabilities>(value).unwrap(),
            enabled
        );
    }
}
