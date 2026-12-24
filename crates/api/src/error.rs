//! JSON error envelopes shared by handlers and middleware-generated responses.

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use toolboxd_core::{CoreError, CoreErrorBody, CoreErrorPayload};

pub const CODE_NOT_FOUND: &str = "NOT_FOUND";
pub const CODE_METHOD_NOT_ALLOWED: &str = "METHOD_NOT_ALLOWED";
pub const CODE_REQUEST_TIMEOUT: &str = "REQUEST_TIMEOUT";
pub const CODE_REQUEST_TOO_LARGE: &str = "REQUEST_TOO_LARGE";
pub const CODE_RATE_LIMITED: &str = "RATE_LIMITED";
pub const CODE_SERVICE_UNAVAILABLE: &str = "SERVICE_UNAVAILABLE";
pub const CODE_INTERNAL_ERROR: &str = "INTERNAL_ERROR";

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
}

impl ApiError {
    pub fn from_core(err: &CoreError) -> Self {
        let status =
            StatusCode::from_u16(err.http_status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        Self {
            status,
            body: CoreErrorBody::from(err),
            code: err.code(),
        }
    }

    pub fn internal() -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            body: CoreErrorBody {
                error: CoreErrorPayload {
                    code: CODE_INTERNAL_ERROR.to_owned(),
                    message: "Internal error.".to_owned(),
                    details: Vec::new(),
                },
            },
            code: CODE_INTERNAL_ERROR,
        }
    }
}

impl From<CoreError> for ApiError {
    fn from(value: CoreError) -> Self {
        Self::from_core(&value)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (self.status, Json(self.body)).into_response();
        response.extensions_mut().insert(ErrorCodeTag(self.code));
        response
    }
}
