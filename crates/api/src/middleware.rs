//! Middleware stack: exact-origin CORS, security headers, JSON error
//! envelopes, sanitized logging, timeout, rate limiting, and body limits.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::Request;
use axum::http::header::{self, HeaderValue};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use toolboxd_core::limits::MAX_REQUEST_BODY_BYTES;
use tower::ServiceBuilder;
use tower_governor::governor::GovernorConfigBuilder;
use tower_governor::key_extractor::SmartIpKeyExtractor;
use tower_governor::{GovernorError, GovernorLayer};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::timeout::TimeoutLayer;

use crate::config::ApiConfig;
use crate::error::CODE_INTERNAL_ERROR;
use crate::error::CODE_METHOD_NOT_ALLOWED;
use crate::error::CODE_NOT_FOUND;
use crate::error::CODE_RATE_LIMITED;
use crate::error::CODE_REQUEST_TIMEOUT;
use crate::error::CODE_REQUEST_TOO_LARGE;
use crate::error::CODE_SERVICE_UNAVAILABLE;
use crate::error::CODE_UNPROCESSABLE_ENTITY;
use crate::error::CODE_UPSTREAM_TIMEOUT;
use crate::error::ErrorCodeTag;
use crate::error::error_envelope;
use crate::error::internal_error_response;
use crate::state::RequestBodyLimit;

#[derive(Clone, Default)]
pub struct RateLimitCleanup {
    retain_recent: Option<Arc<dyn Fn() + Send + Sync>>,
}

impl RateLimitCleanup {
    fn new<F>(retain_recent: F) -> Self
    where
        F: Fn() + Send + Sync + 'static,
    {
        Self {
            retain_recent: Some(Arc::new(retain_recent)),
        }
    }

    pub fn retain_recent(&self) {
        if let Some(retain_recent) = &self.retain_recent {
            retain_recent();
        }
    }
}

pub(crate) fn apply_rate_limit(router: Router, config: &ApiConfig) -> (Router, RateLimitCleanup) {
    let period = Duration::from_secs(config.rate_limit_period_seconds.max(1));
    let burst = config.rate_limit_burst.max(1);
    if config.trust_proxy {
        let mut builder = GovernorConfigBuilder::default();
        let mut builder = builder.key_extractor(SmartIpKeyExtractor);
        builder.period(period);
        builder.burst_size(burst);
        let Some(governor_config) = builder.finish() else {
            return (router, RateLimitCleanup::default());
        };
        let limiter = governor_config.limiter().clone();
        let cleanup = RateLimitCleanup::new(move || limiter.retain_recent());
        let layer = GovernorLayer::new(governor_config).error_handler(governor_error_handler);
        (router.layer(layer), cleanup)
    } else {
        let mut builder = GovernorConfigBuilder::default();
        builder.period(period);
        builder.burst_size(burst);
        let Some(governor_config) = builder.finish() else {
            return (router, RateLimitCleanup::default());
        };
        let limiter = governor_config.limiter().clone();
        let cleanup = RateLimitCleanup::new(move || limiter.retain_recent());
        let layer = GovernorLayer::new(governor_config).error_handler(governor_error_handler);
        (router.layer(layer), cleanup)
    }
}

pub(crate) fn apply_outer_layers(router: Router, config: &ApiConfig) -> Router {
    let timeout_layer =
        TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, config.request_timeout);
    let layers = ServiceBuilder::new()
        .layer(cors_layer(&config.allowed_origins))
        .layer(axum::middleware::from_fn(add_security_headers))
        .layer(axum::Extension(RequestBodyLimit(config.request_body_limit)))
        .layer(axum::middleware::from_fn(normalize_error_envelopes))
        .layer(axum::middleware::from_fn(log_requests))
        .layer(timeout_layer);
    router.layer(layers)
}

fn cors_layer(allowed_origins: &[String]) -> CorsLayer {
    let origins: Vec<HeaderValue> = allowed_origins
        .iter()
        .filter(|origin| !origin.contains('*'))
        .filter_map(|origin| HeaderValue::from_str(origin.as_str()).ok())
        .collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([Method::GET, Method::POST])
        .allow_headers([header::CONTENT_TYPE, header::ACCEPT])
        .max_age(Duration::from_secs(600))
        .vary([header::ORIGIN])
}

fn governor_error_handler(error: GovernorError) -> Response {
    match error {
        GovernorError::TooManyRequests { wait_time, .. } => {
            let mut response = error_envelope(
                StatusCode::TOO_MANY_REQUESTS,
                CODE_RATE_LIMITED,
                "Too many requests.",
                Vec::new(),
            );
            let retry_after = wait_time.max(1).to_string();
            if let Ok(value) = HeaderValue::from_str(&retry_after) {
                response.headers_mut().insert(header::RETRY_AFTER, value);
            }
            response
        }
        GovernorError::UnableToExtractKey => internal_error_response(),
        GovernorError::Other { code, .. } => {
            if code == StatusCode::TOO_MANY_REQUESTS {
                error_envelope(
                    StatusCode::TOO_MANY_REQUESTS,
                    CODE_RATE_LIMITED,
                    "Too many requests.",
                    Vec::new(),
                )
            } else {
                internal_error_response()
            }
        }
    }
}

pub async fn add_security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

pub async fn normalize_error_envelopes(request: Request, next: Next) -> Response {
    let body_limit = request
        .extensions()
        .get::<RequestBodyLimit>()
        .map_or(MAX_REQUEST_BODY_BYTES, |limit| limit.0);
    let response = next.run(request).await;
    normalize_error_response(response, body_limit)
}

pub async fn log_requests(request: Request, next: Next) -> Response {
    let method = static_method(request.method());
    let endpoint = static_endpoint(request.uri().path());
    let started = Instant::now();
    let response = next.run(request).await;
    let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let status = response.status().as_u16();
    let error_code = error_code_for_log(&response);
    tracing::info!(
        target: "toolboxd_api",
        event = "api.request",
        endpoint = endpoint,
        method = method,
        status = status,
        duration_ms = duration_ms,
        error_code = error_code,
        "request completed"
    );
    response
}

fn static_endpoint(path: &str) -> &'static str {
    match path {
        "/api/v1/health" => "health",
        "/api/v1/capabilities" => "capabilities",
        "/api/v1/watchlist/parse" => "watchlist.parse",
        "/api/v1/watchlist/count-eligible" => "watchlist.count_eligible",
        "/api/v1/random-picker" => "random_picker",
        "/api/v1/metadata/enrich" => "metadata.enrich",
        "/api/v1/group-watchlist" => "group_watchlist",
        _ => "unknown",
    }
}

fn static_method(method: &Method) -> &'static str {
    if method == Method::GET {
        "GET"
    } else if method == Method::POST {
        "POST"
    } else {
        "OTHER"
    }
}

fn error_code_for_log(response: &Response) -> &'static str {
    if let Some(tag) = response.extensions().get::<ErrorCodeTag>() {
        return tag.0;
    }
    let status = response.status();
    if status.is_client_error() || status.is_server_error() {
        status_error_code(status)
    } else {
        "NONE"
    }
}

pub fn normalize_error_response(response: Response, body_limit: usize) -> Response {
    let status = response.status();
    if !is_normalized_status(status) || is_json_response(&response) {
        return response;
    }
    let (parts, _body) = response.into_parts();
    let code = status_error_code(status);
    let message = status_error_message(status, body_limit);
    let mut normalized = error_envelope(status, code, &message, Vec::new());
    if let Some(allow) = parts.headers.get(header::ALLOW) {
        normalized
            .headers_mut()
            .insert(header::ALLOW, allow.clone());
    }
    if let Some(retry_after) = parts.headers.get(header::RETRY_AFTER) {
        normalized
            .headers_mut()
            .insert(header::RETRY_AFTER, retry_after.clone());
    }
    normalized
}

fn is_normalized_status(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::NOT_FOUND
            | StatusCode::METHOD_NOT_ALLOWED
            | StatusCode::REQUEST_TIMEOUT
            | StatusCode::PAYLOAD_TOO_LARGE
            | StatusCode::UNPROCESSABLE_ENTITY
            | StatusCode::TOO_MANY_REQUESTS
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::GATEWAY_TIMEOUT
            | StatusCode::INTERNAL_SERVER_ERROR
    )
}

fn is_json_response(response: &Response) -> bool {
    response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"))
}

fn status_error_code(status: StatusCode) -> &'static str {
    match status {
        StatusCode::NOT_FOUND => CODE_NOT_FOUND,
        StatusCode::METHOD_NOT_ALLOWED => CODE_METHOD_NOT_ALLOWED,
        StatusCode::REQUEST_TIMEOUT => CODE_REQUEST_TIMEOUT,
        StatusCode::PAYLOAD_TOO_LARGE => CODE_REQUEST_TOO_LARGE,
        StatusCode::UNPROCESSABLE_ENTITY => CODE_UNPROCESSABLE_ENTITY,
        StatusCode::TOO_MANY_REQUESTS => CODE_RATE_LIMITED,
        StatusCode::SERVICE_UNAVAILABLE => CODE_SERVICE_UNAVAILABLE,
        StatusCode::GATEWAY_TIMEOUT => CODE_UPSTREAM_TIMEOUT,
        status if status.is_client_error() => "CLIENT_ERROR",
        _ => CODE_INTERNAL_ERROR,
    }
}

fn status_error_message(status: StatusCode, body_limit: usize) -> String {
    match status {
        StatusCode::NOT_FOUND => "The requested endpoint does not exist.".to_owned(),
        StatusCode::METHOD_NOT_ALLOWED => {
            "The request method is not allowed for this endpoint.".to_owned()
        }
        StatusCode::REQUEST_TIMEOUT => "The request timed out.".to_owned(),
        StatusCode::PAYLOAD_TOO_LARGE => {
            format!("The request body exceeds the {body_limit}-byte limit.")
        }
        StatusCode::UNPROCESSABLE_ENTITY => "The request could not be processed.".to_owned(),
        StatusCode::TOO_MANY_REQUESTS => "Too many requests.".to_owned(),
        StatusCode::SERVICE_UNAVAILABLE => "Service is temporarily unavailable.".to_owned(),
        StatusCode::GATEWAY_TIMEOUT => "The upstream request timed out.".to_owned(),
        _ => "Internal error.".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use axum::response::IntoResponse;

    use super::*;

    #[test]
    fn endpoint_names_are_static_allowlist() {
        assert_eq!(static_endpoint("/api/v1/health"), "health");
        assert_eq!(
            static_endpoint("/api/v1/metadata/enrich"),
            "metadata.enrich"
        );
        assert_eq!(
            static_endpoint("/api/v1/metadata/enrich?title=SecretTitle"),
            "unknown"
        );
        assert_eq!(
            static_endpoint("/api/v1/random-picker?title=SecretTitle"),
            "unknown"
        );
        assert_eq!(
            static_endpoint("//evil.example/secret-filename.csv"),
            "unknown"
        );
    }

    #[test]
    fn methods_are_static_allowlist() {
        assert_eq!(static_method(&Method::GET), "GET");
        assert_eq!(static_method(&Method::POST), "POST");
        assert_eq!(static_method(&Method::DELETE), "OTHER");
    }

    #[test]
    fn normalizes_timeout_and_unavailable_envelopes() {
        let timeout = normalize_error_response(
            StatusCode::REQUEST_TIMEOUT.into_response(),
            MAX_REQUEST_BODY_BYTES,
        );
        assert_eq!(timeout.status(), StatusCode::REQUEST_TIMEOUT);
        assert!(is_json_response(&timeout));
        assert_eq!(
            timeout.extensions().get::<ErrorCodeTag>().map(|tag| tag.0),
            Some(CODE_REQUEST_TIMEOUT)
        );

        let unavailable = normalize_error_response(
            StatusCode::SERVICE_UNAVAILABLE.into_response(),
            MAX_REQUEST_BODY_BYTES,
        );
        assert_eq!(unavailable.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(is_json_response(&unavailable));
        assert_eq!(
            unavailable
                .extensions()
                .get::<ErrorCodeTag>()
                .map(|tag| tag.0),
            Some(CODE_SERVICE_UNAVAILABLE)
        );

        let unprocessable = normalize_error_response(
            StatusCode::UNPROCESSABLE_ENTITY.into_response(),
            MAX_REQUEST_BODY_BYTES,
        );
        assert_eq!(unprocessable.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(is_json_response(&unprocessable));
        assert_eq!(
            unprocessable
                .extensions()
                .get::<ErrorCodeTag>()
                .map(|tag| tag.0),
            Some(CODE_UNPROCESSABLE_ENTITY)
        );

        let gateway_timeout = normalize_error_response(
            StatusCode::GATEWAY_TIMEOUT.into_response(),
            MAX_REQUEST_BODY_BYTES,
        );
        assert_eq!(gateway_timeout.status(), StatusCode::GATEWAY_TIMEOUT);
        assert!(is_json_response(&gateway_timeout));
        assert_eq!(
            gateway_timeout
                .extensions()
                .get::<ErrorCodeTag>()
                .map(|tag| tag.0),
            Some(CODE_UPSTREAM_TIMEOUT)
        );
    }

    #[test]
    fn preserves_json_envelopes_and_allow_headers() {
        let json = error_envelope(StatusCode::NOT_FOUND, CODE_NOT_FOUND, "static", Vec::new());
        let normalized = normalize_error_response(json, MAX_REQUEST_BODY_BYTES);
        assert_eq!(
            normalized
                .extensions()
                .get::<ErrorCodeTag>()
                .map(|tag| tag.0),
            Some(CODE_NOT_FOUND)
        );

        let mut method_not_allowed = StatusCode::METHOD_NOT_ALLOWED.into_response();
        method_not_allowed
            .headers_mut()
            .insert(header::ALLOW, HeaderValue::from_static("POST"));
        let normalized = normalize_error_response(method_not_allowed, MAX_REQUEST_BODY_BYTES);
        assert_eq!(normalized.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(
            normalized
                .headers()
                .get(header::ALLOW)
                .and_then(|value| value.to_str().ok()),
            Some("POST")
        );
        assert_eq!(
            normalized
                .extensions()
                .get::<ErrorCodeTag>()
                .map(|tag| tag.0),
            Some(CODE_METHOD_NOT_ALLOWED)
        );
    }
}
