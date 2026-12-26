//! Request handlers exposing the transport-neutral core over HTTP.

use std::collections::HashSet;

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
use toolboxd_core::MetadataMap;
use toolboxd_core::ParsedWatchlist;
use toolboxd_core::ParticipantInput;
use toolboxd_core::RandomPickerOutput;
use toolboxd_core::WatchlistStats;
use toolboxd_core::capabilities as core_capabilities;
use toolboxd_core::compare_watchlists as core_compare_watchlists;
use toolboxd_core::count_eligible_with_metadata;
use toolboxd_core::limits::MAX_TOTAL_ROWS_GROUP;
use toolboxd_core::parse_group_options_json;
use toolboxd_core::parse_metadata_map_json;
use toolboxd_core::parse_random_options_json;
use toolboxd_core::parse_watchlist as core_parse_watchlist;
use toolboxd_core::pick_random_with_metadata;

use crate::error::ApiError;
use crate::error::not_found_response;
use crate::metadata::EnrichMode;
use crate::metadata::EnrichPlanError;
use crate::metadata::EnrichResponse;
use crate::metadata::EnrichSummary;
use crate::metadata::parse_enrich_options;
use crate::metadata::plan_enrichment;
use crate::metadata::plan_items_enrichment;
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

pub async fn capabilities(State(state): State<AppState>) -> Json<Capabilities> {
    let mut capabilities = core_capabilities();
    capabilities.metadata = Some(state.metadata_capabilities());
    Json(capabilities)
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
    let SingleUpload {
        upload,
        options,
        metadata,
    } = form.into_single()?;
    let count = run_blocking(move || {
        let options = parse_random_options_json(options.as_deref().unwrap_or(""))?;
        let parsed = core_parse_watchlist(&upload.bytes, &upload.filename)?;
        let metadata = parse_metadata_for_watchlist(metadata.as_deref(), &parsed)?;
        count_eligible_with_metadata(&parsed, options.filters.as_ref(), metadata.as_ref())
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
    let SingleUpload {
        upload,
        options,
        metadata,
    } = form.into_single()?;
    let seed_source = state.shared_seed_source();
    let output = run_blocking(move || {
        let options = parse_random_options_json(options.as_deref().unwrap_or(""))?;
        let parsed = core_parse_watchlist(&upload.bytes, &upload.filename)?;
        let metadata = parse_metadata_for_watchlist(metadata.as_deref(), &parsed)?;
        pick_random_with_metadata(&parsed, &options, &seed_source, metadata.as_ref())
    })
    .await?;
    Ok(Json(output))
}

pub async fn enrich_metadata(
    State(state): State<AppState>,
    Extension(RequestBodyLimit(body_limit)): Extension<RequestBodyLimit>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<Json<EnrichResponse>, ApiError> {
    let Some(service) = state.metadata.clone() else {
        return Err(ApiError::metadata_unavailable());
    };
    if !service.is_enabled() {
        return Err(ApiError::metadata_unavailable());
    }
    let mut multipart = require_multipart(&headers, multipart)?;
    let form = read_form(&mut multipart, FieldPolicy::MetadataEnrich, body_limit).await?;
    let options = parse_enrich_options(form.options.as_deref().unwrap_or(""))?;
    let (max_films, batch_size) = {
        let config = service.config();
        (config.max_films, config.batch_size)
    };
    let plan = if matches!(options.mode, EnrichMode::Items { .. }) {
        if !form.watchlists.is_empty() {
            return Err(CoreError::InvalidOptions(
                "items mode does not accept a watchlist".to_owned(),
            )
            .into());
        }
        plan_items_enrichment(&options, max_films, batch_size).map_err(map_enrich_plan_error)?
    } else {
        let Some(upload) = form.watchlists.into_iter().next() else {
            return Err(CoreError::MissingRequiredField("watchlist".to_owned()).into());
        };
        let parsed =
            run_blocking(move || core_parse_watchlist(&upload.bytes, &upload.filename)).await?;
        plan_enrichment(&parsed, &options, max_films, batch_size).map_err(map_enrich_plan_error)?
    };
    let films = service.enrich(plan.inputs).await.map_err(ApiError::from)?;
    let summary = EnrichSummary::from_films(&films);
    Ok(Json(EnrichResponse {
        total_candidates: plan.total_candidates,
        offset: plan.offset,
        limit: plan.limit,
        next_offset: plan.next_offset,
        max_films,
        films,
        summary,
    }))
}

fn map_enrich_plan_error(error: EnrichPlanError) -> ApiError {
    match error {
        EnrichPlanError::Options(error) => ApiError::from(error),
        EnrichPlanError::LimitExceeded { limit, candidates } => {
            ApiError::metadata_limit_exceeded(limit, candidates)
        }
    }
}

/// Parses and validates the optional metadata map, then drops keys that do not
/// belong to the parsed watchlist.
fn parse_metadata_for_watchlist(
    metadata_json: Option<&str>,
    parsed: &ParsedWatchlist,
) -> Result<Option<MetadataMap>, CoreError> {
    let Some(metadata_json) = metadata_json else {
        return Ok(None);
    };
    let map = parse_metadata_map_json(metadata_json)?;
    let known: HashSet<&str> = parsed
        .films
        .iter()
        .map(|film| film.key.dedupe_key.as_str())
        .collect();
    let filtered: MetadataMap = map
        .into_iter()
        .filter(|(key, _)| known.contains(key.as_str()))
        .collect();
    Ok(Some(filtered))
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
