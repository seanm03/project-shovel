#![forbid(unsafe_code)]

//! Transport-neutral watchlist core for Project Shovel.

pub mod candidates;
pub mod csv_parse;
pub mod error;
pub mod film_key;
pub mod filters;
pub mod limits;
pub mod metadata;
pub mod model;
pub mod overlap;
pub mod sample;
pub mod seed;
pub mod tmdb;

pub use candidates::{MetadataCandidate, MetadataCandidateList, select_metadata_candidates};
pub use csv_parse::{Film, ParsedWatchlist, parse_watchlist};
pub use error::{CoreError, CoreErrorBody, CoreErrorPayload};
pub use film_key::{FilmKey, UriKey};
pub use filters::FilterSpec;
pub use limits::{BYOK_METADATA_MAX_CANDIDATES, METADATA_MAX_CANDIDATES, capabilities};
pub use metadata::{
    CANONICAL_MOVIE_GENRES, CanonicalGenre, FilmMetadata, GenreRef, MetadataMap,
    MetadataMatchStatus, POSTER_BASE_URL, POSTER_SIZE_CARD, POSTER_SIZE_THUMB, build_poster_url,
    canonical_genre_name, canonical_genres, genres_have_canonical_names, is_canonical_genre_id,
    is_safe_poster_path, is_valid_poster_url, normalize_film_metadata, normalize_genres,
    parse_metadata_map_json, sort_genres, validate_genre_ids,
};
pub use model::{
    Capabilities, Filters, GroupMatch, GroupRequestOptions, GroupWatchlistOutput,
    MetadataCapabilities, ParticipantStats, RandomPickerOutput, RandomRequestOptions, ResultFilm,
    WatchlistStats,
};
pub use overlap::{ParticipantInput, compare_watchlists, parse_group_options_json};
pub use sample::{
    count_eligible, count_eligible_with_metadata, parse_random_options_json, pick_random,
    pick_random_with_metadata,
};
pub use seed::{NativeSeedSource, SeedError, SeedSource};
pub use tmdb::{
    MAX_QUERY_TITLE_CHARS, MAX_TMDB_RESPONSE_BYTES, TMDB_API_BASE, TMDB_LANGUAGE, TmdbCreditsWire,
    TmdbCrewWire, TmdbGenreWire, TmdbItemResolution, TmdbLookupPrep, TmdbMovieDetails,
    TmdbSearchDecision, TmdbSearchResponse, TmdbSearchResult, build_details_url, build_search_url,
    prepare_tmdb_lookup, resolve_tmdb_details, resolve_tmdb_search,
};
