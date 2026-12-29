//! Single source of truth for every limit and default used by the core and UI.

use crate::model::Capabilities;

pub const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
/// Request body limit for the deferred native API adapter only.
pub const MAX_REQUEST_BODY_BYTES: usize = 24 * 1024 * 1024;
pub const MAX_FILES_RANDOM: usize = 1;
pub const MIN_FILES_GROUP: usize = 2;
pub const MAX_FILES_GROUP: usize = 10;
pub const MAX_ROWS_PER_FILE: usize = 10_000;
pub const MAX_TOTAL_ROWS_GROUP: usize = 50_000;
pub const MAX_COLUMNS: usize = 64;
pub const MAX_FIELD_BYTES: usize = 4_096;
pub const MAX_OPTIONS_BYTES: usize = 16 * 1024;
/// Maximum UTF-8 byte size of the optional metadata map accepted by the API
/// and core metadata-aware count/pick paths.
pub const MAX_METADATA_BYTES: usize = 512 * 1024;
/// Maximum number of metadata candidates accepted for metadata-backed
/// Runtime/Genres filtering in the operator HTTP API and the Group Watchlist
/// Picker.
pub const METADATA_MAX_CANDIDATES: usize = 250;
/// Maximum candidates listed for the local BYOK Random Movie Picker lazy
/// Runtime/Genres lookup. This matches the parsed row limit so every unique
/// watchlist film can be considered; the browser enforces a per-Pick TMDb
/// request budget instead of a candidate-count gate.
pub const BYOK_METADATA_MAX_CANDIDATES: usize = MAX_ROWS_PER_FILE;
/// Display cap for free-text metadata fields such as director and tagline.
pub const MAX_METADATA_TEXT_CHARS: usize = 300;
/// Display cap for the TMDb film synopsis (`overview`).
pub const MAX_METADATA_OVERVIEW_CHARS: usize = 600;
pub const MIN_RUNTIME_MINUTES: u16 = 1;
pub const MAX_RUNTIME_MINUTES: u16 = 1440;
pub const MAX_LABEL_CHARS: usize = 50;
pub const MAX_SAMPLE_COUNT: usize = 10;
pub const DEFAULT_SAMPLE_COUNT: usize = 1;
pub const DEFAULT_THRESHOLD: usize = 2;
pub const MAX_DISPLAY_FILENAME_CHARS: usize = 100;

pub fn capabilities() -> Capabilities {
    Capabilities {
        max_file_bytes: MAX_FILE_BYTES,
        max_files_random: MAX_FILES_RANDOM,
        min_files_group: MIN_FILES_GROUP,
        max_files_group: MAX_FILES_GROUP,
        max_rows_per_file: MAX_ROWS_PER_FILE,
        max_total_rows_group: MAX_TOTAL_ROWS_GROUP,
        max_columns: MAX_COLUMNS,
        max_field_bytes: MAX_FIELD_BYTES,
        max_options_bytes: MAX_OPTIONS_BYTES,
        max_label_chars: MAX_LABEL_CHARS,
        max_sample_count: MAX_SAMPLE_COUNT,
        default_sample_count: DEFAULT_SAMPLE_COUNT,
        default_threshold: DEFAULT_THRESHOLD,
        max_display_filename_chars: MAX_DISPLAY_FILENAME_CHARS,
        metadata: None,
    }
}
