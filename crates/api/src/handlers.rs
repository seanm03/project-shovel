//! Request handlers exposing the transport-neutral core over HTTP.

use axum::Extension;
use axum::Json;
use axum::extract::multipart::MultipartRejection;
use axum::extract::{Multipart, State};
use axum::http::HeaderMap;
use axum::response::Response;
use serde::Serialize;
use toolboxd_core::Capabilities;
use toolboxd_core::CoreError;
use toolboxd_core::GroupWatchlistOutput;
use toolboxd_core::ParticipantInput;
use toolboxd_core::RandomPickerOutput;
use toolboxd_core::WatchlistStats;
use toolboxd_core::capabilities as core_capabilities;
use toolboxd_core::compare_watchlists as core_compare_watchlists;
use toolboxd_core::count_eligible as core_count_eligible;
use toolboxd_core::limits::MAX_TOTAL_ROWS_GROUP;
use toolboxd_core::parse_group_options_json;
use toolboxd_core::parse_random_options_json;
use toolboxd_core::parse_watchlist as core_parse_watchlist;
use toolboxd_core::pick_random as core_pick_random;

use crate::error::ApiError;
use crate::error::not_found_response;
use crate::multipart::FieldPolicy;
use crate::multipart::GroupUpload;
use crate::multipart::SingleUpload;
use crate::multipart::read_form;
use crate::multipart::require_multipart;
use crate::state::AppState;
use crate::state::RequestBodyLimit;

#[derive(Debug, Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
}

pub async fn health() -> Json<HealthResponse> {
    Json(HealthResponse { status: "ok" })
}

pub async fn capabilities() -> Json<Capabilities> {
    Json(core_capabilities())
}

pub async fn not_found() -> Response {
    not_found_response()
}

pub async fn parse_watchlist(
    Extension(RequestBodyLimit(body_limit)): Extension<RequestBodyLimit>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<Json<WatchlistStats>, ApiError> {
    let mut multipart = require_multipart(&headers, multipart)?;
    let form = read_form(&mut multipart, FieldPolicy::WatchlistOnly, body_limit).await?;
    let SingleUpload { upload, .. } = form.into_single()?;
    let stats = run_blocking(move || {
        core_parse_watchlist(&upload.bytes, &upload.filename).map(|parsed| parsed.stats)
    })
    .await?;
    Ok(Json(stats))
}

pub async fn count_eligible(
    Extension(RequestBodyLimit(body_limit)): Extension<RequestBodyLimit>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<Json<usize>, ApiError> {
    let mut multipart = require_multipart(&headers, multipart)?;
    let form = read_form(
        &mut multipart,
        FieldPolicy::WatchlistWithOptions,
        body_limit,
    )
    .await?;
    let SingleUpload { upload, options } = form.into_single()?;
    let count = run_blocking(move || {
        let options = parse_random_options_json(options.as_deref().unwrap_or(""))?;
        let parsed = core_parse_watchlist(&upload.bytes, &upload.filename)?;
        core_count_eligible(&parsed, options.filters.as_ref())
    })
    .await?;
    Ok(Json(count))
}

pub async fn pick_random(
    State(state): State<AppState>,
    Extension(RequestBodyLimit(body_limit)): Extension<RequestBodyLimit>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<Json<RandomPickerOutput>, ApiError> {
    let mut multipart = require_multipart(&headers, multipart)?;
    let form = read_form(
        &mut multipart,
        FieldPolicy::WatchlistWithOptions,
        body_limit,
    )
    .await?;
    let SingleUpload { upload, options } = form.into_single()?;
    let seed_source = state.shared_seed_source();
    let output = run_blocking(move || {
        let options = parse_random_options_json(options.as_deref().unwrap_or(""))?;
        let parsed = core_parse_watchlist(&upload.bytes, &upload.filename)?;
        core_pick_random(&parsed, &options, &seed_source)
    })
    .await?;
    Ok(Json(output))
}

pub async fn compare_watchlists(
    Extension(RequestBodyLimit(body_limit)): Extension<RequestBodyLimit>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<Json<GroupWatchlistOutput>, ApiError> {
    let mut multipart = require_multipart(&headers, multipart)?;
    let form = read_form(&mut multipart, FieldPolicy::Group, body_limit).await?;
    let GroupUpload {
        participants,
        options,
    } = form.into_group()?;
    let output = run_blocking(move || {
        let options = parse_group_options_json(options.as_deref().unwrap_or(""))?;
        let mut inputs: Vec<ParticipantInput> = Vec::with_capacity(participants.len());
        let mut total_rows = 0usize;
        for participant in participants {
            let parsed =
                core_parse_watchlist(&participant.upload.bytes, &participant.upload.filename)?;
            total_rows += parsed.stats.row_count;
            if total_rows > MAX_TOTAL_ROWS_GROUP {
                return Err(CoreError::TooManyRows {
                    limit: MAX_TOTAL_ROWS_GROUP,
                });
            }
            inputs.push(ParticipantInput {
                label: participant.label,
                parsed,
            });
        }
        core_compare_watchlists(&inputs, &options)
    })
    .await?;
    Ok(Json(output))
}

async fn run_blocking<T, F>(work: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, CoreError> + Send + 'static,
{
    match tokio::task::spawn_blocking(work).await {
        Ok(result) => result.map_err(ApiError::from),
        Err(_) => Err(ApiError::internal()),
    }
}
