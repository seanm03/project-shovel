//! Validated filters with AND semantics across categories.
//!
//! Runtime and genre constraints require metadata; years, decades, and titles
//! come from the CSV itself. Within a category, selected decades and genres are
//! OR-ed; every active category is AND-ed with the others.

use crate::csv_parse::Film;
use crate::error::CoreError;
use crate::film_key::normalize_title;
use crate::limits::{MAX_RUNTIME_MINUTES, MIN_RUNTIME_MINUTES};
use crate::metadata::{FilmMetadata, MetadataMap, validate_genre_ids};
use crate::model::Filters;

const MAX_TITLE_FILTER_CHARS: usize = 100;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FilterSpec {
    pub year_from: Option<u16>,
    pub year_to: Option<u16>,
    pub decades: Vec<u16>,
    pub title_contains: Option<String>,
    pub runtime_from: Option<u16>,
    pub runtime_to: Option<u16>,
    pub genres: Vec<u16>,
}

impl FilterSpec {
    /// CSV-only constructor used by the WASM path and metadata-free callers.
    /// Runtime and genre filters are rejected with `INVALID_OPTIONS`.
    pub fn from_filters(filters: Option<&Filters>) -> Result<Self, CoreError> {
        Self::build(filters, false)
    }

    /// Metadata-aware constructor. Runtime and genre filters are accepted only
    /// when a non-empty metadata map is provided; otherwise they are rejected
    /// with `INVALID_OPTIONS`.
    pub fn from_filters_with_metadata(
        filters: Option<&Filters>,
        metadata: Option<&MetadataMap>,
    ) -> Result<Self, CoreError> {
        let spec = Self::build(filters, true)?;
        if spec.has_metadata_constraint() && !metadata.is_some_and(|map| !map.is_empty()) {
            return Err(CoreError::InvalidOptions(
                "runtime and genre filters require a metadata map".to_owned(),
            ));
        }
        Ok(spec)
    }

    fn build(filters: Option<&Filters>, allow_metadata_filters: bool) -> Result<Self, CoreError> {
        let Some(filters) = filters else {
            return Ok(Self::default());
        };
        let year_from = filters.year_from;
        let year_to = filters.year_to;
        if year_from.is_some_and(|y| y > 9999) || year_to.is_some_and(|y| y > 9999) {
            return Err(CoreError::InvalidOptions(
                "years must be four-digit values".to_owned(),
            ));
        }
        if year_from.zip(year_to).is_some_and(|(from, to)| from > to) {
            return Err(CoreError::InvalidOptions(
                "year_from must not be greater than year_to".to_owned(),
            ));
        }
        let mut decades: Vec<u16> = Vec::new();
        if let Some(list) = &filters.decades {
            for decade in list {
                if *decade > 9990 || decade % 10 != 0 {
                    return Err(CoreError::InvalidOptions(
                        "decades must be multiples of 10 between 0 and 9990".to_owned(),
                    ));
                }
                if !decades.contains(decade) {
                    decades.push(*decade);
                }
            }
        }
        let title_contains = match &filters.title_contains {
            Some(raw) => {
                let trimmed = raw.trim();
                let count = trimmed.chars().count();
                if count == 0 || count > MAX_TITLE_FILTER_CHARS {
                    return Err(CoreError::InvalidOptions(
                        "title_contains must be 1 to 100 characters".to_owned(),
                    ));
                }
                let normalized = normalize_title(trimmed);
                if normalized.is_empty() {
                    return Err(CoreError::InvalidOptions(
                        "title_contains must contain visible characters".to_owned(),
                    ));
                }
                Some(normalized)
            }
            None => None,
        };
        let runtime_from = filters.runtime_from;
        let runtime_to = filters.runtime_to;
        if runtime_from
            .is_some_and(|minutes| !(MIN_RUNTIME_MINUTES..=MAX_RUNTIME_MINUTES).contains(&minutes))
            || runtime_to.is_some_and(|minutes| {
                !(MIN_RUNTIME_MINUTES..=MAX_RUNTIME_MINUTES).contains(&minutes)
            })
        {
            return Err(CoreError::InvalidOptions(format!(
                "runtime must be between {MIN_RUNTIME_MINUTES} and {MAX_RUNTIME_MINUTES} minutes"
            )));
        }
        if runtime_from
            .zip(runtime_to)
            .is_some_and(|(from, to)| from > to)
        {
            return Err(CoreError::InvalidOptions(
                "runtime_from must not be greater than runtime_to".to_owned(),
            ));
        }
        let genres = match &filters.genres {
            Some(list) => validate_genre_ids(list)?,
            None => Vec::new(),
        };
        let has_metadata_constraint =
            runtime_from.is_some() || runtime_to.is_some() || !genres.is_empty();
        if has_metadata_constraint && !allow_metadata_filters {
            return Err(CoreError::InvalidOptions(
                "runtime and genre filters are unavailable without metadata".to_owned(),
            ));
        }
        Ok(Self {
            year_from,
            year_to,
            decades,
            title_contains,
            runtime_from,
            runtime_to,
            genres,
        })
    }

    pub fn has_year_constraint(&self) -> bool {
        self.year_from.is_some() || self.year_to.is_some() || !self.decades.is_empty()
    }

    pub fn has_runtime_constraint(&self) -> bool {
        self.runtime_from.is_some() || self.runtime_to.is_some()
    }

    pub fn has_genre_constraint(&self) -> bool {
        !self.genres.is_empty()
    }

    pub fn has_metadata_constraint(&self) -> bool {
        self.has_runtime_constraint() || self.has_genre_constraint()
    }

    /// Match against CSV-only film fields. Metadata constraints are evaluated
    /// with `None` metadata, so films are excluded while such a constraint is
    /// active.
    pub fn matches(&self, film: &Film) -> bool {
        self.matches_with_metadata(film, None)
    }

    /// Match a film and its optional metadata entry. Year/decade/title/runtime
    /// are AND-ed; selected genre IDs are OR-ed and AND-ed with other
    /// categories. Films missing a required field (year, runtime, or a matching
    /// genre) are excluded while that constraint is active.
    pub fn matches_with_metadata(&self, film: &Film, metadata: Option<&FilmMetadata>) -> bool {
        if self.has_year_constraint() {
            let Some(year) = film.year else {
                return false;
            };
            if self.year_from.is_some_and(|from| year < from) {
                return false;
            }
            if self.year_to.is_some_and(|to| year > to) {
                return false;
            }
            if !self.decades.is_empty()
                && !self
                    .decades
                    .iter()
                    .any(|decade| year >= *decade && year <= decade.saturating_add(9))
            {
                return false;
            }
        }
        if self
            .title_contains
            .as_ref()
            .is_some_and(|needle| !film.normalized_title.contains(needle))
        {
            return false;
        }
        if self.has_runtime_constraint() {
            let Some(runtime) = metadata.and_then(|entry| entry.runtime_minutes) else {
                return false;
            };
            if self.runtime_from.is_some_and(|from| runtime < from) {
                return false;
            }
            if self.runtime_to.is_some_and(|to| runtime > to) {
                return false;
            }
        }
        if !self.genres.is_empty() {
            let Some(entry) = metadata else {
                return false;
            };
            if !entry
                .genres
                .iter()
                .any(|genre| self.genres.contains(&genre.id))
            {
                return false;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::film_key::FilmKey;
    use crate::metadata::{GenreRef, canonical_genres};

    fn film(title: &str, year: Option<u16>) -> Film {
        Film {
            title: title.to_owned(),
            year,
            letterboxd_uri: None,
            key: FilmKey::new(None, title, year),
            normalized_title: normalize_title(title),
        }
    }

    fn genre(id: u16, name: &str) -> GenreRef {
        GenreRef {
            id,
            name: name.to_owned(),
        }
    }

    fn meta(runtime: Option<u16>, genres: Vec<GenreRef>) -> FilmMetadata {
        FilmMetadata {
            tmdb_id: 1,
            runtime_minutes: runtime,
            genres,
            ..FilmMetadata::default()
        }
    }

    fn metadata_map() -> MetadataMap {
        MetadataMap::from([("film:placeholder".to_owned(), meta(None, Vec::new()))])
    }

    #[test]
    fn year_range_and_decade_and_title_are_anded() {
        let filters = Filters {
            year_from: Some(1990),
            year_to: Some(1999),
            decades: Some(vec![1990]),
            title_contains: Some("Matrix".to_owned()),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters(Some(&filters)).unwrap();
        assert!(spec.matches(&film("The Matrix", Some(1999))));
        assert!(!spec.matches(&film("The Matrix", Some(2003))));
        assert!(!spec.matches(&film("Other", Some(1999))));
    }

    #[test]
    fn missing_years_excluded_when_year_or_decade_active() {
        let filters = Filters {
            year_from: Some(1900),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters(Some(&filters)).unwrap();
        assert!(!spec.matches(&film("No Year", None)));

        let no_filters = FilterSpec::from_filters(None).unwrap();
        assert!(no_filters.matches(&film("No Year", None)));
    }

    #[test]
    fn decade_boundaries() {
        let filters = Filters {
            decades: Some(vec![1980]),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters(Some(&filters)).unwrap();
        assert!(spec.matches(&film("A", Some(1980))));
        assert!(spec.matches(&film("B", Some(1989))));
        assert!(!spec.matches(&film("C", Some(1990))));
        assert!(!spec.matches(&film("D", Some(1979))));
    }

    #[test]
    fn invalid_filters_rejected() {
        let bad_range = Filters {
            year_from: Some(2000),
            year_to: Some(1990),
            ..Filters::default()
        };
        assert_eq!(
            FilterSpec::from_filters(Some(&bad_range))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        let bad_decade = Filters {
            decades: Some(vec![1995]),
            ..Filters::default()
        };
        assert_eq!(
            FilterSpec::from_filters(Some(&bad_decade))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        let empty_title = Filters {
            title_contains: Some("   ".to_owned()),
            ..Filters::default()
        };
        assert_eq!(
            FilterSpec::from_filters(Some(&empty_title))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        let long_title = Filters {
            title_contains: Some("x".repeat(101)),
            ..Filters::default()
        };
        assert_eq!(
            FilterSpec::from_filters(Some(&long_title))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn unicode_title_matching_is_case_insensitive() {
        let filters = Filters {
            title_contains: Some("amélie".to_owned()),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters(Some(&filters)).unwrap();
        assert!(spec.matches(&film("Amélie", Some(2001))));
    }

    #[test]
    fn filters_serde_defaults_for_legacy_json() {
        let legacy: Filters = serde_json::from_str(
            r#"{"year_from":1990,"year_to":1999,"decades":[1990],"title_contains":"matrix"}"#,
        )
        .unwrap();
        assert_eq!(
            legacy,
            Filters {
                year_from: Some(1990),
                year_to: Some(1999),
                decades: Some(vec![1990]),
                title_contains: Some("matrix".to_owned()),
                runtime_from: None,
                runtime_to: None,
                genres: None,
            }
        );
        assert_eq!(
            serde_json::from_str::<Filters>("{}").unwrap(),
            Filters::default()
        );
        let round_trip: Filters =
            serde_json::from_str(&serde_json::to_string(&legacy).unwrap()).unwrap();
        assert_eq!(round_trip, legacy);
    }

    #[test]
    fn runtime_bounds_and_order_are_validated() {
        let map = metadata_map();
        for bad in [
            Filters {
                runtime_from: Some(0),
                ..Filters::default()
            },
            Filters {
                runtime_to: Some(0),
                ..Filters::default()
            },
            Filters {
                runtime_from: Some(1441),
                ..Filters::default()
            },
            Filters {
                runtime_to: Some(1441),
                ..Filters::default()
            },
            Filters {
                runtime_from: Some(120),
                runtime_to: Some(90),
                ..Filters::default()
            },
        ] {
            assert_eq!(
                FilterSpec::from_filters_with_metadata(Some(&bad), Some(&map))
                    .unwrap_err()
                    .code(),
                "INVALID_OPTIONS"
            );
        }
        let edge = Filters {
            runtime_from: Some(1),
            runtime_to: Some(1440),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters_with_metadata(Some(&edge), Some(&map)).unwrap();
        assert_eq!(spec.runtime_from, Some(1));
        assert_eq!(spec.runtime_to, Some(1440));
    }

    #[test]
    fn all_canonical_genre_ids_are_accepted() {
        let map = metadata_map();
        let ids: Vec<u16> = canonical_genres().iter().map(|entry| entry.id).collect();
        assert_eq!(ids.len(), 19);
        let filters = Filters {
            genres: Some(ids.clone()),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters_with_metadata(Some(&filters), Some(&map)).unwrap();
        let mut expected = ids;
        expected.sort_unstable();
        assert_eq!(spec.genres, expected);
        assert_eq!(spec.genres.len(), 19);
    }

    #[test]
    fn genre_ids_are_validated_deduped_and_sorted() {
        let map = metadata_map();
        let filters = Filters {
            genres: Some(vec![878, 28, 878, 12, 28]),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters_with_metadata(Some(&filters), Some(&map)).unwrap();
        assert_eq!(spec.genres, vec![12, 28, 878]);
        let unknown = Filters {
            genres: Some(vec![28, 999]),
            ..Filters::default()
        };
        assert_eq!(
            FilterSpec::from_filters_with_metadata(Some(&unknown), Some(&map))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn empty_genres_means_no_constraint_and_csv_only_accepts_it() {
        let filters = Filters {
            genres: Some(Vec::new()),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters(Some(&filters)).unwrap();
        assert!(spec.genres.is_empty());
        assert!(!spec.has_metadata_constraint());
        assert!(spec.matches(&film("Any", None)));
    }

    #[test]
    fn csv_only_constructor_rejects_runtime_and_genre_filters() {
        let runtime = Filters {
            runtime_from: Some(90),
            ..Filters::default()
        };
        assert_eq!(
            FilterSpec::from_filters(Some(&runtime)).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        let genres = Filters {
            genres: Some(vec![28]),
            ..Filters::default()
        };
        assert_eq!(
            FilterSpec::from_filters(Some(&genres)).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        let title_only = Filters {
            title_contains: Some("Matrix".to_owned()),
            ..Filters::default()
        };
        assert!(FilterSpec::from_filters(Some(&title_only)).is_ok());
    }

    #[test]
    fn metadata_aware_constructor_requires_non_empty_metadata_for_metadata_filters() {
        let runtime = Filters {
            runtime_from: Some(90),
            ..Filters::default()
        };
        let genres = Filters {
            genres: Some(vec![28]),
            ..Filters::default()
        };
        let empty = MetadataMap::new();
        let present = metadata_map();
        for filters in [&runtime, &genres] {
            assert_eq!(
                FilterSpec::from_filters_with_metadata(Some(filters), None)
                    .unwrap_err()
                    .code(),
                "INVALID_OPTIONS"
            );
            assert_eq!(
                FilterSpec::from_filters_with_metadata(Some(filters), Some(&empty))
                    .unwrap_err()
                    .code(),
                "INVALID_OPTIONS"
            );
            assert!(FilterSpec::from_filters_with_metadata(Some(filters), Some(&present)).is_ok());
        }
        let csv_only = Filters {
            year_from: Some(1990),
            ..Filters::default()
        };
        assert!(FilterSpec::from_filters_with_metadata(Some(&csv_only), None).is_ok());
    }

    #[test]
    fn runtime_filter_is_inclusive_and_excludes_missing_metadata() {
        let map = metadata_map();
        let filters = Filters {
            runtime_from: Some(90),
            runtime_to: Some(120),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters_with_metadata(Some(&filters), Some(&map)).unwrap();
        let candidate = film("Runtime", Some(2000));
        assert!(spec.matches_with_metadata(&candidate, Some(&meta(Some(90), Vec::new()))));
        assert!(spec.matches_with_metadata(&candidate, Some(&meta(Some(120), Vec::new()))));
        assert!(!spec.matches_with_metadata(&candidate, Some(&meta(Some(89), Vec::new()))));
        assert!(!spec.matches_with_metadata(&candidate, Some(&meta(Some(121), Vec::new()))));
        assert!(!spec.matches_with_metadata(&candidate, Some(&meta(None, Vec::new()))));
        assert!(!spec.matches_with_metadata(&candidate, None));
    }

    #[test]
    fn genre_filter_ors_within_selection_and_ands_with_other_categories() {
        let map = metadata_map();
        let filters = Filters {
            year_from: Some(1990),
            year_to: Some(1999),
            runtime_from: Some(100),
            runtime_to: Some(150),
            genres: Some(vec![28, 878]),
            title_contains: Some("Genre".to_owned()),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters_with_metadata(Some(&filters), Some(&map)).unwrap();
        let candidate = film("Genre", Some(1999));
        let action = meta(Some(120), vec![genre(28, "Action")]);
        let science_fiction = meta(Some(120), vec![genre(878, "Science Fiction")]);
        let comedy = meta(Some(120), vec![genre(35, "Comedy")]);
        assert!(spec.matches_with_metadata(&candidate, Some(&action)));
        assert!(spec.matches_with_metadata(&candidate, Some(&science_fiction)));
        assert!(!spec.matches_with_metadata(&candidate, Some(&comedy)));
        assert!(!spec.matches_with_metadata(&candidate, Some(&meta(Some(120), Vec::new()))));
        assert!(!spec.matches_with_metadata(&candidate, None));
        assert!(!spec.matches_with_metadata(&film("Genre", Some(2001)), Some(&action)));
        let wrong_runtime = meta(Some(90), vec![genre(28, "Action")]);
        assert!(!spec.matches_with_metadata(&candidate, Some(&wrong_runtime)));
        let wrong_title = film("Other", Some(1999));
        assert!(!spec.matches_with_metadata(&wrong_title, Some(&action)));
    }

    #[test]
    fn missing_metadata_is_excluded_only_when_a_metadata_constraint_is_active() {
        let candidate = film("No Meta", Some(2000));
        let no_constraints = FilterSpec::from_filters_with_metadata(None, None).unwrap();
        assert!(no_constraints.matches_with_metadata(&candidate, None));

        let year_only = Filters {
            year_from: Some(1990),
            ..Filters::default()
        };
        let spec = FilterSpec::from_filters_with_metadata(Some(&year_only), None).unwrap();
        assert!(spec.matches_with_metadata(&candidate, None));
        assert!(spec.matches(&candidate));

        let genre_only = Filters {
            genres: Some(vec![28]),
            ..Filters::default()
        };
        let map = metadata_map();
        let spec = FilterSpec::from_filters_with_metadata(Some(&genre_only), Some(&map)).unwrap();
        assert!(!spec.matches_with_metadata(&candidate, None));
        assert!(!spec.matches_with_metadata(&candidate, Some(&meta(None, Vec::new()))));
        assert!(
            spec.matches_with_metadata(&candidate, Some(&meta(None, vec![genre(28, "Action")])))
        );
    }
}
