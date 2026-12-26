//! Bounded multipart/form-data readers and field validation.

use axum::extract::Multipart;
use axum::extract::multipart::{Field, MultipartError, MultipartRejection};
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, StatusCode};
use toolboxd_core::CoreError;
use toolboxd_core::limits::{
    MAX_FILE_BYTES, MAX_FILES_GROUP, MAX_FILES_RANDOM, MAX_LABEL_CHARS, MAX_METADATA_BYTES,
    MAX_OPTIONS_BYTES, MIN_FILES_GROUP,
};

const MAX_LABEL_BYTES: usize = MAX_LABEL_CHARS * 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldPolicy {
    WatchlistOnly,
    WatchlistWithOptions,
    MetadataEnrich,
    Group,
}

impl FieldPolicy {
    fn allow_labels(self) -> bool {
        matches!(self, Self::Group)
    }

    fn allow_options(self) -> bool {
        !matches!(self, Self::WatchlistOnly)
    }

    /// Only the metadata-aware count/pick endpoints accept the optional
    /// metadata map; `parse`, `metadata/enrich`, and group requests reject it.
    fn allow_metadata(self) -> bool {
        matches!(self, Self::WatchlistWithOptions)
    }

    fn max_watchlists(self) -> usize {
        if self.allow_labels() {
            MAX_FILES_GROUP
        } else {
            MAX_FILES_RANDOM
        }
    }

    fn allow_missing_watchlist(self) -> bool {
        matches!(self, Self::MetadataEnrich)
    }

    fn options_limit(self) -> usize {
        if matches!(self, Self::MetadataEnrich) {
            crate::metadata::MAX_ENRICH_OPTIONS_BYTES
        } else {
            MAX_OPTIONS_BYTES
        }
    }
}

#[derive(Debug)]
pub struct FormFields {
    pub watchlists: Vec<WatchlistUpload>,
    pub labels: Vec<String>,
    pub options: Option<String>,
    pub metadata: Option<String>,
}

#[derive(Debug)]
pub struct WatchlistUpload {
    pub filename: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug)]
pub struct SingleUpload {
    pub upload: WatchlistUpload,
    pub options: Option<String>,
    pub metadata: Option<String>,
}

#[derive(Debug)]
pub struct ParticipantUpload {
    pub label: String,
    pub upload: WatchlistUpload,
}

#[derive(Debug)]
pub struct GroupUpload {
    pub participants: Vec<ParticipantUpload>,
    pub options: Option<String>,
}

impl FormFields {
    pub fn into_single(self) -> Result<SingleUpload, CoreError> {
        let Some(upload) = self.watchlists.into_iter().next() else {
            return Err(CoreError::MissingRequiredField("watchlist".to_owned()));
        };
        Ok(SingleUpload {
            upload,
            options: self.options,
            metadata: self.metadata,
        })
    }

    pub fn into_group(self) -> Result<GroupUpload, CoreError> {
        if self.labels.len() != self.watchlists.len() {
            return Err(CoreError::LabelCountMismatch {
                labels: self.labels.len(),
                files: self.watchlists.len(),
            });
        }
        let participants = self
            .labels
            .into_iter()
            .zip(self.watchlists)
            .map(|(label, upload)| ParticipantUpload { label, upload })
            .collect();
        Ok(GroupUpload {
            participants,
            options: self.options,
        })
    }
}

pub fn require_multipart(
    headers: &HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<Multipart, CoreError> {
    let is_multipart = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(|media_type| {
            media_type
                .trim()
                .eq_ignore_ascii_case("multipart/form-data")
        })
        .unwrap_or(false);
    if !is_multipart {
        return Err(CoreError::UnsupportedMediaType);
    }
    multipart.map_err(|_| {
        CoreError::InvalidMultipart("multipart boundary is missing or invalid".to_owned())
    })
}

pub async fn read_form(
    multipart: &mut Multipart,
    policy: FieldPolicy,
    body_limit: usize,
) -> Result<FormFields, CoreError> {
    let mut watchlists: Vec<WatchlistUpload> = Vec::new();
    let mut labels: Vec<String> = Vec::new();
    let mut options: Option<String> = None;
    let mut metadata: Option<String> = None;
    let max_watchlists = policy.max_watchlists();

    loop {
        let next = multipart
            .next_field()
            .await
            .map_err(|err| map_multipart_error(&err, body_limit))?;
        let Some(mut field) = next else {
            break;
        };
        let Some(name) = field.name().map(|name| name.to_owned()) else {
            return Err(CoreError::InvalidMultipart(
                "multipart field name is missing".to_owned(),
            ));
        };
        match name.as_str() {
            "watchlist" => {
                if watchlists.len() >= max_watchlists {
                    let count = watchlists.len().saturating_add(1);
                    return Err(CoreError::TooManyFiles {
                        count,
                        max: max_watchlists,
                    });
                }
                let Some(filename) = field.file_name().map(|name| name.to_owned()) else {
                    return Err(CoreError::InvalidMultipart(
                        "watchlist field must include a filename".to_owned(),
                    ));
                };
                if filename.is_empty() {
                    return Err(CoreError::InvalidMultipart(
                        "watchlist field must include a filename".to_owned(),
                    ));
                }
                let bytes = match read_capped(&mut field, MAX_FILE_BYTES, body_limit).await {
                    Ok(bytes) => bytes,
                    Err(FieldReadError::TooLarge) => {
                        return Err(CoreError::FileTooLarge {
                            limit: MAX_FILE_BYTES,
                        });
                    }
                    Err(FieldReadError::Multipart(err)) => return Err(err),
                };
                watchlists.push(WatchlistUpload { filename, bytes });
            }
            "label" => {
                if !policy.allow_labels() {
                    return Err(CoreError::UnexpectedField("label".to_owned()));
                }
                let bytes = match read_capped(&mut field, MAX_LABEL_BYTES, body_limit).await {
                    Ok(bytes) => bytes,
                    Err(FieldReadError::TooLarge) => {
                        return Err(CoreError::InvalidLabel(format!(
                            "labels must be at most {MAX_LABEL_CHARS} characters"
                        )));
                    }
                    Err(FieldReadError::Multipart(err)) => return Err(err),
                };
                let label = String::from_utf8(bytes).map_err(|_| {
                    CoreError::InvalidLabel("labels must be valid UTF-8".to_owned())
                })?;
                labels.push(label);
            }
            "options" => {
                if !policy.allow_options() {
                    return Err(CoreError::UnexpectedField("options".to_owned()));
                }
                if options.is_some() {
                    return Err(CoreError::UnexpectedField("options".to_owned()));
                }
                let bytes =
                    match read_capped(&mut field, policy.options_limit(), body_limit).await {
                        Ok(bytes) => bytes,
                        Err(FieldReadError::TooLarge) => {
                            return Err(CoreError::InvalidOptions(
                                "options payload is too large".to_owned(),
                            ));
                        }
                        Err(FieldReadError::Multipart(err)) => return Err(err),
                    };
                let text = String::from_utf8(bytes).map_err(|_| {
                    CoreError::InvalidOptions("options must be valid UTF-8 text".to_owned())
                })?;
                options = Some(text);
            }
            "metadata" => {
                if !policy.allow_metadata() {
                    return Err(CoreError::UnexpectedField("metadata".to_owned()));
                }
                if metadata.is_some() {
                    return Err(CoreError::UnexpectedField("metadata".to_owned()));
                }
                let bytes = match read_capped(&mut field, MAX_METADATA_BYTES, body_limit).await {
                    Ok(bytes) => bytes,
                    Err(FieldReadError::TooLarge) => {
                        return Err(CoreError::RequestTooLarge {
                            limit: MAX_METADATA_BYTES,
                        });
                    }
                    Err(FieldReadError::Multipart(err)) => return Err(err),
                };
                let text = String::from_utf8(bytes).map_err(|_| {
                    CoreError::InvalidOptions("metadata must be valid UTF-8 text".to_owned())
                })?;
                metadata = Some(text);
            }
            _ => {
                return Err(CoreError::InvalidMultipart(
                    "unknown multipart field".to_owned(),
                ));
            }
        }
    }

    if policy.allow_labels() {
        if labels.len() != watchlists.len() {
            return Err(CoreError::LabelCountMismatch {
                labels: labels.len(),
                files: watchlists.len(),
            });
        }
        if watchlists.len() < MIN_FILES_GROUP {
            return Err(CoreError::InsufficientParticipants {
                count: watchlists.len(),
                min: MIN_FILES_GROUP,
            });
        }
    } else if watchlists.is_empty() && !policy.allow_missing_watchlist() {
        return Err(CoreError::MissingRequiredField("watchlist".to_owned()));
    }

    Ok(FormFields {
        watchlists,
        labels,
        options,
        metadata,
    })
}

enum FieldReadError {
    TooLarge,
    Multipart(CoreError),
}

async fn read_capped(
    field: &mut Field<'_>,
    limit: usize,
    body_limit: usize,
) -> Result<Vec<u8>, FieldReadError> {
    let mut data: Vec<u8> = Vec::new();
    loop {
        match field.chunk().await {
            Ok(Some(chunk)) => {
                if data.len().saturating_add(chunk.len()) > limit {
                    return Err(FieldReadError::TooLarge);
                }
                data.extend_from_slice(&chunk);
            }
            Ok(None) => return Ok(data),
            Err(err) => {
                let mapped = map_multipart_error(&err, body_limit);
                return Err(FieldReadError::Multipart(mapped));
            }
        }
    }
}

fn map_multipart_error(err: &MultipartError, body_limit: usize) -> CoreError {
    if err.status() == StatusCode::PAYLOAD_TOO_LARGE {
        CoreError::RequestTooLarge { limit: body_limit }
    } else {
        CoreError::InvalidMultipart("multipart request body could not be parsed".to_owned())
    }
}
