//! Error taxonomy shared by the WASM boundary and the deferred native API.
//!
//! Messages must never interpolate uploaded titles, labels, filenames, or row
//! content. Only column names, limits, and safe counts are allowed.

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CoreError {
    #[error("Unsupported media type.")]
    UnsupportedMediaType,
    #[error("Invalid request body: {0}")]
    InvalidMultipart(String),
    #[error("Missing required field: {0}")]
    MissingRequiredField(String),
    #[error("Unexpected field: {0}")]
    UnexpectedField(String),
    #[error("Invalid options: {0}")]
    InvalidOptions(String),
    #[error("Invalid participant label: {0}")]
    InvalidLabel(String),
    #[error("Duplicate participant label: {0}")]
    DuplicateParticipantLabel(String),
    #[error("Label count ({labels}) does not match file count ({files}).")]
    LabelCountMismatch { labels: usize, files: usize },
    #[error("At least {min} watchlists are required (got {count}).")]
    InsufficientParticipants { count: usize, min: usize },
    #[error("At most {max} watchlists are allowed (got {count}).")]
    TooManyFiles { count: usize, max: usize },
    #[error("The file could not be parsed as CSV.")]
    MalformedCsv(String),
    #[error("The file is not valid UTF-8. Re-export it from Letterboxd without editing it.")]
    InvalidUtf8,
    #[error("Invalid header: {0}")]
    InvalidHeader(String),
    #[error("Watchlist is missing required columns: {0}.")]
    MissingColumns(String),
    #[error("{0}")]
    WrongExportType(String),
    #[error("The file is empty or contains only whitespace.")]
    EmptyWatchlist,
    #[error("The request body exceeds the {limit}-byte limit.")]
    RequestTooLarge { limit: usize },
    #[error("The file exceeds the {limit}-byte limit.")]
    FileTooLarge { limit: usize },
    #[error("The file exceeds the {limit}-row limit.")]
    TooManyRows { limit: usize },
    #[error("A field exceeds the {limit}-byte limit.")]
    FieldTooLong { limit: usize },
    #[error("The watchlist contains no valid films.")]
    NoValidFilms,
    #[error("Only {eligible} matching film(s) are available, but {requested} were requested.")]
    InsufficientEligibleFilms { eligible: usize, requested: usize },
    #[error("The threshold {threshold} exceeds the participant count {participants}.")]
    ThresholdExceedsParticipants {
        threshold: usize,
        participants: usize,
    },
    #[error("Internal error: {0}")]
    InternalError(String),
}

impl CoreError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnsupportedMediaType => "UNSUPPORTED_MEDIA_TYPE",
            Self::InvalidMultipart(_) => "INVALID_MULTIPART",
            Self::MissingRequiredField(_) => "MISSING_REQUIRED_FIELD",
            Self::UnexpectedField(_) => "UNEXPECTED_FIELD",
            Self::InvalidOptions(_) => "INVALID_OPTIONS",
            Self::InvalidLabel(_) => "INVALID_LABEL",
            Self::DuplicateParticipantLabel(_) => "DUPLICATE_PARTICIPANT_LABEL",
            Self::LabelCountMismatch { .. } => "LABEL_COUNT_MISMATCH",
            Self::InsufficientParticipants { .. } => "INSUFFICIENT_PARTICIPANTS",
            Self::TooManyFiles { .. } => "TOO_MANY_FILES",
            Self::MalformedCsv(_) => "MALFORMED_CSV",
            Self::InvalidUtf8 => "INVALID_UTF8",
            Self::InvalidHeader(_) => "INVALID_HEADER",
            Self::MissingColumns(_) => "MISSING_COLUMNS",
            Self::WrongExportType(_) => "WRONG_EXPORT_TYPE",
            Self::EmptyWatchlist => "EMPTY_WATCHLIST",
            Self::RequestTooLarge { .. } => "REQUEST_TOO_LARGE",
            Self::FileTooLarge { .. } => "FILE_TOO_LARGE",
            Self::TooManyRows { .. } => "TOO_MANY_ROWS",
            Self::FieldTooLong { .. } => "FIELD_TOO_LONG",
            Self::NoValidFilms => "NO_VALID_FILMS",
            Self::InsufficientEligibleFilms { .. } => "INSUFFICIENT_ELIGIBLE_FILMS",
            Self::ThresholdExceedsParticipants { .. } => "THRESHOLD_EXCEEDS_PARTICIPANTS",
            Self::InternalError(_) => "INTERNAL_ERROR",
        }
    }

    pub fn http_status(&self) -> u16 {
        match self {
            Self::UnsupportedMediaType => 415,
            Self::RequestTooLarge { .. } | Self::FileTooLarge { .. } | Self::TooManyRows { .. } => {
                413
            }
            Self::NoValidFilms
            | Self::InsufficientEligibleFilms { .. }
            | Self::ThresholdExceedsParticipants { .. } => 422,
            Self::InternalError(_) => 500,
            _ => 400,
        }
    }

    pub fn message(&self) -> String {
        self.to_string()
    }

    pub fn details(&self) -> Vec<String> {
        match self {
            Self::MissingColumns(cols) => cols
                .split(',')
                .map(|c| c.trim().to_owned())
                .filter(|c| !c.is_empty())
                .collect(),
            _ => Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CoreErrorPayload {
    pub code: String,
    pub message: String,
    pub details: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CoreErrorBody {
    pub error: CoreErrorPayload,
}

impl From<&CoreError> for CoreErrorBody {
    fn from(value: &CoreError) -> Self {
        Self {
            error: CoreErrorPayload {
                code: value.code().to_owned(),
                message: value.message(),
                details: value.details(),
            },
        }
    }
}

impl From<CoreError> for CoreErrorBody {
    fn from(value: CoreError) -> Self {
        Self::from(&value)
    }
}
