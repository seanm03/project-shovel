//! Transport-free TMDb v3 wire types, URL builders, and strict title/year
//! matching shared by the HTTP API and the browser WASM boundary.
//!
//! Titles, years, and upstream payloads are untrusted: this module performs no
//! network or file I/O, never echoes title values in errors, and enforces
//! bounded response parsing with permissive serde defaults.

use serde::{Deserialize, Serialize};
use url::Url;

use crate::error::CoreError;
use crate::film_key::normalize_title;
use crate::limits::{MAX_METADATA_OVERVIEW_CHARS, MAX_METADATA_TEXT_CHARS};
use crate::metadata::{
    FilmMetadata, GenreRef, MetadataMatchStatus, POSTER_SIZE_CARD, POSTER_SIZE_THUMB,
    build_poster_url, canonical_genre_name, is_safe_poster_path, normalize_film_metadata,
    normalize_genres,
};

/// Base URL for the TMDb v3 API.
pub const TMDB_API_BASE: &str = "https://api.themoviedb.org/3";
/// Language query parameter sent with every TMDb request.
pub const TMDB_LANGUAGE: &str = "en-US";
/// Maximum normalized title length, in characters, sent to TMDb search.
pub const MAX_QUERY_TITLE_CHARS: usize = 200;
/// Maximum accepted UTF-8 byte size of a TMDb search or details response.
pub const MAX_TMDB_RESPONSE_BYTES: usize = 512 * 1024;

/// TMDb `/search/movie` response. Unknown fields are ignored and every field
/// defaults so partial payloads remain parseable.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct TmdbSearchResponse {
    #[serde(default)]
    pub results: Vec<TmdbSearchResult>,
    #[serde(default)]
    pub total_results: u64,
}

/// Single entry in a TMDb movie search response.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct TmdbSearchResult {
    #[serde(default)]
    pub id: u64,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub release_date: Option<String>,
}

/// TMDb `/movie/{id}` details response with appended credits.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct TmdbMovieDetails {
    #[serde(default)]
    pub id: u64,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub release_date: Option<String>,
    #[serde(default)]
    pub runtime: Option<u32>,
    #[serde(default)]
    pub genres: Option<Vec<TmdbGenreWire>>,
    #[serde(default)]
    pub tagline: Option<String>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub poster_path: Option<String>,
    #[serde(default)]
    pub credits: Option<TmdbCreditsWire>,
}

/// TMDb genre reference within a movie details response.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct TmdbGenreWire {
    #[serde(default)]
    pub id: u16,
}

/// TMDb appended credits block.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct TmdbCreditsWire {
    #[serde(default)]
    pub crew: Vec<TmdbCrewWire>,
}

/// TMDb crew member entry.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct TmdbCrewWire {
    #[serde(default)]
    pub job: Option<String>,
    #[serde(default)]
    pub department: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

/// First step of a TMDb lookup: either fetch a search URL or finish with a
/// status when the normalized title is empty or over the query length cap.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TmdbLookupPrep {
    /// Search request URL to fetch.
    Search { url: String },
    /// No request is needed; the lookup finished with `status`.
    Done { status: MetadataMatchStatus },
}

/// Next step after resolving one TMDb search response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TmdbSearchDecision {
    /// Fetch details for the unique exact title/year match.
    Details {
        tmdb_id: u64,
        details_url: String,
        expected_year: Option<u16>,
    },
    /// Retry the same search once without a `year` parameter.
    RetryWithoutYear { url: String },
    /// Search finished with a non-matched status.
    Done { status: MetadataMatchStatus },
}

/// Final status and optional metadata for one TMDb details response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TmdbItemResolution {
    pub status: MetadataMatchStatus,
    pub metadata: Option<FilmMetadata>,
}

/// Builds the TMDb search URL for a normalized title and optional year.
///
/// Query parameters are emitted in the order `query`, `include_adult`,
/// `language`, `page`, and optional `year`; no credential parameter is added.
pub fn build_search_url(normalized_title: &str, year: Option<u16>) -> String {
    let Ok(mut url) = Url::parse(&format!("{TMDB_API_BASE}/search/movie")) else {
        return String::new();
    };
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("query", normalized_title);
        pairs.append_pair("include_adult", "false");
        pairs.append_pair("language", TMDB_LANGUAGE);
        pairs.append_pair("page", "1");
        if let Some(year) = year {
            pairs.append_pair("year", &year.to_string());
        }
    }
    url.into()
}

/// Builds the TMDb details URL with English language and appended credits.
pub fn build_details_url(tmdb_id: u64) -> String {
    format!("{TMDB_API_BASE}/movie/{tmdb_id}?language={TMDB_LANGUAGE}&append_to_response=credits")
}

/// Normalizes `raw_title` and prepares the initial TMDb lookup step.
///
/// Titles that normalize to empty or exceed [`MAX_QUERY_TITLE_CHARS`] yield
/// `Done` with `MetadataMatchStatus::Unmatched` and no request URL.
pub fn prepare_tmdb_lookup(raw_title: &str, year: Option<u16>) -> TmdbLookupPrep {
    let normalized = normalize_title(raw_title);
    if normalized.is_empty() || normalized.chars().count() > MAX_QUERY_TITLE_CHARS {
        return TmdbLookupPrep::Done {
            status: MetadataMatchStatus::Unmatched,
        };
    }
    TmdbLookupPrep::Search {
        url: build_search_url(&normalized, year),
    }
}

/// Resolves one TMDb search response into the next lookup step.
///
/// The decision tree mirrors the HTTP metadata client: with a CSV year, an
/// empty result set requests one retry without the `year` filter; exact title
/// matches are compared on `title` or `original_title` after
/// [`normalize_title`]; a single exact-year match fetches details, exact
/// titles with no matching year report `YearMismatch`, no exact titles report
/// `Unmatched`, and multiple exact-year matches report `Ambiguous`. Without a
/// CSV year, a unique exact title is accepted only when
/// `total_results <= results.len()` (no hidden pages).
///
/// Callers issue at most one retry: a `RetryWithoutYear` decision returned for
/// an already-retried response is equivalent to `Done` with `Unmatched`.
///
/// A title that normalizes to empty or exceeds [`MAX_QUERY_TITLE_CHARS`]
/// yields `Done` with `MetadataMatchStatus::Unmatched` and never requests a
/// retry URL, matching the baseline API guard.
///
/// # Errors
///
/// Returns `CoreError::InvalidOptions` when `search_json` exceeds
/// [`MAX_TMDB_RESPONSE_BYTES`] or cannot be parsed as a search response.
pub fn resolve_tmdb_search(
    search_json: &str,
    raw_title: &str,
    year: Option<u16>,
) -> Result<TmdbSearchDecision, CoreError> {
    if search_json.len() > MAX_TMDB_RESPONSE_BYTES {
        return Err(CoreError::InvalidOptions(
            "search response is too large".to_owned(),
        ));
    }
    let response: TmdbSearchResponse = serde_json::from_str(search_json)
        .map_err(|_| CoreError::InvalidOptions("search response could not be parsed".to_owned()))?;
    let normalized = normalize_title(raw_title);
    if normalized.is_empty() || normalized.chars().count() > MAX_QUERY_TITLE_CHARS {
        return Ok(TmdbSearchDecision::Done {
            status: MetadataMatchStatus::Unmatched,
        });
    }

    if let Some(year_value) = year {
        if response.results.is_empty() {
            return Ok(TmdbSearchDecision::RetryWithoutYear {
                url: build_search_url(&normalized, None),
            });
        }
        let exact = exact_matches(&response.results, &normalized);
        let exact_year: Vec<&TmdbSearchResult> = exact
            .iter()
            .copied()
            .filter(|result| release_year(result.release_date.as_deref()) == Some(year_value))
            .collect();
        return Ok(match exact_year.len() {
            1 => TmdbSearchDecision::Details {
                tmdb_id: exact_year[0].id,
                details_url: build_details_url(exact_year[0].id),
                expected_year: Some(year_value),
            },
            0 if !exact.is_empty() => TmdbSearchDecision::Done {
                status: MetadataMatchStatus::YearMismatch,
            },
            0 => TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Unmatched,
            },
            _ => TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Ambiguous,
            },
        });
    }

    let exact = exact_matches(&response.results, &normalized);
    let no_hidden_pages = response.total_results <= response.results.len() as u64;
    Ok(match exact.len() {
        1 if no_hidden_pages => TmdbSearchDecision::Details {
            tmdb_id: exact[0].id,
            details_url: build_details_url(exact[0].id),
            expected_year: None,
        },
        0 => TmdbSearchDecision::Done {
            status: MetadataMatchStatus::Unmatched,
        },
        _ => TmdbSearchDecision::Done {
            status: MetadataMatchStatus::Ambiguous,
        },
    })
}

/// Resolves a TMDb details response into a final match status and metadata.
///
/// This mirrors the HTTP metadata client and never fails: an oversized or
/// malformed body, or metadata that fails normalization, yields
/// `MetadataMatchStatus::Error` with no metadata. Titles must match `title` or
/// `original_title` after [`normalize_title`], and `expected_year` must match
/// the first four-digit segment of `release_date` when present.
pub fn resolve_tmdb_details(
    details_json: &str,
    requested_id: u64,
    raw_title: &str,
    expected_year: Option<u16>,
) -> TmdbItemResolution {
    if details_json.len() > MAX_TMDB_RESPONSE_BYTES {
        return item_error();
    }
    let Ok(details) = serde_json::from_str::<TmdbMovieDetails>(details_json) else {
        return item_error();
    };
    let normalized = normalize_title(raw_title);
    let title_matches = details
        .title
        .as_deref()
        .is_some_and(|title| normalize_title(title) == normalized)
        || details
            .original_title
            .as_deref()
            .is_some_and(|title| normalize_title(title) == normalized);
    if !title_matches {
        return TmdbItemResolution {
            status: MetadataMatchStatus::Unmatched,
            metadata: None,
        };
    }
    if let Some(year_value) = expected_year
        && release_year(details.release_date.as_deref()) != Some(year_value)
    {
        return TmdbItemResolution {
            status: MetadataMatchStatus::YearMismatch,
            metadata: None,
        };
    }
    match build_metadata(requested_id, details) {
        Ok(metadata) => TmdbItemResolution {
            status: MetadataMatchStatus::Matched,
            metadata: Some(metadata),
        },
        Err(()) => item_error(),
    }
}

fn item_error() -> TmdbItemResolution {
    TmdbItemResolution {
        status: MetadataMatchStatus::Error,
        metadata: None,
    }
}

fn exact_matches<'a>(
    results: &'a [TmdbSearchResult],
    normalized: &str,
) -> Vec<&'a TmdbSearchResult> {
    results
        .iter()
        .filter(|result| result.id > 0 && exact_title(result, normalized))
        .collect()
}

fn exact_title(result: &TmdbSearchResult, normalized: &str) -> bool {
    result
        .title
        .as_deref()
        .is_some_and(|title| normalize_title(title) == normalized)
        || result
            .original_title
            .as_deref()
            .is_some_and(|title| normalize_title(title) == normalized)
}

fn release_year(date: Option<&str>) -> Option<u16> {
    let year = date?.trim().split('-').next()?;
    if year.len() == 4 && year.bytes().all(|byte| byte.is_ascii_digit()) {
        year.parse::<u16>().ok()
    } else {
        None
    }
}

fn build_metadata(requested_id: u64, details: TmdbMovieDetails) -> Result<FilmMetadata, ()> {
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
    let overview =
        normalize_optional_text_capped(details.overview.as_deref(), MAX_METADATA_OVERVIEW_CHARS);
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
        overview,
        poster_url,
        poster_thumb_url,
    };
    normalize_film_metadata(metadata).map_err(|_| ())
}

fn pick_director(crew: &[TmdbCrewWire]) -> Option<String> {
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

fn normalize_optional_text_capped(value: Option<&str>, cap: usize) -> Option<String> {
    let trimmed = value?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(cap).collect())
}

fn normalize_optional_text(value: Option<&str>) -> Option<String> {
    normalize_optional_text_capped(value, MAX_METADATA_TEXT_CHARS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    const DETAILS_DUNE_URL: &str =
        "https://api.themoviedb.org/3/movie/438631?language=en-US&append_to_response=credits";

    fn crew(job: &str, department: &str, name: &str) -> TmdbCrewWire {
        TmdbCrewWire {
            job: Some(job.to_owned()),
            department: Some(department.to_owned()),
            name: Some(name.to_owned()),
        }
    }

    fn details_json(
        title: &str,
        original_title: Option<&str>,
        release_date: Option<&str>,
    ) -> String {
        let mut value = serde_json::json!({
            "id": 101,
            "title": title,
            "runtime": 90,
            "genres": []
        });
        if let Some(original_title) = original_title {
            value["original_title"] = serde_json::json!(original_title);
        }
        if let Some(release_date) = release_date {
            value["release_date"] = serde_json::json!(release_date);
        }
        value.to_string()
    }

    #[test]
    fn search_url_encodes_title_and_year() {
        let normalized = normalize_title("  Spider-Man:  No Way Home ");
        assert_eq!(normalized, "spider-man: no way home");
        let url = build_search_url(&normalized, Some(2021));
        let parsed = Url::parse(&url).expect("valid url");
        assert_eq!(parsed.path(), "/3/search/movie");
        let pairs: Vec<(String, String)> = parsed.query_pairs().into_owned().collect();
        let keys: Vec<&str> = pairs.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(
            keys,
            vec!["query", "include_adult", "language", "page", "year"]
        );
        let query: HashMap<String, String> = pairs.into_iter().collect();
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

        let without_year = build_search_url("Parasite", None);
        let parsed = Url::parse(&without_year).expect("valid url");
        let query: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert!(!query.contains_key("year"));
    }

    #[test]
    fn details_url_requests_credits_with_language() {
        assert_eq!(
            build_details_url(550),
            "https://api.themoviedb.org/3/movie/550?language=en-US&append_to_response=credits"
        );
    }

    #[test]
    fn prepare_tmdb_lookup_normalizes_and_skips_unusable_titles() {
        let TmdbLookupPrep::Search { url } = prepare_tmdb_lookup("  First Light ", Some(2001))
        else {
            panic!("expected search preparation");
        };
        let parsed = Url::parse(&url).expect("valid url");
        let query: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(query.get("query").map(String::as_str), Some("first light"));
        assert_eq!(query.get("year").map(String::as_str), Some("2001"));

        assert_eq!(
            prepare_tmdb_lookup("   \u{feff} ", Some(2001)),
            TmdbLookupPrep::Done {
                status: MetadataMatchStatus::Unmatched
            }
        );

        let too_long = "a".repeat(MAX_QUERY_TITLE_CHARS + 1);
        assert_eq!(
            prepare_tmdb_lookup(&too_long, None),
            TmdbLookupPrep::Done {
                status: MetadataMatchStatus::Unmatched
            }
        );
        let too_long_multibyte = "é".repeat(MAX_QUERY_TITLE_CHARS + 1);
        assert_eq!(
            prepare_tmdb_lookup(&too_long_multibyte, Some(2001)),
            TmdbLookupPrep::Done {
                status: MetadataMatchStatus::Unmatched
            }
        );

        let at_limit = "b".repeat(MAX_QUERY_TITLE_CHARS);
        assert!(matches!(
            prepare_tmdb_lookup(&at_limit, None),
            TmdbLookupPrep::Search { .. }
        ));
    }

    #[test]
    fn search_decision_selects_unique_exact_year_match() {
        let search = serde_json::json!({
            "page": 1,
            "results": [
                {"id": 840, "title": "Dune", "release_date": "1984-12-14"},
                {"id": 438631, "title": "Dune", "original_title": "Dune", "release_date": "2021-09-15"}
            ],
            "total_results": 2
        })
        .to_string();
        let decision = resolve_tmdb_search(&search, "Dune", Some(2021)).expect("decision");
        assert_eq!(
            decision,
            TmdbSearchDecision::Details {
                tmdb_id: 438631,
                details_url: DETAILS_DUNE_URL.to_owned(),
                expected_year: Some(2021),
            }
        );
    }

    #[test]
    fn search_decision_ignores_results_with_missing_or_zero_id() {
        let search = serde_json::json!({
            "results": [
                {"title": "Dune", "release_date": "2021-09-15"},
                {"id": 0, "title": "Dune", "release_date": "2021-09-15"}
            ],
            "total_results": 2
        })
        .to_string();
        let decision = resolve_tmdb_search(&search, "Dune", Some(2021)).expect("decision");
        assert_eq!(
            decision,
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Unmatched,
            }
        );

        let one_valid = serde_json::json!({
            "results": [
                {"id": 0, "title": "Dune", "release_date": "2021-09-15"},
                {"id": 438631, "title": "Dune", "release_date": "2021-09-15"}
            ],
            "total_results": 2
        })
        .to_string();
        let decision = resolve_tmdb_search(&one_valid, "Dune", Some(2021)).expect("decision");
        assert_eq!(
            decision,
            TmdbSearchDecision::Details {
                tmdb_id: 438631,
                details_url: DETAILS_DUNE_URL.to_owned(),
                expected_year: Some(2021),
            }
        );
    }

    #[test]
    fn search_decision_rejects_blank_and_overlong_titles_without_requests() {
        let search = serde_json::json!({
            "results": [{"id": 1, "title": "Dune", "release_date": "2021-09-15"}],
            "total_results": 1
        })
        .to_string();
        let too_long = "a".repeat(MAX_QUERY_TITLE_CHARS + 1);
        for title in ["   ", too_long.as_str()] {
            let decision = resolve_tmdb_search(&search, title, Some(2021)).expect("decision");
            assert_eq!(
                decision,
                TmdbSearchDecision::Done {
                    status: MetadataMatchStatus::Unmatched,
                }
            );
        }
    }

    #[test]
    fn search_decision_retries_without_year_only_when_results_are_empty() {
        let empty = serde_json::json!({"results": [], "total_results": 0}).to_string();
        let decision = resolve_tmdb_search(&empty, "Dune", Some(2021)).expect("decision");
        match decision {
            TmdbSearchDecision::RetryWithoutYear { url } => {
                let parsed = Url::parse(&url).expect("valid url");
                assert_eq!(parsed.path(), "/3/search/movie");
                let query: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
                assert_eq!(query.get("query").map(String::as_str), Some("dune"));
                assert!(!query.contains_key("year"));
            }
            other => panic!("expected retry without year, got {other:?}"),
        }

        assert_eq!(
            resolve_tmdb_search(&empty, "Dune", None).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Unmatched
            }
        );

        let non_empty = serde_json::json!({
            "results": [{"id": 7, "title": "Other Film", "release_date": "2001-01-01"}],
            "total_results": 1
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&non_empty, "First Light", Some(2001)).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Unmatched
            }
        );
    }

    #[test]
    fn search_decision_reports_year_mismatch_for_exact_title_with_other_year() {
        let other_year = serde_json::json!({
            "results": [{"id": 7, "title": "First Light", "release_date": "2002-01-01"}],
            "total_results": 1
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&other_year, "First Light", Some(2001)).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::YearMismatch
            }
        );

        let missing_date = serde_json::json!({
            "results": [{"id": 7, "title": "First Light"}],
            "total_results": 1
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&missing_date, "First Light", Some(2001)).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::YearMismatch
            }
        );
    }

    #[test]
    fn search_decision_reports_ambiguous_for_multiple_matches() {
        let same_year = serde_json::json!({
            "results": [
                {"id": 1, "title": "First Light", "release_date": "2001-01-01"},
                {"id": 2, "title": "First Light", "release_date": "2001-06-01"}
            ],
            "total_results": 2
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&same_year, "First Light", Some(2001)).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Ambiguous
            }
        );

        let missing_year = serde_json::json!({
            "results": [
                {"id": 840, "title": "Dune", "release_date": "1984-12-14"},
                {"id": 438631, "title": "Dune", "release_date": "2021-09-15"}
            ],
            "total_results": 2
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&missing_year, "Dune", None).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Ambiguous
            }
        );
    }

    #[test]
    fn search_decision_missing_year_requires_unique_title_and_no_hidden_pages() {
        let unique = serde_json::json!({
            "results": [{"id": 31, "title": "Remake Title", "release_date": "1984-01-01"}],
            "total_results": 1
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&unique, "Remake Title", None).expect("decision"),
            TmdbSearchDecision::Details {
                tmdb_id: 31,
                details_url:
                    "https://api.themoviedb.org/3/movie/31?language=en-US&append_to_response=credits"
                        .to_owned(),
                expected_year: None,
            }
        );

        let hidden_pages = serde_json::json!({
            "results": [{"id": 31, "title": "Remake Title", "release_date": "1984-01-01"}],
            "total_results": 25
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&hidden_pages, "Remake Title", None).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Ambiguous
            }
        );

        let no_exact = serde_json::json!({
            "results": [{"id": 9, "title": "Other Film", "release_date": "2001-01-01"}],
            "total_results": 1
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&no_exact, "Remake Title", None).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Unmatched
            }
        );

        let defaults = serde_json::json!({
            "results": [{"id": 31, "title": "Remake Title"}]
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&defaults, "Remake Title", None).expect("decision"),
            TmdbSearchDecision::Details {
                tmdb_id: 31,
                details_url:
                    "https://api.themoviedb.org/3/movie/31?language=en-US&append_to_response=credits"
                        .to_owned(),
                expected_year: None,
            }
        );
    }

    #[test]
    fn search_decision_year_branch_ignores_hidden_page_count() {
        let hidden = serde_json::json!({
            "results": [{"id": 438631, "title": "Dune", "release_date": "2021-09-15"}],
            "total_results": 25
        })
        .to_string();
        assert!(matches!(
            resolve_tmdb_search(&hidden, "Dune", Some(2021)).expect("decision"),
            TmdbSearchDecision::Details {
                tmdb_id: 438631,
                ..
            }
        ));
    }

    #[test]
    fn search_decision_matches_original_title_and_keeps_punctuation_strict() {
        let localized = serde_json::json!({
            "results": [{
                "id": 21,
                "title": "Gisaengchung",
                "original_title": "Parasite",
                "release_date": "2019-05-30"
            }],
            "total_results": 1
        })
        .to_string();
        assert!(matches!(
            resolve_tmdb_search(&localized, "  Parasite  ", Some(2019)).expect("decision"),
            TmdbSearchDecision::Details {
                tmdb_id: 21,
                expected_year: Some(2019),
                ..
            }
        ));

        let punctuation = serde_json::json!({
            "results": [{"id": 22, "title": "Spider-Man", "release_date": "2002-05-03"}],
            "total_results": 1
        })
        .to_string();
        assert_eq!(
            resolve_tmdb_search(&punctuation, "Spider Man", Some(2002)).expect("decision"),
            TmdbSearchDecision::Done {
                status: MetadataMatchStatus::Unmatched
            }
        );
    }

    #[test]
    fn search_decision_rejects_oversized_and_invalid_json() {
        let valid = serde_json::json!({
            "results": [{"id": 1, "title": "Dune", "release_date": "2021-09-15"}],
            "total_results": 1
        })
        .to_string();
        let mut padded = valid.clone();
        padded.push_str(&" ".repeat(MAX_TMDB_RESPONSE_BYTES - padded.len()));
        assert_eq!(padded.len(), MAX_TMDB_RESPONSE_BYTES);
        assert!(resolve_tmdb_search(&padded, "Dune", Some(2021)).is_ok());

        padded.push(' ');
        let oversized = resolve_tmdb_search(&padded, "Dune", Some(2021)).expect_err("oversized");
        assert_eq!(oversized.code(), "INVALID_OPTIONS");

        for invalid in ["{not json", "null", "true", "123"] {
            let error = resolve_tmdb_search(invalid, "Dune", None).expect_err("invalid json");
            assert_eq!(error.code(), "INVALID_OPTIONS");
        }
    }

    #[test]
    fn wire_types_ignore_unknown_fields_and_default_missing_fields() {
        let response: TmdbSearchResponse = serde_json::from_str(
            r#"{
                "page": 1,
                "results": [{"title": "Only Title", "extra": true}],
                "total_results": 2,
                "unknown": {"a": 1}
            }"#,
        )
        .expect("search response parse");
        assert_eq!(response.total_results, 2);
        assert_eq!(response.results.len(), 1);
        assert_eq!(response.results[0].id, 0);
        assert_eq!(response.results[0].title.as_deref(), Some("Only Title"));
        assert!(response.results[0].original_title.is_none());
        assert!(response.results[0].release_date.is_none());

        let empty: TmdbSearchResponse = serde_json::from_str("{}").expect("empty response");
        assert!(empty.results.is_empty());
        assert_eq!(empty.total_results, 0);

        let details: TmdbMovieDetails =
            serde_json::from_str(r#"{"title": "X", "unknown_field": 1}"#).expect("details parse");
        assert_eq!(details.id, 0);
        assert_eq!(details.title.as_deref(), Some("X"));
        assert!(details.runtime.is_none());
        assert!(details.genres.is_none());
        assert!(details.credits.is_none());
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
        let result = TmdbSearchResult {
            id: 1,
            title: Some("Gisaengchung".to_owned()),
            original_title: Some("Parasite".to_owned()),
            release_date: Some("2019-05-30".to_owned()),
        };
        assert!(exact_title(&result, &normalize_title("Parasite")));
        assert!(!exact_title(&result, &normalize_title("Parasites")));

        let punctuated = TmdbSearchResult {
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

        let blank_name = vec![crew("Director", "Directing", "   ")];
        assert_eq!(pick_director(&blank_name), None);

        let long_name = "x".repeat(MAX_METADATA_TEXT_CHARS + 20);
        let capped = vec![crew("Director", "Directing", &long_name)];
        assert_eq!(
            pick_director(&capped)
                .as_deref()
                .map(|name| name.chars().count()),
            Some(MAX_METADATA_TEXT_CHARS)
        );
    }

    #[test]
    fn build_metadata_extracts_nullable_fields_and_ignores_invalid_posters() {
        let details: TmdbMovieDetails = serde_json::from_value(serde_json::json!({
            "id": 42,
            "title": "First Light",
            "original_title": "First Light",
            "release_date": "2001-01-02",
            "runtime": 0,
            "genres": [{"id": 878, "name": "Science Fiction"}, {"id": 28, "name": "Action"}, {"id": 9999, "name": "Unknown"}],
            "tagline": "   ",
            "overview": "  First light synopsis.  ",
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
        assert_eq!(metadata.overview.as_deref(), Some("First light synopsis."));
        assert_eq!(
            metadata.poster_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w500/abc.jpg")
        );
        assert_eq!(
            metadata.poster_thumb_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w342/abc.jpg")
        );

        let invalid_poster: TmdbMovieDetails = serde_json::from_value(serde_json::json!({
            "id": 7,
            "title": "No Poster",
            "runtime": 95,
            "poster_path": "/../evil.jpg",
            "tagline": "Optional tagline",
            "overview": "   ",
            "genres": []
        }))
        .expect("details parse");
        let metadata = build_metadata(7, invalid_poster).expect("metadata");
        assert_eq!(metadata.runtime_minutes, Some(95));
        assert_eq!(metadata.poster_url, None);
        assert_eq!(metadata.poster_thumb_url, None);
        assert_eq!(metadata.tagline.as_deref(), Some("Optional tagline"));
        assert_eq!(metadata.overview, None);
        assert!(metadata.genres.is_empty());
        assert_eq!(metadata.director, None);
    }

    #[test]
    fn build_metadata_handles_runtime_bounds_and_id_fallback() {
        let oversized_runtime: TmdbMovieDetails = serde_json::from_value(serde_json::json!({
            "id": 0,
            "runtime": 70_000
        }))
        .expect("details parse");
        let metadata = build_metadata(55, oversized_runtime).expect("metadata");
        assert_eq!(metadata.tmdb_id, 55);
        assert_eq!(metadata.runtime_minutes, None);

        let positive_runtime: TmdbMovieDetails = serde_json::from_value(serde_json::json!({
            "id": 9,
            "runtime": 121
        }))
        .expect("details parse");
        let metadata = build_metadata(55, positive_runtime).expect("metadata");
        assert_eq!(metadata.tmdb_id, 9);
        assert_eq!(metadata.runtime_minutes, Some(121));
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
    fn overview_is_trimmed_and_capped() {
        let long = "x".repeat(MAX_METADATA_OVERVIEW_CHARS + 25);
        let capped = normalize_optional_text_capped(
            Some(&format!("  {long}  ")),
            MAX_METADATA_OVERVIEW_CHARS,
        )
        .expect("overview");
        assert_eq!(capped.chars().count(), MAX_METADATA_OVERVIEW_CHARS);
        assert_eq!(
            normalize_optional_text_capped(Some("  \n "), MAX_METADATA_OVERVIEW_CHARS),
            None
        );
        assert_eq!(
            normalize_optional_text_capped(None, MAX_METADATA_OVERVIEW_CHARS),
            None
        );
        assert_eq!(
            normalize_optional_text_capped(Some("  synopsis  "), MAX_METADATA_OVERVIEW_CHARS)
                .as_deref(),
            Some("synopsis")
        );
    }

    #[test]
    fn details_resolution_extracts_metadata_and_falls_back_to_requested_id() {
        let details = serde_json::json!({
            "id": 101,
            "title": "First Light",
            "original_title": "First Light",
            "release_date": "2001-01-02",
            "runtime": 121,
            "genres": [{"id": 878, "name": "Science Fiction"}, {"id": 28, "name": "Action"}],
            "tagline": "  Some tagline  ",
            "overview": "  Some overview  ",
            "poster_path": "/abc.jpg",
            "credits": {"crew": [{"job": "Director", "department": "Directing", "name": " Jane Director "}]}
        })
        .to_string();
        let resolution = resolve_tmdb_details(&details, 42, "  First Light  ", Some(2001));
        assert_eq!(resolution.status, MetadataMatchStatus::Matched);
        let metadata = resolution.metadata.expect("metadata");
        assert_eq!(metadata.tmdb_id, 101);
        assert_eq!(metadata.runtime_minutes, Some(121));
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
        assert_eq!(metadata.tagline.as_deref(), Some("Some tagline"));
        assert_eq!(metadata.overview.as_deref(), Some("Some overview"));
        assert_eq!(
            metadata.poster_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w500/abc.jpg")
        );
        assert_eq!(
            metadata.poster_thumb_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w342/abc.jpg")
        );

        let zero_id = serde_json::json!({
            "id": 0,
            "title": "First Light",
            "release_date": "2001-01-02",
            "runtime": 90,
            "genres": []
        })
        .to_string();
        let resolution = resolve_tmdb_details(&zero_id, 42, "First Light", Some(2001));
        assert_eq!(resolution.status, MetadataMatchStatus::Matched);
        let metadata = resolution.metadata.expect("metadata");
        assert_eq!(metadata.tmdb_id, 42);
        assert_eq!(metadata.overview, None);

        let blank_overview = serde_json::json!({
            "id": 101,
            "title": "First Light",
            "release_date": "2001-01-02",
            "runtime": 90,
            "genres": [],
            "overview": "   "
        })
        .to_string();
        let resolution = resolve_tmdb_details(&blank_overview, 42, "First Light", Some(2001));
        assert_eq!(resolution.status, MetadataMatchStatus::Matched);
        assert_eq!(resolution.metadata.expect("metadata").overview, None);
    }

    #[test]
    fn details_resolution_reports_parse_oversize_title_and_year_statuses() {
        assert_eq!(
            resolve_tmdb_details("{not json", 1, "First Light", Some(2001)),
            TmdbItemResolution {
                status: MetadataMatchStatus::Error,
                metadata: None,
            }
        );
        let oversized = " ".repeat(MAX_TMDB_RESPONSE_BYTES + 1);
        assert_eq!(
            resolve_tmdb_details(&oversized, 1, "First Light", Some(2001)).status,
            MetadataMatchStatus::Error
        );

        let mismatched_title = details_json("Different Film", None, Some("2001-01-02"));
        let resolution = resolve_tmdb_details(&mismatched_title, 101, "First Light", Some(2001));
        assert_eq!(resolution.status, MetadataMatchStatus::Unmatched);
        assert_eq!(resolution.metadata, None);

        let original_title = details_json("Gisaengchung", Some("Parasite"), Some("2019-05-30"));
        let resolution = resolve_tmdb_details(&original_title, 21, "Parasite", Some(2019));
        assert_eq!(resolution.status, MetadataMatchStatus::Matched);
        assert_eq!(resolution.metadata.expect("metadata").tmdb_id, 101);

        let wrong_year = details_json("First Light", None, Some("2002-01-02"));
        let resolution = resolve_tmdb_details(&wrong_year, 101, "First Light", Some(2001));
        assert_eq!(resolution.status, MetadataMatchStatus::YearMismatch);
        assert_eq!(resolution.metadata, None);

        let missing_date = details_json("First Light", None, None);
        let resolution = resolve_tmdb_details(&missing_date, 101, "First Light", Some(2001));
        assert_eq!(resolution.status, MetadataMatchStatus::YearMismatch);

        let no_expected_year = details_json("First Light", None, Some("2002-01-02"));
        let resolution = resolve_tmdb_details(&no_expected_year, 101, "First Light", None);
        assert_eq!(resolution.status, MetadataMatchStatus::Matched);
    }

    #[test]
    fn lookup_prep_serializes_kind_tags() {
        let search =
            serde_json::to_value(prepare_tmdb_lookup("Dune", Some(2021))).expect("serialize prep");
        assert_eq!(search["kind"], "search");
        assert!(
            search["url"]
                .as_str()
                .expect("url string")
                .starts_with("https://api.themoviedb.org/3/search/movie?")
        );

        let done = serde_json::to_value(TmdbLookupPrep::Done {
            status: MetadataMatchStatus::Unmatched,
        })
        .expect("serialize prep");
        assert_eq!(
            done,
            serde_json::json!({"kind": "done", "status": "unmatched"})
        );
    }

    #[test]
    fn search_decision_serializes_kind_tags() {
        let details = serde_json::to_value(TmdbSearchDecision::Details {
            tmdb_id: 550,
            details_url: build_details_url(550),
            expected_year: Some(1999),
        })
        .expect("serialize decision");
        assert_eq!(details["kind"], "details");
        assert_eq!(details["tmdb_id"], 550);
        assert_eq!(
            details["details_url"],
            "https://api.themoviedb.org/3/movie/550?language=en-US&append_to_response=credits"
        );
        assert_eq!(details["expected_year"], 1999);

        let no_year = serde_json::to_value(TmdbSearchDecision::Details {
            tmdb_id: 550,
            details_url: build_details_url(550),
            expected_year: None,
        })
        .expect("serialize decision");
        assert!(
            no_year
                .as_object()
                .expect("object")
                .contains_key("expected_year")
        );
        assert_eq!(no_year["expected_year"], serde_json::Value::Null);

        let retry = serde_json::to_value(TmdbSearchDecision::RetryWithoutYear {
            url: "https://api.themoviedb.org/3/search/movie?query=dune".to_owned(),
        })
        .expect("serialize decision");
        assert_eq!(
            retry,
            serde_json::json!({
                "kind": "retry_without_year",
                "url": "https://api.themoviedb.org/3/search/movie?query=dune"
            })
        );

        let done = serde_json::to_value(TmdbSearchDecision::Done {
            status: MetadataMatchStatus::YearMismatch,
        })
        .expect("serialize decision");
        assert_eq!(
            done,
            serde_json::json!({"kind": "done", "status": "year_mismatch"})
        );
    }

    #[test]
    fn item_resolution_serializes_status_and_metadata() {
        let matched = serde_json::to_value(TmdbItemResolution {
            status: MetadataMatchStatus::Matched,
            metadata: Some(FilmMetadata {
                tmdb_id: 7,
                ..FilmMetadata::default()
            }),
        })
        .expect("serialize resolution");
        assert_eq!(matched["status"], "matched");
        assert_eq!(matched["metadata"]["tmdb_id"], 7);

        let unmatched = serde_json::to_value(TmdbItemResolution {
            status: MetadataMatchStatus::Unmatched,
            metadata: None,
        })
        .expect("serialize resolution");
        assert_eq!(
            unmatched,
            serde_json::json!({"status": "unmatched", "metadata": null})
        );
    }
}
