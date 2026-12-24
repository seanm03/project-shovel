#![forbid(unsafe_code)]

//! Transport-neutral watchlist core for Project Shovel.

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

pub use csv_parse::{Film, ParsedWatchlist, parse_watchlist};
pub use error::{CoreError, CoreErrorBody, CoreErrorPayload};
pub use film_key::{FilmKey, UriKey};
pub use filters::FilterSpec;
pub use limits::capabilities;
pub use metadata::{MediaMetadata, MetadataProvider, MetadataStatus, NoneMetadataProvider};
pub use model::{
    Capabilities, Filters, GroupMatch, GroupRequestOptions, GroupWatchlistOutput, ParticipantStats,
    RandomPickerOutput, RandomRequestOptions, ResultFilm, WatchlistStats,
};
pub use overlap::{ParticipantInput, compare_watchlists, parse_group_options_json};
pub use sample::{count_eligible, parse_random_options_json, pick_random};
pub use seed::{NativeSeedSource, SeedError, SeedSource};
