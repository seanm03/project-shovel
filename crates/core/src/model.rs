//! Serde DTOs shared by the WASM boundary, the frontend, and the deferred API.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Filters {
    #[serde(default)]
    pub year_from: Option<u16>,
    #[serde(default)]
    pub year_to: Option<u16>,
    #[serde(default)]
    pub decades: Option<Vec<u16>>,
    #[serde(default)]
    pub title_contains: Option<String>,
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
}
