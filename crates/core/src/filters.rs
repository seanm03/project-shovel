//! Validated filters with AND semantics across categories.

use crate::csv_parse::Film;
use crate::error::CoreError;
use crate::film_key::normalize_title;
use crate::model::Filters;

const MAX_TITLE_FILTER_CHARS: usize = 100;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FilterSpec {
    pub year_from: Option<u16>,
    pub year_to: Option<u16>,
    pub decades: Vec<u16>,
    pub title_contains: Option<String>,
}

impl FilterSpec {
    pub fn from_filters(filters: Option<&Filters>) -> Result<Self, CoreError> {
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
        if let (Some(from), Some(to)) = (year_from, year_to) {
            if from > to {
                return Err(CoreError::InvalidOptions(
                    "year_from must not be greater than year_to".to_owned(),
                ));
            }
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
        Ok(Self {
            year_from,
            year_to,
            decades,
            title_contains,
        })
    }

    pub fn has_year_constraint(&self) -> bool {
        self.year_from.is_some() || self.year_to.is_some() || !self.decades.is_empty()
    }

    pub fn matches(&self, film: &Film) -> bool {
        if self.has_year_constraint() {
            let Some(year) = film.year else {
                return false;
            };
            if let Some(from) = self.year_from {
                if year < from {
                    return false;
                }
            }
            if let Some(to) = self.year_to {
                if year > to {
                    return false;
                }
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
        if let Some(needle) = &self.title_contains {
            if !film.normalized_title.contains(needle) {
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

    fn film(title: &str, year: Option<u16>) -> Film {
        Film {
            title: title.to_owned(),
            year,
            letterboxd_uri: None,
            key: FilmKey::new(None, title, year),
            normalized_title: normalize_title(title),
        }
    }

    #[test]
    fn year_range_and_decade_and_title_are_anded() {
        let filters = Filters {
            year_from: Some(1990),
            year_to: Some(1999),
            decades: Some(vec![1990]),
            title_contains: Some("Matrix".to_owned()),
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
}
