//! Shared metadata candidate selection for static Runtime/Genres filtering.
//!
//! Candidate listing applies CSV-native filters only; runtime and genre
//! constraints are rejected because they depend on metadata that has not been
//! fetched yet.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::csv_parse::ParsedWatchlist;
use crate::error::CoreError;
use crate::filters::FilterSpec;
use crate::model::Filters;

/// One watchlist film eligible for metadata enrichment.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MetadataCandidate {
    pub key: String,
    pub title: String,
    pub year: Option<u16>,
}

/// Bounded candidate list returned before metadata-backed filtering.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MetadataCandidateList {
    pub total_candidates: usize,
    pub max_candidates: usize,
    pub films: Vec<MetadataCandidate>,
}

/// Selects metadata candidates using CSV-native filters only.
///
/// Candidates are deduplicated by `FilmKey::dedupe_key` in parsed CSV order.
/// `total_candidates` counts every matching unique film before truncation,
/// while `films` contains at most `max_candidates` entries.
///
/// # Errors
///
/// Returns `CoreError::InvalidOptions` when runtime or genre filters are
/// present or when CSV-native filters are invalid.
pub fn select_metadata_candidates(
    parsed: &ParsedWatchlist,
    filters: Option<&Filters>,
    max_candidates: usize,
) -> Result<MetadataCandidateList, CoreError> {
    if let Some(filters) = filters
        && (filters.runtime_from.is_some()
            || filters.runtime_to.is_some()
            || filters.genres.is_some())
    {
        return Err(CoreError::InvalidOptions(
            "runtime and genre filters are applied after metadata lookup".to_owned(),
        ));
    }
    let spec = FilterSpec::from_filters(filters)?;
    let mut seen: HashSet<&str> = HashSet::new();
    let mut total_candidates = 0usize;
    let mut films: Vec<MetadataCandidate> = Vec::new();
    for film in &parsed.films {
        if !seen.insert(film.key.dedupe_key.as_str()) || !spec.matches(film) {
            continue;
        }
        total_candidates += 1;
        if films.len() < max_candidates {
            films.push(MetadataCandidate {
                key: film.key.dedupe_key.clone(),
                title: film.title.clone(),
                year: film.year,
            });
        }
    }
    Ok(MetadataCandidateList {
        total_candidates,
        max_candidates,
        films,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_parse::{Film, parse_watchlist};
    use crate::film_key::{FilmKey, normalize_title};
    use crate::limits::METADATA_MAX_CANDIDATES;

    const VALID_SMALL: &[u8] = include_bytes!("../../../fixtures/csv/valid_small.csv");

    fn parsed_small() -> ParsedWatchlist {
        parse_watchlist(VALID_SMALL, "watchlist.csv").expect("parse fixture")
    }

    fn film(title: &str, year: Option<u16>, uri: Option<&str>) -> Film {
        Film {
            title: title.to_owned(),
            year,
            letterboxd_uri: uri.map(str::to_owned),
            key: FilmKey::new(uri, title, year),
            normalized_title: normalize_title(title),
        }
    }

    #[test]
    fn candidate_json_shape_and_order_match_contract() {
        assert_eq!(METADATA_MAX_CANDIDATES, 250);
        let parsed = parsed_small();
        let list =
            select_metadata_candidates(&parsed, None, METADATA_MAX_CANDIDATES).expect("candidates");
        assert_eq!(list.total_candidates, 5);
        assert_eq!(list.max_candidates, 250);
        let keys: Vec<&str> = list.films.iter().map(|entry| entry.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "boxd:aa01",
                "boxd:bb02",
                "boxd:cc03",
                "boxd:dd04",
                "boxd:ee05"
            ]
        );
        assert_eq!(
            list.films[0],
            MetadataCandidate {
                key: "boxd:aa01".to_owned(),
                title: "First Light".to_owned(),
                year: Some(2001),
            }
        );

        let value = serde_json::to_value(&list).expect("serialize list");
        assert_eq!(value["total_candidates"], 5);
        assert_eq!(value["max_candidates"], 250);
        assert_eq!(value["films"][0]["key"], "boxd:aa01");
        assert_eq!(value["films"][0]["title"], "First Light");
        assert_eq!(value["films"][0]["year"], 2001);
        assert!(value["films"][0].get("runtime_minutes").is_none());

        let text = serde_json::to_string(&list).expect("serialize text");
        assert!(text.contains(r#""total_candidates":5"#));
        assert!(text.contains(r#""max_candidates":250"#));
        assert!(text.contains(r#""films":[{"key":"boxd:aa01","title":"First Light","year":2001}"#));
        let round_trip: MetadataCandidateList = serde_json::from_str(&text).expect("round trip");
        assert_eq!(round_trip, list);
    }

    #[test]
    fn csv_native_filters_select_matching_candidates() {
        let parsed = parsed_small();

        let year_range = Filters {
            year_from: Some(2001),
            year_to: Some(2004),
            ..Filters::default()
        };
        let list = select_metadata_candidates(&parsed, Some(&year_range), 250).expect("range");
        let keys: Vec<&str> = list.films.iter().map(|entry| entry.key.as_str()).collect();
        assert_eq!(
            keys,
            vec!["boxd:aa01", "boxd:bb02", "boxd:cc03", "boxd:dd04"]
        );
        assert_eq!(list.total_candidates, 4);

        let decade = Filters {
            decades: Some(vec![1990]),
            ..Filters::default()
        };
        let list = select_metadata_candidates(&parsed, Some(&decade), 250).expect("decade");
        let keys: Vec<&str> = list.films.iter().map(|entry| entry.key.as_str()).collect();
        assert_eq!(keys, vec!["boxd:ee05"]);

        let title_contains = Filters {
            title_contains: Some("LIGHT".to_owned()),
            ..Filters::default()
        };
        let list =
            select_metadata_candidates(&parsed, Some(&title_contains), 250).expect("title filter");
        let keys: Vec<&str> = list.films.iter().map(|entry| entry.key.as_str()).collect();
        assert_eq!(keys, vec!["boxd:aa01"]);

        let combined = Filters {
            year_from: Some(2001),
            year_to: Some(2004),
            decades: Some(vec![2000]),
            title_contains: Some("est".to_owned()),
            ..Filters::default()
        };
        let list =
            select_metadata_candidates(&parsed, Some(&combined), 250).expect("combined filters");
        let keys: Vec<&str> = list.films.iter().map(|entry| entry.key.as_str()).collect();
        assert_eq!(keys, vec!["boxd:dd04"]);

        let no_match = Filters {
            title_contains: Some("zzzz-no-match".to_owned()),
            ..Filters::default()
        };
        let list = select_metadata_candidates(&parsed, Some(&no_match), 250).expect("no match");
        assert_eq!(list.total_candidates, 0);
        assert!(list.films.is_empty());
    }

    #[test]
    fn invalid_csv_native_filters_are_rejected() {
        let parsed = parsed_small();
        for filters in [
            Filters {
                year_from: Some(2004),
                year_to: Some(2000),
                ..Filters::default()
            },
            Filters {
                decades: Some(vec![1995]),
                ..Filters::default()
            },
            Filters {
                title_contains: Some("   ".to_owned()),
                ..Filters::default()
            },
        ] {
            let error = select_metadata_candidates(&parsed, Some(&filters), 250)
                .expect_err("invalid filters");
            assert_eq!(error.code(), "INVALID_OPTIONS");
        }
    }

    #[test]
    fn metadata_dependent_filters_are_rejected_like_api_options() {
        let parsed = parsed_small();
        for filters in [
            Filters {
                runtime_from: Some(90),
                ..Filters::default()
            },
            Filters {
                runtime_to: Some(120),
                ..Filters::default()
            },
            Filters {
                genres: Some(vec![28]),
                ..Filters::default()
            },
            // The API rejects any presence of `genres`, including an empty list.
            Filters {
                genres: Some(Vec::new()),
                ..Filters::default()
            },
        ] {
            let error = select_metadata_candidates(&parsed, Some(&filters), 250)
                .expect_err("metadata filters rejected");
            assert_eq!(error.code(), "INVALID_OPTIONS");
            assert_eq!(
                error.message(),
                "Invalid options: runtime and genre filters are applied after metadata lookup"
            );
        }
    }

    #[test]
    fn duplicate_keys_keep_first_occurrence_in_order() {
        let parsed = ParsedWatchlist {
            films: vec![
                film("Second Wind", Some(2002), Some("https://boxd.it/bb02")),
                film("Duplicate Wind", Some(2009), Some("https://boxd.it/bb02")),
                film("First Light", Some(2001), Some("https://boxd.it/aa01")),
            ],
            stats: Default::default(),
        };
        let list = select_metadata_candidates(&parsed, None, 250).expect("dedupe");
        assert_eq!(list.total_candidates, 2);
        assert_eq!(list.films[0].key, "boxd:bb02");
        assert_eq!(list.films[0].title, "Second Wind");
        assert_eq!(list.films[1].key, "boxd:aa01");

        // Dedupe runs before filter matching, matching the API plan loop.
        let year_from_2005 = Filters {
            year_from: Some(2005),
            ..Filters::default()
        };
        let filtered =
            select_metadata_candidates(&parsed, Some(&year_from_2005), 250).expect("filtered");
        assert_eq!(filtered.total_candidates, 0);
        assert!(filtered.films.is_empty());
    }

    #[test]
    fn cap_truncates_films_and_counts_all_candidates() {
        let parsed = parsed_small();
        let capped = select_metadata_candidates(&parsed, None, 2).expect("capped");
        assert_eq!(capped.total_candidates, 5);
        assert_eq!(capped.max_candidates, 2);
        let keys: Vec<&str> = capped
            .films
            .iter()
            .map(|entry| entry.key.as_str())
            .collect();
        assert_eq!(keys, vec!["boxd:aa01", "boxd:bb02"]);

        let zero = select_metadata_candidates(&parsed, None, 0).expect("zero cap");
        assert_eq!(zero.total_candidates, 5);
        assert_eq!(zero.max_candidates, 0);
        assert!(zero.films.is_empty());
    }

    #[test]
    fn missing_years_are_kept_without_year_filters_and_excluded_with_them() {
        let csv = b"Date,Name,Year,Letterboxd URI\n2024-01-05,First Light,2001,https://boxd.it/aa01\n2024-01-06,No Year Film,,https://boxd.it/nn02\n";
        let parsed = parse_watchlist(csv, "watchlist.csv").expect("parse csv");
        let list = select_metadata_candidates(&parsed, None, 250).expect("candidates");
        assert_eq!(list.total_candidates, 2);
        assert_eq!(
            list.films[1],
            MetadataCandidate {
                key: "boxd:nn02".to_owned(),
                title: "No Year Film".to_owned(),
                year: None,
            }
        );

        let year_from = Filters {
            year_from: Some(1900),
            ..Filters::default()
        };
        let filtered =
            select_metadata_candidates(&parsed, Some(&year_from), 250).expect("filtered");
        assert_eq!(filtered.total_candidates, 1);
        assert_eq!(filtered.films[0].key, "boxd:aa01");
    }

    #[test]
    fn empty_watchlist_returns_empty_candidate_list() {
        let parsed = parse_watchlist(b"Date,Name,Year,Letterboxd URI\n", "watchlist.csv")
            .expect("parse header-only csv");
        let list = select_metadata_candidates(&parsed, None, METADATA_MAX_CANDIDATES)
            .expect("empty candidates");
        assert_eq!(
            list,
            MetadataCandidateList {
                total_candidates: 0,
                max_candidates: 250,
                films: Vec::new(),
            }
        );
        let value = serde_json::to_value(&list).expect("serialize");
        assert_eq!(value["total_candidates"], 0);
        assert_eq!(value["max_candidates"], 250);
        assert_eq!(value["films"], serde_json::json!([]));
    }

    #[test]
    fn selection_matches_api_plan_filters_mode_candidates() {
        let parsed = parsed_small();
        let year_range = Filters {
            year_from: Some(2001),
            year_to: Some(2004),
            ..Filters::default()
        };
        let list = select_metadata_candidates(&parsed, Some(&year_range), 250)
            .expect("year range candidates");
        assert_eq!(list.total_candidates, 4);
        let keys: Vec<&str> = list.films.iter().map(|entry| entry.key.as_str()).collect();
        assert_eq!(
            keys,
            vec!["boxd:aa01", "boxd:bb02", "boxd:cc03", "boxd:dd04"]
        );

        // The API pages these same candidates with batch size 2; the first
        // page is the first slice of this capped selection.
        let first_page =
            select_metadata_candidates(&parsed, Some(&year_range), 2).expect("first page");
        assert_eq!(first_page.total_candidates, 4);
        let page_keys: Vec<&str> = first_page
            .films
            .iter()
            .map(|entry| entry.key.as_str())
            .collect();
        assert_eq!(page_keys, vec!["boxd:aa01", "boxd:bb02"]);
    }
}
