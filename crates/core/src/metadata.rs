//! Active metadata contracts, canonical TMDB movie genres, and metadata-map
//! parsing/validation shared by the core, API, and web layers.
//!
//! Metadata is opt-in and supplied from the API adapter as a map keyed by
//! opaque `FilmKey.dedupe_key` values. Only matched films carry metadata,
//! including a bounded optional synopsis (`overview`).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::error::CoreError;
use crate::limits::{MAX_METADATA_BYTES, MAX_METADATA_OVERVIEW_CHARS, MAX_METADATA_TEXT_CHARS};

/// Stable TMDB movie image CDN base for poster URLs.
pub const POSTER_BASE_URL: &str = "https://image.tmdb.org/t/p/";
/// Poster size for full result cards.
pub const POSTER_SIZE_CARD: &str = "w500";
/// Poster size for compact/thumbnail contexts.
pub const POSTER_SIZE_THUMB: &str = "w342";

const MAX_POSTER_PATH_CHARS: usize = 200;

/// A genre reference attached to film metadata or a genre filter option.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GenreRef {
    pub id: u16,
    pub name: String,
}

/// Metadata for a single matched film. Optional fields are omitted or null
/// when TMDB does not supply them.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct FilmMetadata {
    pub tmdb_id: u64,
    #[serde(default)]
    pub runtime_minutes: Option<u16>,
    #[serde(default)]
    pub genres: Vec<GenreRef>,
    #[serde(default)]
    pub director: Option<String>,
    #[serde(default)]
    pub tagline: Option<String>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub poster_thumb_url: Option<String>,
}

/// Per-film outcome of an opt-in metadata enrichment lookup.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MetadataMatchStatus {
    Matched,
    Unmatched,
    Ambiguous,
    YearMismatch,
    Error,
}

/// Deterministic metadata map keyed by opaque `FilmKey.dedupe_key` values.
pub type MetadataMap = BTreeMap<String, FilmMetadata>;

/// Compile-time canonical TMDB movie genre entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CanonicalGenre {
    pub id: u16,
    pub name: &'static str,
}

/// The 19 official TMDB movie genres with stable IDs and official names, in
/// the canonical order mirrored by the web parity fixture.
pub const CANONICAL_MOVIE_GENRES: [CanonicalGenre; 19] = [
    CanonicalGenre {
        id: 28,
        name: "Action",
    },
    CanonicalGenre {
        id: 12,
        name: "Adventure",
    },
    CanonicalGenre {
        id: 16,
        name: "Animation",
    },
    CanonicalGenre {
        id: 35,
        name: "Comedy",
    },
    CanonicalGenre {
        id: 80,
        name: "Crime",
    },
    CanonicalGenre {
        id: 99,
        name: "Documentary",
    },
    CanonicalGenre {
        id: 18,
        name: "Drama",
    },
    CanonicalGenre {
        id: 10751,
        name: "Family",
    },
    CanonicalGenre {
        id: 14,
        name: "Fantasy",
    },
    CanonicalGenre {
        id: 36,
        name: "History",
    },
    CanonicalGenre {
        id: 27,
        name: "Horror",
    },
    CanonicalGenre {
        id: 10402,
        name: "Music",
    },
    CanonicalGenre {
        id: 9648,
        name: "Mystery",
    },
    CanonicalGenre {
        id: 10749,
        name: "Romance",
    },
    CanonicalGenre {
        id: 878,
        name: "Science Fiction",
    },
    CanonicalGenre {
        id: 10770,
        name: "TV Movie",
    },
    CanonicalGenre {
        id: 53,
        name: "Thriller",
    },
    CanonicalGenre {
        id: 10752,
        name: "War",
    },
    CanonicalGenre {
        id: 37,
        name: "Western",
    },
];

/// Official name for a canonical genre ID.
pub fn canonical_genre_name(id: u16) -> Option<&'static str> {
    CANONICAL_MOVIE_GENRES
        .iter()
        .find(|genre| genre.id == id)
        .map(|genre| genre.name)
}

/// True when `id` is one of the canonical TMDB movie genre IDs.
pub fn is_canonical_genre_id(id: u16) -> bool {
    canonical_genre_name(id).is_some()
}

/// Owned copies of all canonical genres in canonical order.
pub fn canonical_genres() -> Vec<GenreRef> {
    CANONICAL_MOVIE_GENRES
        .iter()
        .map(|genre| GenreRef {
            id: genre.id,
            name: genre.name.to_owned(),
        })
        .collect()
}

/// Validate, deduplicate, and sort genre filter IDs. Unknown IDs are rejected
/// with `INVALID_OPTIONS`.
pub fn validate_genre_ids(ids: &[u16]) -> Result<Vec<u16>, CoreError> {
    let mut normalized: Vec<u16> = Vec::with_capacity(ids.len());
    for &id in ids {
        if !is_canonical_genre_id(id) {
            return Err(CoreError::InvalidOptions(
                "genres must use canonical TMDB movie genre IDs".to_owned(),
            ));
        }
        if !normalized.contains(&id) {
            normalized.push(id);
        }
    }
    normalized.sort_unstable();
    Ok(normalized)
}

/// Sort genre references by ascending ID.
pub fn sort_genres(genres: &mut [GenreRef]) {
    genres.sort_by_key(|genre| genre.id);
}

/// True when every genre reference uses a canonical ID and its official name.
pub fn genres_have_canonical_names(genres: &[GenreRef]) -> bool {
    genres
        .iter()
        .all(|genre| canonical_genre_name(genre.id) == Some(genre.name.as_str()))
}

/// Validate, deduplicate, and sort genre references. Unknown IDs or
/// non-canonical names are rejected with `INVALID_OPTIONS`.
pub fn normalize_genres(genres: &[GenreRef]) -> Result<Vec<GenreRef>, CoreError> {
    let mut normalized: Vec<GenreRef> = Vec::with_capacity(genres.len());
    for genre in genres {
        let Some(expected_name) = canonical_genre_name(genre.id) else {
            return Err(CoreError::InvalidOptions(
                "metadata genres must use canonical TMDB movie genre IDs".to_owned(),
            ));
        };
        if genre.name != expected_name {
            return Err(CoreError::InvalidOptions(
                "metadata genres must use canonical TMDB movie genre names".to_owned(),
            ));
        }
        if !normalized.iter().any(|existing| existing.id == genre.id) {
            normalized.push(genre.clone());
        }
    }
    sort_genres(&mut normalized);
    Ok(normalized)
}

/// Validate a TMDb `poster_path` value: it must start with `/`, be bounded
/// ASCII path segments, and contain no scheme, `..`, query, fragment,
/// backslash, or percent-encoding.
pub fn is_safe_poster_path(poster_path: &str) -> bool {
    if !poster_path.starts_with('/') || poster_path.len() > MAX_POSTER_PATH_CHARS {
        return false;
    }
    if poster_path.contains("..")
        || poster_path.contains('?')
        || poster_path.contains('#')
        || poster_path.contains(':')
        || poster_path.contains('\\')
        || poster_path.contains('%')
    {
        return false;
    }
    poster_path.split('/').skip(1).all(|segment| {
        !segment.is_empty()
            && segment != "."
            && segment
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    })
}

/// Build an allowlisted TMDB poster URL from a validated `poster_path` and a
/// fixed allowed size (`w500` or `w342`). Invalid paths return `None`.
pub fn build_poster_url(poster_path: &str, size: &str) -> Option<String> {
    if !matches!(size, POSTER_SIZE_CARD | POSTER_SIZE_THUMB) || !is_safe_poster_path(poster_path) {
        return None;
    }
    Some(format!("{POSTER_BASE_URL}{size}{poster_path}"))
}

/// Validate an inbound poster URL strictly against the allowlisted TMDB image
/// CDN with a fixed size and safe path.
pub fn is_valid_poster_url(raw: &str) -> bool {
    let Some(rest) = raw.strip_prefix(POSTER_BASE_URL) else {
        return false;
    };
    let Some((size, path)) = rest.split_once('/') else {
        return false;
    };
    if !matches!(size, POSTER_SIZE_CARD | POSTER_SIZE_THUMB) {
        return false;
    }
    is_safe_poster_path(&format!("/{path}"))
}

fn normalize_text_capped(value: Option<&str>, cap: usize) -> Option<String> {
    let trimmed = value?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(cap).collect())
}

fn normalize_display_text(value: Option<&str>) -> Option<String> {
    normalize_text_capped(value, MAX_METADATA_TEXT_CHARS)
}

fn normalize_overview_text(value: Option<&str>) -> Option<String> {
    normalize_text_capped(value, MAX_METADATA_OVERVIEW_CHARS)
}

fn normalize_optional_poster_url(value: Option<&str>) -> Result<Option<String>, CoreError> {
    match value {
        None => Ok(None),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if !is_valid_poster_url(trimmed) {
                return Err(CoreError::InvalidOptions(
                    "poster URLs must use the allowlisted TMDB image CDN".to_owned(),
                ));
            }
            Ok(Some(trimmed.to_owned()))
        }
    }
}

/// Validate and normalize a single film metadata entry: rejects unknown genre
/// IDs/names, invalid poster URLs, and zero runtime; trims and caps director
/// and tagline to `MAX_METADATA_TEXT_CHARS` and synopsis to
/// `MAX_METADATA_OVERVIEW_CHARS`; deduplicates and sorts genres.
pub fn normalize_film_metadata(mut metadata: FilmMetadata) -> Result<FilmMetadata, CoreError> {
    if metadata.runtime_minutes == Some(0) {
        return Err(CoreError::InvalidOptions(
            "runtime_minutes must be a positive number".to_owned(),
        ));
    }
    metadata.genres = normalize_genres(&metadata.genres)?;
    metadata.director = normalize_display_text(metadata.director.as_deref());
    metadata.tagline = normalize_display_text(metadata.tagline.as_deref());
    metadata.overview = normalize_overview_text(metadata.overview.as_deref());
    metadata.poster_url = normalize_optional_poster_url(metadata.poster_url.as_deref())?;
    metadata.poster_thumb_url =
        normalize_optional_poster_url(metadata.poster_thumb_url.as_deref())?;
    Ok(metadata)
}

/// Parse and validate a metadata-map JSON payload keyed by opaque dedupe keys.
///
/// Enforces `MAX_METADATA_BYTES`, UTF-8/JSON well-formedness, canonical genre
/// IDs/names, and the poster URL allowlist. Unknown map keys are accepted here;
/// callers ignore keys that do not match parsed watchlist films.
pub fn parse_metadata_map_json(metadata_json: &str) -> Result<MetadataMap, CoreError> {
    if metadata_json.len() > MAX_METADATA_BYTES {
        return Err(CoreError::InvalidOptions(
            "metadata payload is too large".to_owned(),
        ));
    }
    let trimmed = metadata_json.trim();
    if trimmed.is_empty() {
        return Ok(MetadataMap::new());
    }
    let raw: MetadataMap = serde_json::from_str(trimmed)
        .map_err(|_| CoreError::InvalidOptions("metadata could not be parsed".to_owned()))?;
    let mut metadata = MetadataMap::new();
    for (key, entry) in raw {
        metadata.insert(key, normalize_film_metadata(entry)?);
    }
    Ok(metadata)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn genre(id: u16, name: &str) -> GenreRef {
        GenreRef {
            id,
            name: name.to_owned(),
        }
    }

    #[test]
    fn canonical_genres_match_official_list() {
        let genres = canonical_genres();
        assert_eq!(genres.len(), 19);
        let ids: Vec<u16> = genres.iter().map(|entry| entry.id).collect();
        assert_eq!(
            ids,
            vec![
                28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878, 10770, 53,
                10752, 37
            ]
        );
        let names: Vec<&str> = genres.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "Action",
                "Adventure",
                "Animation",
                "Comedy",
                "Crime",
                "Documentary",
                "Drama",
                "Family",
                "Fantasy",
                "History",
                "Horror",
                "Music",
                "Mystery",
                "Romance",
                "Science Fiction",
                "TV Movie",
                "Thriller",
                "War",
                "Western"
            ]
        );
        for entry in &genres {
            assert_eq!(canonical_genre_name(entry.id), Some(entry.name.as_str()));
            assert!(is_canonical_genre_id(entry.id));
        }
        assert_eq!(canonical_genre_name(999), None);
        assert!(!is_canonical_genre_id(999));
    }

    #[test]
    fn validate_genre_ids_sorts_dedupes_and_rejects_unknown() {
        assert_eq!(
            validate_genre_ids(&[878, 28, 878, 12]).unwrap(),
            vec![12, 28, 878]
        );
        assert!(validate_genre_ids(&[]).unwrap().is_empty());
        assert_eq!(
            validate_genre_ids(&[999]).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            validate_genre_ids(&[28, 9999]).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn normalize_genres_sorts_checks_names_and_dedupes() {
        let normalized = normalize_genres(&[
            genre(878, "Science Fiction"),
            genre(28, "Action"),
            genre(878, "Science Fiction"),
        ])
        .unwrap();
        assert_eq!(
            normalized,
            vec![genre(28, "Action"), genre(878, "Science Fiction")]
        );
        assert_eq!(
            normalize_genres(&[genre(28, "Wrong")]).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            normalize_genres(&[genre(999, "Unknown")])
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        assert!(genres_have_canonical_names(&[genre(53, "Thriller")]));
        assert!(!genres_have_canonical_names(&[genre(53, "thriller")]));
    }

    #[test]
    fn match_status_serializes_snake_case() {
        for (status, expected) in [
            (MetadataMatchStatus::Matched, "\"matched\""),
            (MetadataMatchStatus::Unmatched, "\"unmatched\""),
            (MetadataMatchStatus::Ambiguous, "\"ambiguous\""),
            (MetadataMatchStatus::YearMismatch, "\"year_mismatch\""),
            (MetadataMatchStatus::Error, "\"error\""),
        ] {
            assert_eq!(serde_json::to_string(&status).unwrap(), expected);
            assert_eq!(
                serde_json::from_str::<MetadataMatchStatus>(expected).unwrap(),
                status
            );
        }
    }

    #[test]
    fn film_metadata_serde_defaults_and_shape() {
        let meta: FilmMetadata = serde_json::from_str(r#"{"tmdb_id":12345}"#).unwrap();
        assert_eq!(
            meta,
            FilmMetadata {
                tmdb_id: 12345,
                ..FilmMetadata::default()
            }
        );
        assert_eq!(meta.overview, None);
        let null_overview: FilmMetadata =
            serde_json::from_str(r#"{"tmdb_id":12345,"overview":null}"#).unwrap();
        assert_eq!(null_overview.overview, None);
        let meta = FilmMetadata {
            tmdb_id: 7,
            runtime_minutes: Some(121),
            genres: vec![genre(28, "Action")],
            director: Some("Jane Director".to_owned()),
            tagline: Some("Optional tagline".to_owned()),
            overview: Some("Optional synopsis".to_owned()),
            poster_url: Some("https://image.tmdb.org/t/p/w500/abc.jpg".to_owned()),
            poster_thumb_url: Some("https://image.tmdb.org/t/p/w342/abc.jpg".to_owned()),
        };
        let json = serde_json::to_value(&meta).unwrap();
        assert_eq!(json["tmdb_id"], 7);
        assert_eq!(json["genres"][0]["id"], 28);
        assert_eq!(json["overview"], "Optional synopsis");
        let serialized = serde_json::to_string(&meta).unwrap();
        let tagline_at = serialized.find("\"tagline\"").unwrap();
        let overview_at = serialized.find("\"overview\"").unwrap();
        let poster_at = serialized.find("\"poster_url\"").unwrap();
        assert!(tagline_at < overview_at && overview_at < poster_at);
        let back: FilmMetadata = serde_json::from_value(json).unwrap();
        assert_eq!(back, meta);
        let none_json = serde_json::to_value(FilmMetadata {
            tmdb_id: 8,
            ..FilmMetadata::default()
        })
        .unwrap();
        assert!(
            none_json
                .get("overview")
                .is_some_and(serde_json::Value::is_null)
        );
    }

    #[test]
    fn poster_urls_are_strictly_allowlisted() {
        assert_eq!(
            build_poster_url("/abc.jpg", POSTER_SIZE_CARD).as_deref(),
            Some("https://image.tmdb.org/t/p/w500/abc.jpg")
        );
        assert_eq!(
            build_poster_url("/abc_1-2.jpg", POSTER_SIZE_THUMB).as_deref(),
            Some("https://image.tmdb.org/t/p/w342/abc_1-2.jpg")
        );
        assert_eq!(build_poster_url("/abc.jpg", "w780"), None);
        assert_eq!(build_poster_url("abc.jpg", POSTER_SIZE_CARD), None);
        assert_eq!(build_poster_url("/../abc.jpg", POSTER_SIZE_CARD), None);

        assert!(is_valid_poster_url(
            "https://image.tmdb.org/t/p/w500/abc.jpg"
        ));
        assert!(is_valid_poster_url(
            "https://image.tmdb.org/t/p/w342/abc.jpg"
        ));
        assert!(is_valid_poster_url(
            "https://image.tmdb.org/t/p/w500/path/abc.jpg"
        ));

        let long_path = format!(
            "https://image.tmdb.org/t/p/w500/{}.jpg",
            "a".repeat(MAX_POSTER_PATH_CHARS)
        );
        for invalid in [
            "http://image.tmdb.org/t/p/w500/abc.jpg",
            "https://evil.example/t/p/w500/abc.jpg",
            "https://image.tmdb.org/t/p/w780/abc.jpg",
            "https://image.tmdb.org/t/p/original/abc.jpg",
            "https://image.tmdb.org/t/p/w92/abc.jpg",
            "https://image.tmdb.org/t/p/w500/../abc.jpg",
            "https://image.tmdb.org/t/p/w500/a/../b.jpg",
            "https://image.tmdb.org/t/p/w500/abc.jpg?x=1",
            "https://image.tmdb.org/t/p/w500/abc.jpg#frag",
            "https://image.tmdb.org/t/p/w500//abc.jpg",
            "https://image.tmdb.org/t/p/w500/%2e%2e/abc.jpg",
            "https://image.tmdb.org/t/p/w500/https://evil.example/x.jpg",
            "https://image.tmdb.org/t/p/w500/abc.jpg\\x",
            "https://image.tmdb.org/t/p/w500/",
            "https://image.tmdb.org/t/p/w500/abc def.jpg",
            "https://image.tmdb.org/t/p/w500/abc.jpg/",
            "https://image.tmdb.org/t/p/w500",
            " https://image.tmdb.org/t/p/w500/abc.jpg",
            long_path.as_str(),
        ] {
            assert!(!is_valid_poster_url(invalid), "should reject: {invalid}");
        }
    }

    #[test]
    fn parse_metadata_map_json_valid_and_normalizes() {
        let raw = r#"{
            "boxd:aa01": {
                "tmdb_id": 12345,
                "runtime_minutes": 121,
                "genres": [{"id": 878, "name": "Science Fiction"}, {"id": 28, "name": "Action"}],
                "director": "  Jane Director  ",
                "tagline": "   ",
                "overview": "  A bounded synopsis.  ",
                "poster_url": "https://image.tmdb.org/t/p/w500/abc.jpg",
                "poster_thumb_url": "https://image.tmdb.org/t/p/w342/abc.jpg"
            },
            "unknown:key": {"tmdb_id": 7, "overview": "   "}
        }"#;
        let map = parse_metadata_map_json(raw).unwrap();
        assert_eq!(map.len(), 2);
        let first = &map["boxd:aa01"];
        assert_eq!(first.director.as_deref(), Some("Jane Director"));
        assert_eq!(first.tagline, None);
        assert_eq!(first.overview.as_deref(), Some("A bounded synopsis."));
        assert_eq!(map["unknown:key"].overview, None);
        assert_eq!(
            first.genres,
            vec![genre(28, "Action"), genre(878, "Science Fiction")]
        );
        assert_eq!(map["unknown:key"].tmdb_id, 7);
        assert!(parse_metadata_map_json("").unwrap().is_empty());
        assert!(parse_metadata_map_json("   ").unwrap().is_empty());
    }

    #[test]
    fn parse_metadata_map_json_enforces_cap_and_rejects_invalid_payloads() {
        let oversized = " ".repeat(MAX_METADATA_BYTES + 1);
        assert_eq!(
            parse_metadata_map_json(&oversized).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        let many_keys = format!(
            "{{{}}}",
            (0..30_000)
                .map(|index| format!("\"key{index}\":{{\"tmdb_id\":1}}"))
                .collect::<Vec<String>>()
                .join(",")
        );
        assert!(many_keys.len() > MAX_METADATA_BYTES);
        assert_eq!(
            parse_metadata_map_json(&many_keys).unwrap_err().code(),
            "INVALID_OPTIONS"
        );

        for invalid in [
            "{not json",
            "[]",
            r#"{"k":{}}"#,
            r#"{"k":null}"#,
            r#"{"k":{"tmdb_id":1,"genres":[{"id":999,"name":"Unknown"}]}}"#,
            r#"{"k":{"tmdb_id":1,"genres":[{"id":28,"name":"Action "}]}}"#,
            r#"{"k":{"tmdb_id":1,"poster_url":"https://evil.example/w500/a.jpg"}}"#,
            r#"{"k":{"tmdb_id":1,"poster_thumb_url":"https://image.tmdb.org/t/p/w500/../a.jpg"}}"#,
            r#"{"k":{"tmdb_id":1,"runtime_minutes":0}}"#,
        ] {
            assert_eq!(
                parse_metadata_map_json(invalid).unwrap_err().code(),
                "INVALID_OPTIONS",
                "should reject: {invalid}"
            );
        }
    }

    #[test]
    fn director_and_tagline_are_trimmed_and_capped() {
        let long = "x".repeat(MAX_METADATA_TEXT_CHARS + 50);
        let meta = FilmMetadata {
            tmdb_id: 1,
            director: Some(format!("  {long}  ")),
            tagline: Some("  Tagline  ".to_owned()),
            ..FilmMetadata::default()
        };
        let normalized = normalize_film_metadata(meta).unwrap();
        assert_eq!(
            normalized.director.as_deref().map(|s| s.chars().count()),
            Some(MAX_METADATA_TEXT_CHARS)
        );
        assert_eq!(normalized.tagline.as_deref(), Some("Tagline"));

        let blank = normalize_film_metadata(FilmMetadata {
            tmdb_id: 1,
            director: Some("   ".to_owned()),
            tagline: Some("\n".to_owned()),
            ..FilmMetadata::default()
        })
        .unwrap();
        assert_eq!(blank.director, None);
        assert_eq!(blank.tagline, None);

        let empty_poster = normalize_film_metadata(FilmMetadata {
            tmdb_id: 1,
            poster_url: Some("  ".to_owned()),
            ..FilmMetadata::default()
        })
        .unwrap();
        assert_eq!(empty_poster.poster_url, None);
    }

    #[test]
    fn overview_is_trimmed_capped_and_blank_normalizes_to_none() {
        let trimmed = normalize_film_metadata(FilmMetadata {
            tmdb_id: 1,
            overview: Some("  A short synopsis.  ".to_owned()),
            ..FilmMetadata::default()
        })
        .unwrap();
        assert_eq!(trimmed.overview.as_deref(), Some("A short synopsis."));

        let capped = normalize_film_metadata(FilmMetadata {
            tmdb_id: 1,
            overview: Some(format!(
                "  {}  ",
                "x".repeat(MAX_METADATA_OVERVIEW_CHARS + 25)
            )),
            ..FilmMetadata::default()
        })
        .unwrap();
        assert_eq!(
            capped.overview.as_deref().map(|s| s.chars().count()),
            Some(MAX_METADATA_OVERVIEW_CHARS)
        );
        assert!(
            capped
                .overview
                .as_deref()
                .is_some_and(|text| text.chars().all(|character| character == 'x'))
        );

        for raw in [" \n ", "", "   "] {
            let blank = normalize_film_metadata(FilmMetadata {
                tmdb_id: 1,
                overview: Some(raw.to_owned()),
                ..FilmMetadata::default()
            })
            .unwrap();
            assert_eq!(blank.overview, None, "expected None for {raw:?}");
        }

        let absent = normalize_film_metadata(FilmMetadata {
            tmdb_id: 1,
            ..FilmMetadata::default()
        })
        .unwrap();
        assert_eq!(absent.overview, None);
    }
}
