#![forbid(unsafe_code)]

//! Opt-in native HTTP adapter exposing the transport-neutral core over Axum.

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::routing::{get, post};
use tower::limit::ConcurrencyLimitLayer;
use tower_http::limit::RequestBodyLimitLayer;

pub mod config;
pub mod error;
pub mod handlers;
pub mod metadata;
pub mod middleware;
pub mod multipart;
pub mod state;

pub use config::{ApiConfig, ConfigError};
pub use error::ApiError;
pub use middleware::RateLimitCleanup;
pub use state::{AppState, RequestBodyLimit};

pub fn build_router(config: ApiConfig) -> Router {
    build_router_with_state(config, AppState::default()).0
}

pub fn build_router_with_state(config: ApiConfig, state: AppState) -> (Router, RateLimitCleanup) {
    let max_concurrency = config.max_concurrency.max(1);
    let state = state.with_default_metadata(&config.metadata);
    let processing = Router::new()
        .route("/api/v1/watchlist/parse", post(handlers::parse_watchlist))
        .route(
            "/api/v1/watchlist/count-eligible",
            post(handlers::count_eligible),
        )
        .route("/api/v1/random-picker", post(handlers::pick_random))
        .route("/api/v1/metadata/enrich", post(handlers::enrich_metadata))
        .route(
            "/api/v1/group-watchlist",
            post(handlers::compare_watchlists),
        )
        .layer(ConcurrencyLimitLayer::new(max_concurrency));

    let router = Router::new()
        .route("/api/v1/health", get(handlers::health))
        .route("/api/v1/capabilities", get(handlers::capabilities))
        .merge(processing)
        .fallback(handlers::not_found)
        .with_state(state)
        .layer(DefaultBodyLimit::disable())
        .layer(RequestBodyLimitLayer::new(config.request_body_limit))
        .layer(axum::Extension(RequestBodyLimit(config.request_body_limit)));

    let (router, cleanup) = middleware::apply_rate_limit(router, &config);
    let router = middleware::apply_outer_layers(router, &config);
    (router, cleanup)
}
