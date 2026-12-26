//! Opt-in TMDb v3 metadata client, strict title/year matching, extraction,
//! concurrency/dedupe, and enrichment planning.
//!
//! Titles, years, and dedupe keys are untrusted request data: they are sent to
//! TMDb inside request queries but are never logged or echoed in errors. All
//! upstream access goes through the mockable [`TmdbTransport`] trait so tests
//! never touch the network.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use toolboxd_core::candidates::select_metadata_candidates;
use toolboxd_core::film_key::normalize_title;
use toolboxd_core::filters::FilterSpec;
use toolboxd_core::limits::MAX_OPTIONS_BYTES;
use toolboxd_core::metadata::{FilmMetadata, MetadataMatchStatus};
use toolboxd_core::model::Filters;
use toolboxd_core::tmdb::{
    MAX_QUERY_TITLE_CHARS, MAX_TMDB_RESPONSE_BYTES, TmdbItemResolution, TmdbLookupPrep,
    TmdbSearchDecision, prepare_tmdb_lookup, resolve_tmdb_details, resolve_tmdb_search,
};
use toolboxd_core::{CoreError, Film, MetadataCapabilities, ParsedWatchlist};
use url::Url;

use crate::config::MetadataConfig;

const MAX_KEYS: usize = 10;
const MAX_KEY_CHARS: usize = 256;
const MAX_ENRICH_ITEMS: usize = 1000;
/// Items mode carries up to 1,000 compact search items; keys/filters keep the
/// core 16 KiB options cap.
pub const MAX_ENRICH_OPTIONS_BYTES: usize = 128 * 1024;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Static upstream endpoint labels. Only these labels may appear in logs; URLs
/// and query strings are never logged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmdbEndpoint {
    Search,
    Details,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TmdbTransportRequest {
    pub endpoint: TmdbEndpoint,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TmdbTransportResponse {
    pub status: u16,
    pub retry_after: Option<u64>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmdbTransportError {
    Timeout,
    Connect,
    TooLarge,
}

/// Mockable HTTP transport for the TMDb API.
pub trait TmdbTransport: Send + Sync {
    fn get<'a>(
        &'a self,
        request: TmdbTransportRequest,
    ) -> BoxFuture<'a, Result<TmdbTransportResponse, TmdbTransportError>>;
}

#[derive(Clone)]
enum TmdbCredential {
    Bearer(String),
    ApiKey(String),
}

impl TmdbCredential {
    fn from_config(config: &MetadataConfig) -> Option<Self> {
        if let Some(token) = config.read_access_token.expose() {
            Some(Self::Bearer(token.to_owned()))
        } else {
            config
                .api_key
                .expose()
                .map(|key| Self::ApiKey(key.to_owned()))
        }
    }
}

impl fmt::Debug for TmdbCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("TmdbCredential(<redacted>)")
    }
}

/// Production transport backed by `reqwest` + rustls. Credentials are applied
/// here so callers and mocks never receive secret values.
pub struct ReqwestTransport {
    client: reqwest::Client,
    credential: TmdbCredential,
}

impl ReqwestTransport {
    pub fn new(config: &MetadataConfig) -> Option<Self> {
        let credential = TmdbCredential::from_config(config)?;
        let client = reqwest::Client::builder()
            .timeout(config.upstream_timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()?;
        Some(Self { client, credential })
    }

    fn request_url(&self, url: &str) -> Option<String> {
        match &self.credential {
            TmdbCredential::Bearer(_) => Some(url.to_owned()),
            TmdbCredential::ApiKey(key) => {
                let mut parsed = Url::parse(url).ok()?;
                parsed.query_pairs_mut().append_pair("api_key", key);
                Some(parsed.into())
            }
        }
    }
}

impl TmdbTransport for ReqwestTransport {
    fn get<'a>(
        &'a self,
        request: TmdbTransportRequest,
    ) -> BoxFuture<'a, Result<TmdbTransportResponse, TmdbTransportError>> {
        Box::pin(async move {
            let url = self
                .request_url(&request.url)
                .ok_or(TmdbTransportError::Connect)?;
            let mut builder = self
                .client
                .get(url)
                .header(reqwest::header::ACCEPT, "application/json");
            if let TmdbCredential::Bearer(token) = &self.credential {
                builder = builder.header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"));
            }
            let mut response = builder.send().await.map_err(map_reqwest_error)?;
            let status = response.status().as_u16();
            let retry_after = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse::<u64>().ok());
            if response
                .content_length()
                .is_some_and(|len| len > MAX_TMDB_RESPONSE_BYTES as u64)
            {
                return Err(TmdbTransportError::TooLarge);
            }
            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(map_reqwest_error)? {
                if body.len().saturating_add(chunk.len()) > MAX_TMDB_RESPONSE_BYTES {
                    return Err(TmdbTransportError::TooLarge);
                }
                body.extend_from_slice(&chunk);
            }
            Ok(TmdbTransportResponse {
                status,
                retry_after,
                body,
            })
        })
    }
}

fn map_reqwest_error(error: reqwest::Error) -> TmdbTransportError {
    if error.is_timeout() {
        TmdbTransportError::Timeout
    } else {
        TmdbTransportError::Connect
    }
}

/// Stable request-level metadata failures mapped to API error envelopes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MetadataServiceError {
    RateLimited { retry_after: Option<u64> },
    UpstreamTimeout,
    Unavailable,
}

#[derive(Clone)]
pub struct MetadataService {
    config: MetadataConfig,
    transport: Arc<dyn TmdbTransport>,
}

impl MetadataService {
    pub fn new(config: MetadataConfig, transport: Arc<dyn TmdbTransport>) -> Self {
        Self { config, transport }
    }

    /// Builds the production service when metadata is enabled and a credential
    /// is configured. Returns `None` otherwise so the endpoint stays disabled.
    pub fn from_config(config: &MetadataConfig) -> Option<Arc<Self>> {
        if !config.enabled {
            return None;
        }
        let transport = ReqwestTransport::new(config)?;
        Some(Arc::new(Self::new(config.clone(), Arc::new(transport))))
    }

    pub fn config(&self) -> &MetadataConfig {
        &self.config
    }

    pub fn is_enabled(&self) -> bool {
        self.config.enabled
    }

    pub fn capabilities(&self) -> MetadataCapabilities {
        self.config.capabilities()
    }

    /// Enriches the requested films in input order. Identical
    /// `(normalize_title, year)` lookups are deduplicated per request while a
    /// result is still returned for every requested film key.
    pub async fn enrich(
        self: &Arc<Self>,
        films: Vec<FilmLookupInput>,
    ) -> Result<Vec<EnrichedFilm>, MetadataServiceError> {
        let concurrency = self.config.concurrency.max(1);
        let mut lookups: Vec<UniqueLookup> = Vec::new();
        let mut by_lookup: HashMap<(String, Option<u16>), usize> = HashMap::new();
        let mut film_to_lookup: Vec<usize> = Vec::with_capacity(films.len());
        for film in &films {
            let norm = normalize_title(film.title.trim());
            let dedupe_key = (norm.clone(), film.year);
            let lookup_index = if let Some(&index) = by_lookup.get(&dedupe_key) {
                index
            } else {
                let index = lookups.len();
                by_lookup.insert(dedupe_key, index);
                lookups.push(UniqueLookup {
                    norm,
                    year: film.year,
                });
                index
            };
            film_to_lookup.push(lookup_index);
        }

        let cancel = Arc::new(AtomicBool::new(false));
        let mut outcomes: Vec<Option<Result<LookupOutcome, MetadataServiceError>>> =
            (0..lookups.len()).map(|_| None).collect();
        let mut start = 0usize;
        while start < lookups.len() && !cancel.load(Ordering::SeqCst) {
            let end = start.saturating_add(concurrency).min(lookups.len());
            let mut set = tokio::task::JoinSet::new();
            for (index, lookup) in lookups.iter().enumerate().take(end).skip(start) {
                let service = Arc::clone(self);
                let cancel = Arc::clone(&cancel);
                let norm = lookup.norm.clone();
                let year = lookup.year;
                set.spawn(async move {
                    let outcome = service.lookup_one(norm, year, cancel).await;
                    (index, outcome)
                });
            }
            while let Some(joined) = set.join_next().await {
                match joined {
                    Ok((index, Ok(outcome))) => outcomes[index] = Some(Ok(outcome)),
                    Ok((index, Err(error))) => {
                        cancel.store(true, Ordering::SeqCst);
                        outcomes[index] = Some(Err(error));
                    }
                    Err(_) => {
                        cancel.store(true, Ordering::SeqCst);
                        return Err(MetadataServiceError::Unavailable);
                    }
                }
            }
            start = end;
        }

        if let Some(index) = outcomes
            .iter()
            .position(|outcome| matches!(outcome, Some(Err(_))))
        {
            let error = outcomes[index]
                .as_ref()
                .and_then(|outcome| outcome.as_ref().err().cloned())
                .unwrap_or(MetadataServiceError::Unavailable);
            return Err(error);
        }

        let mut results = Vec::with_capacity(films.len());
        for (film, lookup_index) in films.into_iter().zip(film_to_lookup) {
            let outcome = outcomes[lookup_index]
                .as_ref()
                .and_then(|outcome| outcome.as_ref().ok().cloned())
                .unwrap_or(LookupOutcome::Error);
            let (status, metadata) = outcome.into_parts();
            results.push(EnrichedFilm {
                key: film.key,
                title: film.title,
                year: film.year,
                status,
                metadata,
            });
        }
        Ok(results)
    }

    async fn lookup_one(
        &self,
        norm: String,
        year: Option<u16>,
        cancel: Arc<AtomicBool>,
    ) -> Result<LookupOutcome, MetadataServiceError> {
        if cancel.load(Ordering::SeqCst) {
            return Ok(LookupOutcome::Error);
        }
        let mut search_url = match prepare_tmdb_lookup(&norm, year) {
            TmdbLookupPrep::Search { url } => url,
            TmdbLookupPrep::Done { status } => return Ok(LookupOutcome::from_status(status)),
        };
        let mut retried_without_year = false;
        loop {
            let body = self.search(search_url).await?;
            let decision = resolve_tmdb_search(&body, &norm, year)
                .map_err(|_| MetadataServiceError::Unavailable)?;
            match decision {
                TmdbSearchDecision::RetryWithoutYear { url } if !retried_without_year => {
                    if cancel.load(Ordering::SeqCst) {
                        return Ok(LookupOutcome::Error);
                    }
                    retried_without_year = true;
                    search_url = url;
                }
                // `resolve_tmdb_search` is stateless; an empty response to the
                // no-year retry is a terminal unmatched result.
                TmdbSearchDecision::RetryWithoutYear { .. } => {
                    return Ok(LookupOutcome::Unmatched);
                }
                TmdbSearchDecision::Details {
                    tmdb_id,
                    details_url,
                    expected_year,
                } => {
                    if cancel.load(Ordering::SeqCst) {
                        return Ok(LookupOutcome::Error);
                    }
                    return self
                        .fetch_details(tmdb_id, details_url, &norm, expected_year)
                        .await;
                }
                TmdbSearchDecision::Done { status } => {
                    return Ok(LookupOutcome::from_status(status));
                }
            }
        }
    }

    async fn search(&self, url: String) -> Result<String, MetadataServiceError> {
        let request = TmdbTransportRequest {
            endpoint: TmdbEndpoint::Search,
            url,
        };
        let response = self.call_transport(request).await.map_err(fatal_error)?;
        Ok(response.body)
    }

    async fn fetch_details(
        &self,
        tmdb_id: u64,
        details_url: String,
        norm: &str,
        expected_year: Option<u16>,
    ) -> Result<LookupOutcome, MetadataServiceError> {
        let request = TmdbTransportRequest {
            endpoint: TmdbEndpoint::Details,
            url: details_url,
        };
        let response = match self.call_transport(request).await {
            Ok(response) => response,
            // Per-item details failures (timeout, 4xx other than auth, malformed
            // body) yield `status: "error"` for the item while the rest of the
            // request completes. Auth/rate-limit/connectivity/5xx fail the
            // request consistently.
            Err(CallError::Timeout | CallError::ClientStatus(_) | CallError::InvalidBody) => {
                return Ok(LookupOutcome::Error);
            }
            Err(error) => return Err(fatal_error(error)),
        };
        Ok(LookupOutcome::from_resolution(resolve_tmdb_details(
            &response.body,
            tmdb_id,
            norm,
            expected_year,
        )))
    }

    async fn call_transport(
        &self,
        request: TmdbTransportRequest,
    ) -> Result<UpstreamResponse, CallError> {
        let future = self.transport.get(request);
        let response = match tokio::time::timeout(self.config.upstream_timeout, future).await {
            Ok(Ok(response)) => response,
            Ok(Err(TmdbTransportError::Timeout)) => return Err(CallError::Timeout),
            Ok(Err(TmdbTransportError::Connect)) => return Err(CallError::Connectivity),
            Ok(Err(TmdbTransportError::TooLarge)) => return Err(CallError::InvalidBody),
            Err(_) => return Err(CallError::Timeout),
        };
        if (200..300).contains(&response.status) {
            if response.body.len() > MAX_TMDB_RESPONSE_BYTES {
                return Err(CallError::InvalidBody);
            }
            let body = String::from_utf8(response.body).map_err(|_| CallError::InvalidBody)?;
            Ok(UpstreamResponse { body })
        } else {
            Err(match response.status {
                429 => CallError::RateLimited {
                    retry_after: response.retry_after,
                },
                401 | 403 => CallError::Unauthorized,
                500..=599 => CallError::ServerError,
                status => CallError::ClientStatus(status),
            })
        }
    }
}

struct UniqueLookup {
    norm: String,
    year: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum LookupOutcome {
    Matched(FilmMetadata),
    Unmatched,
    Ambiguous,
    YearMismatch,
    Error,
}

impl LookupOutcome {
    fn from_status(status: MetadataMatchStatus) -> Self {
        match status {
            MetadataMatchStatus::Unmatched => Self::Unmatched,
            MetadataMatchStatus::Ambiguous => Self::Ambiguous,
            MetadataMatchStatus::YearMismatch => Self::YearMismatch,
            MetadataMatchStatus::Matched | MetadataMatchStatus::Error => Self::Error,
        }
    }

    fn from_resolution(resolution: TmdbItemResolution) -> Self {
        match (resolution.status, resolution.metadata) {
            (MetadataMatchStatus::Matched, Some(metadata)) => Self::Matched(metadata),
            (MetadataMatchStatus::Unmatched, _) => Self::Unmatched,
            (MetadataMatchStatus::Ambiguous, _) => Self::Ambiguous,
            (MetadataMatchStatus::YearMismatch, _) => Self::YearMismatch,
            (MetadataMatchStatus::Matched, None) | (MetadataMatchStatus::Error, _) => Self::Error,
        }
    }

    fn into_parts(self) -> (MetadataMatchStatus, Option<FilmMetadata>) {
        match self {
            Self::Matched(metadata) => (MetadataMatchStatus::Matched, Some(metadata)),
            Self::Unmatched => (MetadataMatchStatus::Unmatched, None),
            Self::Ambiguous => (MetadataMatchStatus::Ambiguous, None),
            Self::YearMismatch => (MetadataMatchStatus::YearMismatch, None),
            Self::Error => (MetadataMatchStatus::Error, None),
        }
    }
}

struct UpstreamResponse {
    body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CallError {
    RateLimited { retry_after: Option<u64> },
    Unauthorized,
    ServerError,
    ClientStatus(u16),
    Timeout,
    Connectivity,
    InvalidBody,
}

fn fatal_error(error: CallError) -> MetadataServiceError {
    match error {
        CallError::RateLimited { retry_after } => MetadataServiceError::RateLimited { retry_after },
        CallError::Timeout => MetadataServiceError::UpstreamTimeout,
        CallError::Unauthorized
        | CallError::ServerError
        | CallError::ClientStatus(_)
        | CallError::Connectivity
        | CallError::InvalidBody => MetadataServiceError::Unavailable,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilmLookupInput {
    pub key: String,
    pub title: String,
    pub year: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EnrichedFilm {
    pub key: String,
    pub title: String,
    pub year: Option<u16>,
    pub status: MetadataMatchStatus,
    pub metadata: Option<FilmMetadata>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub struct EnrichSummary {
    pub matched: usize,
    pub ambiguous: usize,
    pub year_mismatch: usize,
    pub unmatched: usize,
    pub error: usize,
}

impl EnrichSummary {
    pub fn from_films(films: &[EnrichedFilm]) -> Self {
        let mut summary = Self::default();
        for film in films {
            match film.status {
                MetadataMatchStatus::Matched => summary.matched += 1,
                MetadataMatchStatus::Ambiguous => summary.ambiguous += 1,
                MetadataMatchStatus::YearMismatch => summary.year_mismatch += 1,
                MetadataMatchStatus::Unmatched => summary.unmatched += 1,
                MetadataMatchStatus::Error => summary.error += 1,
            }
        }
        summary
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EnrichResponse {
    pub total_candidates: usize,
    pub offset: usize,
    pub limit: usize,
    pub next_offset: Option<usize>,
    pub max_films: usize,
    pub films: Vec<EnrichedFilm>,
    pub summary: EnrichSummary,
}

#[derive(Debug, Deserialize, Default)]
struct EnrichOptionsWire {
    #[serde(default)]
    keys: Option<Vec<String>>,
    #[serde(default)]
    filters: Option<EnrichFiltersWire>,
    #[serde(default)]
    items: Option<Vec<EnrichItemWire>>,
    #[serde(default)]
    offset: Option<usize>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
struct EnrichItemWire {
    #[serde(default)]
    key: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    year: Option<u16>,
}

#[derive(Debug, Deserialize, Default)]
struct EnrichFiltersWire {
    #[serde(default)]
    year_from: Option<u16>,
    #[serde(default)]
    year_to: Option<u16>,
    #[serde(default)]
    decades: Option<Vec<u16>>,
    #[serde(default)]
    title_contains: Option<String>,
    #[serde(default)]
    runtime_from: Option<u16>,
    #[serde(default)]
    runtime_to: Option<u16>,
    #[serde(default)]
    genres: Option<Vec<u16>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnrichMode {
    Keys(Vec<String>),
    Filters {
        filters: Filters,
        offset: usize,
        limit: Option<usize>,
    },
    Items {
        items: Vec<FilmLookupInput>,
        offset: usize,
        limit: Option<usize>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnrichOptions {
    pub mode: EnrichMode,
}

/// Parses the multipart `options` JSON for `POST /api/v1/metadata/enrich`.
/// Errors never include key or title values.
pub fn parse_enrich_options(options_json: &str) -> Result<EnrichOptions, CoreError> {
    if options_json.len() > MAX_ENRICH_OPTIONS_BYTES {
        return Err(CoreError::InvalidOptions(
            "options payload is too large".to_owned(),
        ));
    }
    let trimmed = options_json.trim();
    let wire: EnrichOptionsWire = if trimmed.is_empty() {
        EnrichOptionsWire::default()
    } else {
        serde_json::from_str(trimmed)
            .map_err(|_| CoreError::InvalidOptions("options could not be parsed".to_owned()))?
    };
    let EnrichOptionsWire {
        keys,
        filters,
        items,
        offset,
        limit,
    } = wire;
    if let Some(items) = items {
        if keys.is_some() || filters.is_some() {
            return Err(CoreError::InvalidOptions(
                "provide only one of keys, filters, or items".to_owned(),
            ));
        }
        if limit == Some(0) {
            return Err(CoreError::InvalidOptions(
                "limit must be greater than zero".to_owned(),
            ));
        }
        return Ok(EnrichOptions {
            mode: EnrichMode::Items {
                items: validate_items(items)?,
                offset: offset.unwrap_or(0),
                limit,
            },
        });
    }
    if options_json.len() > MAX_OPTIONS_BYTES {
        return Err(CoreError::InvalidOptions(
            "options payload is too large".to_owned(),
        ));
    }
    match (keys, filters) {
        (Some(keys), None) => Ok(EnrichOptions {
            mode: EnrichMode::Keys(validate_keys(keys)?),
        }),
        (None, Some(filters)) => {
            if filters.runtime_from.is_some()
                || filters.runtime_to.is_some()
                || filters.genres.is_some()
            {
                return Err(CoreError::InvalidOptions(
                    "runtime and genre filters are applied after metadata lookup".to_owned(),
                ));
            }
            let filters = Filters {
                year_from: filters.year_from,
                year_to: filters.year_to,
                decades: filters.decades,
                title_contains: filters.title_contains,
                runtime_from: None,
                runtime_to: None,
                genres: None,
            };
            FilterSpec::from_filters(Some(&filters))?;
            if limit == Some(0) {
                return Err(CoreError::InvalidOptions(
                    "limit must be greater than zero".to_owned(),
                ));
            }
            Ok(EnrichOptions {
                mode: EnrichMode::Filters {
                    filters,
                    offset: offset.unwrap_or(0),
                    limit,
                },
            })
        }
        (Some(_), Some(_)) => Err(CoreError::InvalidOptions(
            "provide either keys or filters, not both".to_owned(),
        )),
        (None, None) => Err(CoreError::InvalidOptions(
            "provide either keys, filters, or items".to_owned(),
        )),
    }
}

fn validate_items(items: Vec<EnrichItemWire>) -> Result<Vec<FilmLookupInput>, CoreError> {
    if items.is_empty() || items.len() > MAX_ENRICH_ITEMS {
        return Err(CoreError::InvalidOptions(format!(
            "items must contain between 1 and {MAX_ENRICH_ITEMS} entries"
        )));
    }
    let mut seen: HashSet<String> = HashSet::with_capacity(items.len());
    let mut normalized = Vec::with_capacity(items.len());
    for item in items {
        if item.key.is_empty()
            || item.key.len() > MAX_KEY_CHARS
            || item.key.chars().any(char::is_control)
        {
            return Err(CoreError::InvalidOptions(
                "items keys must be non-empty opaque identifiers".to_owned(),
            ));
        }
        if !seen.insert(item.key.clone()) {
            return Err(CoreError::InvalidOptions(
                "items keys must be unique".to_owned(),
            ));
        }
        let title = item.title.trim();
        if title.is_empty() || title.chars().count() > MAX_QUERY_TITLE_CHARS {
            return Err(CoreError::InvalidOptions(format!(
                "items titles must be 1 to {MAX_QUERY_TITLE_CHARS} characters"
            )));
        }
        if item.year.is_some_and(|year| year > 9999) {
            return Err(CoreError::InvalidOptions(
                "items years must be between 0 and 9999".to_owned(),
            ));
        }
        normalized.push(FilmLookupInput {
            key: item.key,
            title: title.to_owned(),
            year: item.year,
        });
    }
    Ok(normalized)
}

fn validate_keys(keys: Vec<String>) -> Result<Vec<String>, CoreError> {
    if keys.is_empty() || keys.len() > MAX_KEYS {
        return Err(CoreError::InvalidOptions(
            "keys must contain between 1 and 10 entries".to_owned(),
        ));
    }
    let mut normalized: Vec<String> = Vec::with_capacity(keys.len());
    for key in keys {
        if key.is_empty() || key.len() > MAX_KEY_CHARS || key.chars().any(char::is_control) {
            return Err(CoreError::InvalidOptions(
                "keys must be non-empty opaque identifiers".to_owned(),
            ));
        }
        if !normalized.iter().any(|existing| existing == &key) {
            normalized.push(key);
        }
    }
    Ok(normalized)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnrichPlan {
    pub total_candidates: usize,
    pub offset: usize,
    pub limit: usize,
    pub next_offset: Option<usize>,
    pub inputs: Vec<FilmLookupInput>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnrichPlanError {
    Options(CoreError),
    LimitExceeded { limit: usize, candidates: usize },
}

impl From<CoreError> for EnrichPlanError {
    fn from(value: CoreError) -> Self {
        Self::Options(value)
    }
}

/// Builds the bounded enrichment plan for keys, filter candidates, or items.
///
/// Filter candidates keep parsed CSV order (deduplicated by dedupe key), are
/// checked against `max_films` before any upstream call, and are paged by
/// `offset`/`limit` where `limit` defaults to and is capped by `batch_size`.
pub fn plan_enrichment(
    parsed: &ParsedWatchlist,
    options: &EnrichOptions,
    max_films: usize,
    batch_size: usize,
) -> Result<EnrichPlan, EnrichPlanError> {
    match &options.mode {
        EnrichMode::Keys(keys) => {
            let by_key: HashMap<&str, &Film> = parsed
                .films
                .iter()
                .map(|film| (film.key.dedupe_key.as_str(), film))
                .collect();
            let mut inputs = Vec::with_capacity(keys.len());
            for key in keys {
                let Some(film) = by_key.get(key.as_str()) else {
                    return Err(EnrichPlanError::Options(CoreError::InvalidOptions(
                        "keys must reference films in the uploaded watchlist".to_owned(),
                    )));
                };
                inputs.push(FilmLookupInput {
                    key: film.key.dedupe_key.clone(),
                    title: film.title.clone(),
                    year: film.year,
                });
            }
            let count = inputs.len();
            Ok(EnrichPlan {
                total_candidates: count,
                offset: 0,
                limit: count,
                next_offset: None,
                inputs,
            })
        }
        EnrichMode::Filters {
            filters,
            offset,
            limit,
        } => {
            let candidates = select_metadata_candidates(parsed, Some(filters), max_films)?;
            let total = candidates.total_candidates;
            if total > max_films {
                return Err(EnrichPlanError::LimitExceeded {
                    limit: max_films,
                    candidates: total,
                });
            }
            let cap = batch_size.max(1);
            let effective_limit = limit.unwrap_or(cap).min(cap).max(1);
            let start = *offset;
            let (page, next_offset) = if start >= total {
                (Vec::new(), None)
            } else {
                let end = start.saturating_add(effective_limit).min(total);
                let page = candidates.films[start..end].to_vec();
                let next = if end < total { Some(end) } else { None };
                (page, next)
            };
            let inputs = page
                .into_iter()
                .map(|candidate| FilmLookupInput {
                    key: candidate.key,
                    title: candidate.title,
                    year: candidate.year,
                })
                .collect();
            Ok(EnrichPlan {
                total_candidates: total,
                offset: start,
                limit: effective_limit,
                next_offset,
                inputs,
            })
        }
        EnrichMode::Items {
            items,
            offset,
            limit,
        } => plan_items_page(items, *offset, *limit, max_films, batch_size),
    }
}

/// Builds an items-mode plan without parsing or reading a watchlist upload.
pub fn plan_items_enrichment(
    options: &EnrichOptions,
    max_films: usize,
    batch_size: usize,
) -> Result<EnrichPlan, EnrichPlanError> {
    match &options.mode {
        EnrichMode::Items {
            items,
            offset,
            limit,
        } => plan_items_page(items, *offset, *limit, max_films, batch_size),
        _ => Err(EnrichPlanError::Options(CoreError::InvalidOptions(
            "items options are required".to_owned(),
        ))),
    }
}

fn plan_items_page(
    items: &[FilmLookupInput],
    offset: usize,
    limit: Option<usize>,
    max_films: usize,
    batch_size: usize,
) -> Result<EnrichPlan, EnrichPlanError> {
    let total = items.len();
    if total > max_films {
        return Err(EnrichPlanError::LimitExceeded {
            limit: max_films,
            candidates: total,
        });
    }
    let cap = batch_size.max(1);
    let effective_limit = limit.unwrap_or(cap).min(cap).max(1);
    let start = offset;
    let (page, next_offset) = if start >= total {
        (Vec::new(), None)
    } else {
        let end = start.saturating_add(effective_limit).min(total);
        let next = if end < total { Some(end) } else { None };
        (items[start..end].to_vec(), next)
    };
    Ok(EnrichPlan {
        total_candidates: total,
        offset: start,
        limit: effective_limit,
        next_offset,
        inputs: page,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use std::time::Duration;

    use super::*;
    use crate::config::SecretString;

    struct ScriptedTransport {
        responses: Mutex<VecDeque<(u16, String)>>,
        urls: Mutex<Vec<String>>,
    }

    impl ScriptedTransport {
        fn new(responses: Vec<(u16, String)>) -> Arc<Self> {
            Arc::new(Self {
                responses: Mutex::new(responses.into()),
                urls: Mutex::new(Vec::new()),
            })
        }

        fn urls(&self) -> Vec<String> {
            self.urls.lock().expect("urls lock").clone()
        }
    }

    impl TmdbTransport for ScriptedTransport {
        fn get<'a>(
            &'a self,
            request: TmdbTransportRequest,
        ) -> BoxFuture<'a, Result<TmdbTransportResponse, TmdbTransportError>> {
            Box::pin(async move {
                self.urls.lock().expect("urls lock").push(request.url);
                let (status, body) = self
                    .responses
                    .lock()
                    .expect("responses lock")
                    .pop_front()
                    .expect("scripted response");
                Ok(TmdbTransportResponse {
                    status,
                    retry_after: None,
                    body: body.into_bytes(),
                })
            })
        }
    }

    fn service_with(transport: Arc<ScriptedTransport>) -> MetadataService {
        MetadataService::new(
            MetadataConfig {
                enabled: true,
                read_access_token: SecretString::from_raw(Some("test-token".to_owned())),
                upstream_timeout: Duration::from_secs(4),
                ..MetadataConfig::default()
            },
            transport,
        )
    }

    #[tokio::test]
    async fn lookup_one_retries_without_year_at_most_once() {
        let transport = ScriptedTransport::new(vec![
            (200, r#"{"results":[],"total_results":0}"#.to_owned()),
            (200, r#"{"results":[],"total_results":0}"#.to_owned()),
        ]);
        let service = service_with(Arc::clone(&transport));

        let outcome = service
            .lookup_one(
                "first light".to_owned(),
                Some(2001),
                Arc::new(AtomicBool::new(false)),
            )
            .await
            .expect("lookup");
        assert_eq!(outcome, LookupOutcome::Unmatched);
        let urls = transport.urls();
        assert_eq!(urls.len(), 2);
        assert!(urls[0].contains("year=2001"));
        assert!(!urls[1].contains("year="));
    }

    #[tokio::test]
    async fn lookup_one_search_parse_failure_is_fatal_unavailable() {
        let transport = ScriptedTransport::new(vec![(200, "{not json".to_owned())]);
        let service = service_with(transport);

        let error = service
            .lookup_one(
                "first light".to_owned(),
                Some(2001),
                Arc::new(AtomicBool::new(false)),
            )
            .await
            .expect_err("search parse failure");
        assert_eq!(error, MetadataServiceError::Unavailable);
    }

    #[tokio::test]
    async fn lookup_one_details_parse_failure_is_per_item_error() {
        let transport = ScriptedTransport::new(vec![
            (
                200,
                r#"{"results":[{"id":101,"title":"First Light","release_date":"2001-01-01"}],"total_results":1}"#
                    .to_owned(),
            ),
            (200, "{not json".to_owned()),
        ]);
        let service = service_with(transport);

        let outcome = service
            .lookup_one(
                "first light".to_owned(),
                Some(2001),
                Arc::new(AtomicBool::new(false)),
            )
            .await
            .expect("lookup");
        assert_eq!(outcome, LookupOutcome::Error);
    }

    #[test]
    fn parse_enrich_options_enforces_exclusive_modes() {
        assert_eq!(
            parse_enrich_options("{}").unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            parse_enrich_options(r#"{"keys":["boxd:aa01"],"filters":{}}"#)
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            parse_enrich_options(r#"{"keys":[]}"#).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        let too_many = format!(
            r#"{{"keys":[{}]}}"#,
            (0..11)
                .map(|index| format!("\"k{index}\""))
                .collect::<Vec<_>>()
                .join(",")
        );
        assert_eq!(
            parse_enrich_options(&too_many).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        assert!(parse_enrich_options(r#"{"keys":["boxd:aa01","boxd:aa01"]}"#).is_ok());

        let filters = parse_enrich_options(
            r#"{"filters":{"year_from":1990,"year_to":1999,"decades":[1990]},"offset":25,"limit":10}"#,
        )
        .expect("filters mode");
        assert_eq!(
            filters.mode,
            EnrichMode::Filters {
                filters: Filters {
                    year_from: Some(1990),
                    year_to: Some(1999),
                    decades: Some(vec![1990]),
                    ..Filters::default()
                },
                offset: 25,
                limit: Some(10),
            }
        );
        let removed = parse_enrich_options(
            r#"{"filters":{"title_contains":"matrix"}}"#,
        )
        .unwrap_err();
        assert_eq!(removed.code(), "INVALID_OPTIONS");
        assert_eq!(
            removed.message(),
            "Invalid options: title_contains is no longer supported; remove the filter"
        );
    }

    #[test]
    fn parse_enrich_options_rejects_metadata_filters() {
        for raw in [
            r#"{"filters":{"runtime_from":90}}"#,
            r#"{"filters":{"runtime_to":90}}"#,
            r#"{"filters":{"genres":[28]}}"#,
        ] {
            let error = parse_enrich_options(raw).unwrap_err();
            assert_eq!(error.code(), "INVALID_OPTIONS");
            assert!(!error.message().contains("90"));
        }
        assert_eq!(
            parse_enrich_options(r#"{"filters":{},"limit":0}"#)
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            parse_enrich_options(r#"{"filters":{"year_from":2004,"year_to":2000}}"#)
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn default_metadata_max_films_matches_core_candidate_cap() {
        assert_eq!(
            crate::config::DEFAULT_METADATA_MAX_FILMS,
            toolboxd_core::METADATA_MAX_CANDIDATES
        );
    }

    #[test]
    fn plan_enrichment_paginates_candidates_and_caps_limit() {
        let parsed = toolboxd_core::parse_watchlist(
            include_bytes!("../../../fixtures/csv/valid_small.csv"),
            "watchlist.csv",
        )
        .expect("parse fixture");
        let options = parse_enrich_options(r#"{"filters":{},"offset":2,"limit":99}"#).unwrap();
        let plan = plan_enrichment(&parsed, &options, 250, 2).expect("plan");
        assert_eq!(plan.total_candidates, 5);
        assert_eq!(plan.offset, 2);
        assert_eq!(plan.limit, 2);
        assert_eq!(plan.next_offset, Some(4));
        let keys: Vec<&str> = plan.inputs.iter().map(|input| input.key.as_str()).collect();
        assert_eq!(keys, vec!["boxd:cc03", "boxd:dd04"]);

        let last = parse_enrich_options(r#"{"filters":{},"offset":4,"limit":2}"#).unwrap();
        let plan = plan_enrichment(&parsed, &last, 250, 2).expect("plan");
        assert_eq!(plan.inputs.len(), 1);
        assert_eq!(plan.next_offset, None);

        let past_end = parse_enrich_options(r#"{"filters":{},"offset":9}"#).unwrap();
        let plan = plan_enrichment(&parsed, &past_end, 250, 2).expect("plan");
        assert!(plan.inputs.is_empty());
        assert_eq!(plan.next_offset, None);

        let too_many = parse_enrich_options(r#"{"filters":{}}"#).unwrap();
        assert_eq!(
            plan_enrichment(&parsed, &too_many, 4, 25).unwrap_err(),
            EnrichPlanError::LimitExceeded {
                limit: 4,
                candidates: 5
            }
        );
    }

    #[test]
    fn plan_enrichment_keys_mode_preserves_requested_order() {
        let parsed = toolboxd_core::parse_watchlist(
            include_bytes!("../../../fixtures/csv/valid_small.csv"),
            "watchlist.csv",
        )
        .expect("parse fixture");
        let options =
            parse_enrich_options(r#"{"keys":["boxd:dd04","boxd:aa01","boxd:dd04"]}"#).unwrap();
        let plan = plan_enrichment(&parsed, &options, 250, 25).expect("plan");
        assert_eq!(plan.total_candidates, 2);
        assert_eq!(plan.limit, 2);
        assert_eq!(plan.offset, 0);
        assert_eq!(plan.next_offset, None);
        let keys: Vec<&str> = plan.inputs.iter().map(|input| input.key.as_str()).collect();
        assert_eq!(keys, vec!["boxd:dd04", "boxd:aa01"]);

        let unknown = parse_enrich_options(r#"{"keys":["boxd:zz99"]}"#).unwrap();
        let error = plan_enrichment(&parsed, &unknown, 250, 25).unwrap_err();
        let EnrichPlanError::Options(error) = error else {
            panic!("expected options error");
        };
        assert_eq!(error.code(), "INVALID_OPTIONS");
        assert!(!error.message().contains("boxd:zz99"));
    }

    #[test]
    fn summary_counts_statuses() {
        let films = vec![
            EnrichedFilm {
                key: "k1".to_owned(),
                title: "A".to_owned(),
                year: Some(2000),
                status: MetadataMatchStatus::Matched,
                metadata: Some(FilmMetadata::default()),
            },
            EnrichedFilm {
                key: "k2".to_owned(),
                title: "B".to_owned(),
                year: None,
                status: MetadataMatchStatus::Ambiguous,
                metadata: None,
            },
            EnrichedFilm {
                key: "k3".to_owned(),
                title: "C".to_owned(),
                year: None,
                status: MetadataMatchStatus::YearMismatch,
                metadata: None,
            },
            EnrichedFilm {
                key: "k4".to_owned(),
                title: "D".to_owned(),
                year: None,
                status: MetadataMatchStatus::Unmatched,
                metadata: None,
            },
            EnrichedFilm {
                key: "k5".to_owned(),
                title: "E".to_owned(),
                year: None,
                status: MetadataMatchStatus::Error,
                metadata: None,
            },
        ];
        assert_eq!(
            EnrichSummary::from_films(&films),
            EnrichSummary {
                matched: 1,
                ambiguous: 1,
                year_mismatch: 1,
                unmatched: 1,
                error: 1,
            }
        );
    }
}
