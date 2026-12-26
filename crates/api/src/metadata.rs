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
use toolboxd_core::film_key::normalize_title;
use toolboxd_core::filters::FilterSpec;
use toolboxd_core::limits::{MAX_METADATA_TEXT_CHARS, MAX_OPTIONS_BYTES};
use toolboxd_core::metadata::{
    FilmMetadata, GenreRef, MetadataMatchStatus, POSTER_SIZE_CARD, POSTER_SIZE_THUMB,
    build_poster_url, canonical_genre_name, is_safe_poster_path, normalize_film_metadata,
    normalize_genres,
};
use toolboxd_core::model::Filters;
use toolboxd_core::{CoreError, Film, MetadataCapabilities, ParsedWatchlist};
use url::Url;

use crate::config::MetadataConfig;

const TMDB_API_BASE: &str = "https://api.themoviedb.org/3";
const TMDB_LANGUAGE: &str = "en-US";
const MAX_QUERY_TITLE_CHARS: usize = 200;
const MAX_KEYS: usize = 10;
const MAX_KEY_CHARS: usize = 256;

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
            let response = builder.send().await.map_err(map_reqwest_error)?;
            let status = response.status().as_u16();
            let retry_after = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse::<u64>().ok());
            let body = response.bytes().await.map_err(map_reqwest_error)?.to_vec();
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
        if norm.is_empty() || norm.chars().count() > MAX_QUERY_TITLE_CHARS {
            return Ok(LookupOutcome::Unmatched);
        }

        let mut search = self.search(&norm, year).await?;
        if let Some(year_value) = year {
            if search.results.is_empty() {
                if cancel.load(Ordering::SeqCst) {
                    return Ok(LookupOutcome::Error);
                }
                search = self.search(&norm, None).await?;
            }
            let exact: Vec<&SearchResult> = search
                .results
                .iter()
                .filter(|result| exact_title(result, &norm))
                .collect();
            let exact_year: Vec<&SearchResult> = exact
                .iter()
                .copied()
                .filter(|result| release_year(result.release_date.as_deref()) == Some(year_value))
                .collect();
            return match exact_year.len() {
                1 => {
                    if cancel.load(Ordering::SeqCst) {
                        return Ok(LookupOutcome::Error);
                    }
                    self.fetch_details(exact_year[0].id, &norm, Some(year_value))
                        .await
                }
                0 if !exact.is_empty() => Ok(LookupOutcome::YearMismatch),
                0 => Ok(LookupOutcome::Unmatched),
                _ => Ok(LookupOutcome::Ambiguous),
            };
        }

        let exact: Vec<&SearchResult> = search
            .results
            .iter()
            .filter(|result| exact_title(result, &norm))
            .collect();
        let no_hidden_pages = search.total_results <= search.results.len() as u64;
        match exact.len() {
            1 if no_hidden_pages => {
                if cancel.load(Ordering::SeqCst) {
                    return Ok(LookupOutcome::Error);
                }
                self.fetch_details(exact[0].id, &norm, None).await
            }
            0 => Ok(LookupOutcome::Unmatched),
            _ => Ok(LookupOutcome::Ambiguous),
        }
    }

    async fn search(
        &self,
        title: &str,
        year: Option<u16>,
    ) -> Result<SearchResponse, MetadataServiceError> {
        let request = TmdbTransportRequest {
            endpoint: TmdbEndpoint::Search,
            url: search_url(title, year),
        };
        let response = self.call_transport(request).await.map_err(fatal_error)?;
        serde_json::from_str(&response.body).map_err(|_| MetadataServiceError::Unavailable)
    }

    async fn fetch_details(
        &self,
        tmdb_id: u64,
        norm: &str,
        expected_year: Option<u16>,
    ) -> Result<LookupOutcome, MetadataServiceError> {
        let request = TmdbTransportRequest {
            endpoint: TmdbEndpoint::Details,
            url: details_url(tmdb_id),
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
        let Ok(details) = serde_json::from_str::<MovieDetails>(&response.body) else {
            return Ok(LookupOutcome::Error);
        };
        let title_matches = details
            .title
            .as_deref()
            .is_some_and(|title| normalize_title(title) == norm)
            || details
                .original_title
                .as_deref()
                .is_some_and(|title| normalize_title(title) == norm);
        if !title_matches {
            return Ok(LookupOutcome::Unmatched);
        }
        if let Some(year_value) = expected_year
            && release_year(details.release_date.as_deref()) != Some(year_value)
        {
            return Ok(LookupOutcome::YearMismatch);
        }
        match build_metadata(tmdb_id, details) {
            Ok(metadata) => Ok(LookupOutcome::Matched(metadata)),
            Err(()) => Ok(LookupOutcome::Error),
        }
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
            Err(_) => return Err(CallError::Timeout),
        };
        if (200..300).contains(&response.status) {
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

#[derive(Debug, Deserialize)]
struct SearchResponse {
    #[serde(default)]
    results: Vec<SearchResult>,
    #[serde(default)]
    total_results: u64,
}

#[derive(Debug, Deserialize)]
struct SearchResult {
    id: u64,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    original_title: Option<String>,
    #[serde(default)]
    release_date: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MovieDetails {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    original_title: Option<String>,
    #[serde(default)]
    release_date: Option<String>,
    #[serde(default)]
    runtime: Option<u32>,
    #[serde(default)]
    genres: Option<Vec<GenreWire>>,
    #[serde(default)]
    tagline: Option<String>,
    #[serde(default)]
    poster_path: Option<String>,
    #[serde(default)]
    credits: Option<CreditsWire>,
}

#[derive(Debug, Deserialize)]
struct GenreWire {
    #[serde(default)]
    id: u16,
}

#[derive(Debug, Deserialize)]
struct CreditsWire {
    #[serde(default)]
    crew: Vec<CrewWire>,
}

#[derive(Debug, Deserialize)]
struct CrewWire {
    #[serde(default)]
    job: Option<String>,
    #[serde(default)]
    department: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

fn search_url(title: &str, year: Option<u16>) -> String {
    let Ok(mut url) = Url::parse(&format!("{TMDB_API_BASE}/search/movie")) else {
        return String::new();
    };
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("query", title);
        pairs.append_pair("include_adult", "false");
        pairs.append_pair("language", TMDB_LANGUAGE);
        pairs.append_pair("page", "1");
        if let Some(year) = year {
            pairs.append_pair("year", &year.to_string());
        }
    }
    url.into()
}

fn details_url(tmdb_id: u64) -> String {
    format!("{TMDB_API_BASE}/movie/{tmdb_id}?language={TMDB_LANGUAGE}&append_to_response=credits")
}

fn exact_title(result: &SearchResult, norm: &str) -> bool {
    result
        .title
        .as_deref()
        .is_some_and(|title| normalize_title(title) == norm)
        || result
            .original_title
            .as_deref()
            .is_some_and(|title| normalize_title(title) == norm)
}

fn release_year(date: Option<&str>) -> Option<u16> {
    let year = date?.trim().split('-').next()?;
    if year.len() == 4 && year.bytes().all(|byte| byte.is_ascii_digit()) {
        year.parse::<u16>().ok()
    } else {
        None
    }
}

fn build_metadata(requested_id: u64, details: MovieDetails) -> Result<FilmMetadata, ()> {
    let tmdb_id = if details.id > 0 {
        details.id
    } else {
        requested_id
    };
    let runtime_minutes = details
        .runtime
        .and_then(|runtime| u16::try_from(runtime).ok())
        .filter(|runtime| *runtime > 0);
    let raw_genres: Vec<GenreRef> = details
        .genres
        .unwrap_or_default()
        .into_iter()
        .filter_map(|genre| {
            canonical_genre_name(genre.id).map(|name| GenreRef {
                id: genre.id,
                name: name.to_owned(),
            })
        })
        .collect();
    let genres = normalize_genres(&raw_genres).map_err(|_| ())?;
    let director = pick_director(
        details
            .credits
            .as_ref()
            .map(|credits| credits.crew.as_slice())
            .unwrap_or(&[]),
    );
    let tagline = normalize_optional_text(details.tagline.as_deref());
    let (poster_url, poster_thumb_url) = match details.poster_path.as_deref() {
        Some(path) if is_safe_poster_path(path) => (
            build_poster_url(path, POSTER_SIZE_CARD),
            build_poster_url(path, POSTER_SIZE_THUMB),
        ),
        _ => (None, None),
    };
    let metadata = FilmMetadata {
        tmdb_id,
        runtime_minutes,
        genres,
        director,
        tagline,
        poster_url,
        poster_thumb_url,
    };
    normalize_film_metadata(metadata).map_err(|_| ())
}

fn pick_director(crew: &[CrewWire]) -> Option<String> {
    let mut fallback: Option<String> = None;
    for member in crew {
        let is_director = member.job.as_deref().map(str::trim) == Some("Director");
        if !is_director {
            continue;
        }
        let Some(name) = member
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
        else {
            continue;
        };
        let capped: String = name.chars().take(MAX_METADATA_TEXT_CHARS).collect();
        if member.department.as_deref().map(str::trim) == Some("Directing") {
            return Some(capped);
        }
        if fallback.is_none() {
            fallback = Some(capped);
        }
    }
    fallback
}

fn normalize_optional_text(value: Option<&str>) -> Option<String> {
    let trimmed = value?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(MAX_METADATA_TEXT_CHARS).collect())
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
    offset: Option<usize>,
    #[serde(default)]
    limit: Option<usize>,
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
        spec: FilterSpec,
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
    if options_json.len() > MAX_OPTIONS_BYTES {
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
        offset,
        limit,
    } = wire;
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
            let spec = FilterSpec::from_filters(Some(&Filters {
                year_from: filters.year_from,
                year_to: filters.year_to,
                decades: filters.decades,
                title_contains: filters.title_contains,
                runtime_from: None,
                runtime_to: None,
                genres: None,
            }))?;
            if limit == Some(0) {
                return Err(CoreError::InvalidOptions(
                    "limit must be greater than zero".to_owned(),
                ));
            }
            Ok(EnrichOptions {
                mode: EnrichMode::Filters {
                    spec,
                    offset: offset.unwrap_or(0),
                    limit,
                },
            })
        }
        (Some(_), Some(_)) => Err(CoreError::InvalidOptions(
            "provide either keys or filters, not both".to_owned(),
        )),
        (None, None) => Err(CoreError::InvalidOptions(
            "provide either keys or filters".to_owned(),
        )),
    }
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

/// Builds the bounded enrichment plan for either keys or filter candidates.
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
            spec,
            offset,
            limit,
        } => {
            let mut seen: HashSet<&str> = HashSet::new();
            let candidates: Vec<&Film> = parsed
                .films
                .iter()
                .filter(|film| seen.insert(film.key.dedupe_key.as_str()) && spec.matches(film))
                .collect();
            let total = candidates.len();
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
                let page: Vec<&Film> = candidates[start..end].to_vec();
                let next = if end < total { Some(end) } else { None };
                (page, next)
            };
            let inputs = page
                .into_iter()
                .map(|film| FilmLookupInput {
                    key: film.key.dedupe_key.clone(),
                    title: film.title.clone(),
                    year: film.year,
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
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn crew(job: &str, department: &str, name: &str) -> CrewWire {
        CrewWire {
            job: Some(job.to_owned()),
            department: Some(department.to_owned()),
            name: Some(name.to_owned()),
        }
    }

    #[test]
    fn search_url_encodes_title_and_year() {
        let normalized = normalize_title("  Spider-Man:  No Way Home ");
        assert_eq!(normalized, "spider-man: no way home");
        let url = search_url(&normalized, Some(2021));
        let parsed = Url::parse(&url).expect("valid url");
        assert_eq!(parsed.path(), "/3/search/movie");
        let query: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(
            query.get("query").map(String::as_str),
            Some("spider-man: no way home")
        );
        assert_eq!(query.get("year").map(String::as_str), Some("2021"));
        assert_eq!(
            query.get("include_adult").map(String::as_str),
            Some("false")
        );
        assert_eq!(query.get("language").map(String::as_str), Some("en-US"));
        assert_eq!(query.get("page").map(String::as_str), Some("1"));
        assert!(!query.contains_key("api_key"));

        let without_year = search_url("Parasite", None);
        let parsed = Url::parse(&without_year).expect("valid url");
        let query: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert!(!query.contains_key("year"));
    }

    #[test]
    fn details_url_requests_credits_with_language() {
        assert_eq!(
            details_url(550),
            "https://api.themoviedb.org/3/movie/550?language=en-US&append_to_response=credits"
        );
    }

    #[test]
    fn release_year_requires_four_digit_prefix() {
        assert_eq!(release_year(Some("2021-12-17")), Some(2021));
        assert_eq!(release_year(Some(" 1999 ")), Some(1999));
        assert_eq!(release_year(Some("99-01-01")), None);
        assert_eq!(release_year(Some("")), None);
        assert_eq!(release_year(None), None);
    }

    #[test]
    fn exact_title_matches_title_or_original_title_without_punctuation_stripping() {
        let result = SearchResult {
            id: 1,
            title: Some("Gisaengchung".to_owned()),
            original_title: Some("Parasite".to_owned()),
            release_date: Some("2019-05-30".to_owned()),
        };
        assert!(exact_title(&result, &normalize_title("Parasite")));
        assert!(!exact_title(&result, &normalize_title("Parasites")));

        let punctuated = SearchResult {
            id: 2,
            title: Some("Spider-Man".to_owned()),
            original_title: None,
            release_date: None,
        };
        assert!(exact_title(&punctuated, &normalize_title("Spider-Man")));
        assert!(!exact_title(&punctuated, &normalize_title("Spider Man")));
    }

    #[test]
    fn director_prefers_directing_department_and_takes_first() {
        let crew_members = vec![
            crew("Director", "Production", "Fallback Director"),
            crew("Writer", "Writing", "Not A Director"),
            crew("Director", "Directing", "First Director"),
            crew("Director", "Directing", "Second Director"),
        ];
        assert_eq!(
            pick_director(&crew_members).as_deref(),
            Some("First Director")
        );

        let only_fallback = vec![crew("Director", "Production", "  Fallback Director  ")];
        assert_eq!(
            pick_director(&only_fallback).as_deref(),
            Some("Fallback Director")
        );
        assert_eq!(pick_director(&[]), None);
    }

    #[test]
    fn build_metadata_extracts_nullable_fields_and_ignores_invalid_posters() {
        let details: MovieDetails = serde_json::from_value(serde_json::json!({
            "id": 42,
            "title": "First Light",
            "original_title": "First Light",
            "release_date": "2001-01-02",
            "runtime": 0,
            "genres": [{"id": 878, "name": "Science Fiction"}, {"id": 28, "name": "Action"}, {"id": 9999, "name": "Unknown"}],
            "tagline": "   ",
            "poster_path": "/abc.jpg",
            "credits": {"crew": [{"job": "Director", "department": "Directing", "name": " Jane Director "}]}
        }))
        .expect("details parse");
        let metadata = build_metadata(42, details).expect("metadata");
        assert_eq!(metadata.tmdb_id, 42);
        assert_eq!(metadata.runtime_minutes, None);
        assert_eq!(
            metadata.genres,
            vec![
                GenreRef {
                    id: 28,
                    name: "Action".to_owned()
                },
                GenreRef {
                    id: 878,
                    name: "Science Fiction".to_owned()
                }
            ]
        );
        assert_eq!(metadata.director.as_deref(), Some("Jane Director"));
        assert_eq!(metadata.tagline, None);
        assert_eq!(
            metadata.poster_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w500/abc.jpg")
        );
        assert_eq!(
            metadata.poster_thumb_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w342/abc.jpg")
        );

        let invalid_poster: MovieDetails = serde_json::from_value(serde_json::json!({
            "id": 7,
            "title": "No Poster",
            "runtime": 95,
            "poster_path": "/../evil.jpg",
            "tagline": "Optional tagline",
            "genres": []
        }))
        .expect("details parse");
        let metadata = build_metadata(7, invalid_poster).expect("metadata");
        assert_eq!(metadata.runtime_minutes, Some(95));
        assert_eq!(metadata.poster_url, None);
        assert_eq!(metadata.poster_thumb_url, None);
        assert_eq!(metadata.tagline.as_deref(), Some("Optional tagline"));
        assert!(metadata.genres.is_empty());
        assert_eq!(metadata.director, None);
    }

    #[test]
    fn tagline_is_trimmed_and_capped() {
        let long = "x".repeat(MAX_METADATA_TEXT_CHARS + 25);
        let capped = normalize_optional_text(Some(&format!("  {long}  "))).expect("tagline");
        assert_eq!(capped.chars().count(), MAX_METADATA_TEXT_CHARS);
        assert_eq!(normalize_optional_text(Some("  \n ")), None);
        assert_eq!(normalize_optional_text(None), None);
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
            r#"{"filters":{"year_from":1990,"year_to":1999,"title_contains":"matrix"},"offset":25,"limit":10}"#,
        )
        .expect("filters mode");
        assert_eq!(
            filters.mode,
            EnrichMode::Filters {
                spec: FilterSpec::from_filters(Some(&Filters {
                    year_from: Some(1990),
                    year_to: Some(1999),
                    title_contains: Some("matrix".to_owned()),
                    ..Filters::default()
                }))
                .expect("spec"),
                offset: 25,
                limit: Some(10),
            }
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
