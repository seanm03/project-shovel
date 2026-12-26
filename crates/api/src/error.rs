//! JSON error envelopes shared by handlers and middleware-generated responses.

use axum::Json;
use axum::http::StatusCode;
use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::response::{IntoResponse, Response};
use toolboxd_core::{CoreError, CoreErrorBody, CoreErrorPayload};

use crate::metadata::MetadataServiceError;

pub const CODE_NOT_FOUND: &str = "NOT_FOUND";
pub const CODE_METHOD_NOT_ALLOWED: &str = "METHOD_NOT_ALLOWED";
pub const CODE_REQUEST_TIMEOUT: &str = "REQUEST_TIMEOUT";
pub const CODE_REQUEST_TOO_LARGE: &str = "REQUEST_TOO_LARGE";
pub const CODE_RATE_LIMITED: &str = "RATE_LIMITED";
pub const CODE_SERVICE_UNAVAILABLE: &str = "SERVICE_UNAVAILABLE";
pub const CODE_INTERNAL_ERROR: &str = "INTERNAL_ERROR";
pub const CODE_INVALID_OPTIONS: &str = "INVALID_OPTIONS";
pub const CODE_METADATA_LIMIT_EXCEEDED: &str = "METADATA_LIMIT_EXCEEDED";
pub const CODE_METADATA_UNAVAILABLE: &str = "METADATA_UNAVAILABLE";
pub const CODE_UPSTREAM_TIMEOUT: &str = "UPSTREAM_TIMEOUT";
pub const CODE_UNPROCESSABLE_ENTITY: &str = "UNPROCESSABLE_ENTITY";

/// Static error code attached to responses so sanitized logging never parses bodies.
#[derive(Debug, Clone, Copy)]
pub struct ErrorCodeTag(pub &'static str);

pub fn error_envelope(
    status: StatusCode,
    code: &'static str,
    message: &str,
    details: Vec<String>,
) -> Response {
    let body = CoreErrorBody {
        error: CoreErrorPayload {
            code: code.to_owned(),
            message: message.to_owned(),
            details,
        },
    };
    let mut response = (status, Json(body)).into_response();
    response.extensions_mut().insert(ErrorCodeTag(code));
    response
}

pub fn not_found_response() -> Response {
    error_envelope(
        StatusCode::NOT_FOUND,
        CODE_NOT_FOUND,
        "The requested endpoint does not exist.",
        Vec::new(),
    )
}

pub fn internal_error_response() -> Response {
    error_envelope(
        StatusCode::INTERNAL_SERVER_ERROR,
        CODE_INTERNAL_ERROR,
        "Internal error.",
        Vec::new(),
    )
}

#[derive(Debug, Clone)]
pub struct ApiError {
    status: StatusCode,
    body: CoreErrorBody,
    code: &'static str,
    retry_after: Option<u64>,
}

impl ApiError {
    pub fn from_core(err: &CoreError) -> Self {
        let status =
            StatusCode::from_u16(err.http_status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        Self {
            status,
            body: CoreErrorBody::from(err),
            code: err.code(),
            retry_after: None,
        }
    }

    pub fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            CODE_INTERNAL_ERROR,
            "Internal error.",
            Vec::new(),
        )
    }

    pub fn metadata_unavailable() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            CODE_METADATA_UNAVAILABLE,
            "Metadata service is unavailable.",
            Vec::new(),
        )
    }

    pub fn metadata_limit_exceeded(limit: usize, candidates: usize) -> Self {
        Self::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            CODE_METADATA_LIMIT_EXCEEDED,
            &format!(
                "Metadata enrichment is limited to {limit} candidate films; narrow the watchlist with CSV-native filters first."
            ),
            vec![format!("limit={limit}"), format!("candidates={candidates}")],
        )
    }

    pub fn rate_limited(retry_after: Option<u64>) -> Self {
        let mut error = Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            CODE_RATE_LIMITED,
            "Too many requests.",
            Vec::new(),
        );
        error.retry_after = retry_after;
        error
    }

    pub fn upstream_timeout() -> Self {
        Self::new(
            StatusCode::GATEWAY_TIMEOUT,
            CODE_UPSTREAM_TIMEOUT,
            "The metadata upstream request timed out.",
            Vec::new(),
        )
    }

    fn new(status: StatusCode, code: &'static str, message: &str, details: Vec<String>) -> Self {
        Self {
            status,
            body: CoreErrorBody {
                error: CoreErrorPayload {
                    code: code.to_owned(),
                    message: message.to_owned(),
                    details,
                },
            },
            code,
            retry_after: None,
        }
    }
}

impl From<CoreError> for ApiError {
    fn from(value: CoreError) -> Self {
        Self::from_core(&value)
    }
}

impl From<MetadataServiceError> for ApiError {
    fn from(value: MetadataServiceError) -> Self {
        match value {
            MetadataServiceError::RateLimited { retry_after } => Self::rate_limited(retry_after),
            MetadataServiceError::UpstreamTimeout => Self::upstream_timeout(),
            MetadataServiceError::Unavailable => Self::metadata_unavailable(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let retry_after = self.retry_after;
        let mut response = (self.status, Json(self.body)).into_response();
        response.extensions_mut().insert(ErrorCodeTag(self.code));
        if let Some(seconds) = retry_after
            && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
        {
            response.headers_mut().insert(RETRY_AFTER, value);
        }
        response
    }
}
