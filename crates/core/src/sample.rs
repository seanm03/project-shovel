//! Uniform sampling without replacement over eligible films.

use rand::SeedableRng;
use rand::seq::index::sample;
use rand_chacha::ChaCha12Rng;

use crate::csv_parse::{Film, ParsedWatchlist};
use crate::error::CoreError;
use crate::filters::FilterSpec;
use crate::limits::{DEFAULT_SAMPLE_COUNT, MAX_OPTIONS_BYTES, MAX_SAMPLE_COUNT};
use crate::metadata::{FilmMetadata, MetadataMap};
use crate::model::{Filters, RandomPickerOutput, RandomRequestOptions, ResultFilm};
use crate::seed::{SeedSource, format_seed, parse_seed};

pub fn parse_random_options_json(options_json: &str) -> Result<RandomRequestOptions, CoreError> {
    if options_json.len() > MAX_OPTIONS_BYTES {
        return Err(CoreError::InvalidOptions(
            "options payload is too large".to_owned(),
        ));
    }
    let trimmed = options_json.trim();
    if trimmed.is_empty() {
        return Ok(RandomRequestOptions::default());
    }
    serde_json::from_str(trimmed)
        .map_err(|_| CoreError::InvalidOptions("options could not be parsed".to_owned()))
}

/// CSV-only eligible count. Runtime and genre filters are rejected with
/// `INVALID_OPTIONS` because no metadata map is available.
pub fn count_eligible(
    parsed: &ParsedWatchlist,
    filters: Option<&Filters>,
) -> Result<usize, CoreError> {
    count_eligible_with_metadata(parsed, filters, None)
}

/// Eligible count with an optional metadata map. Runtime and genre filters are
/// accepted only when a non-empty metadata map is provided; films without a
/// matching metadata entry are excluded while such a constraint is active.
pub fn count_eligible_with_metadata(
    parsed: &ParsedWatchlist,
    filters: Option<&Filters>,
    metadata: Option<&MetadataMap>,
) -> Result<usize, CoreError> {
    let filters = FilterSpec::from_filters_with_metadata(filters, metadata)?;
    Ok(parsed
        .films
        .iter()
        .filter(|film| {
            let film_metadata = metadata_for_film(metadata, film);
            filters.matches_with_metadata(film, film_metadata)
        })
        .count())
}

/// CSV-only uniform sampling without replacement over eligible films.
pub fn pick_random(
    parsed: &ParsedWatchlist,
    options: &RandomRequestOptions,
    seed_source: &dyn SeedSource,
) -> Result<RandomPickerOutput, CoreError> {
    pick_random_with_metadata(parsed, options, seed_source, None)
}

/// Metadata-aware uniform sampling without replacement over eligible films.
///
/// Eligible ordering by `dedupe_key` and the seeded `ChaCha12Rng` draw are
/// unchanged by metadata. Sampled films get `metadata` attached only when the
/// map has an entry for their dedupe key.
pub fn pick_random_with_metadata(
    parsed: &ParsedWatchlist,
    options: &RandomRequestOptions,
    seed_source: &dyn SeedSource,
    metadata: Option<&MetadataMap>,
) -> Result<RandomPickerOutput, CoreError> {
    let sample_count = options
        .sample_count
        .map(|v| v as usize)
        .unwrap_or(DEFAULT_SAMPLE_COUNT);
    if sample_count == 0 || sample_count > MAX_SAMPLE_COUNT {
        return Err(CoreError::InvalidOptions(format!(
            "sample_count must be between 1 and {MAX_SAMPLE_COUNT}"
        )));
    }

    let filters = FilterSpec::from_filters_with_metadata(options.filters.as_ref(), metadata)?;

    let seed = match parse_seed(options.seed.as_deref())? {
        Some(seed) => seed,
        None => seed_source
            .next_seed()
            .map_err(|_| CoreError::InternalError("seed generation failed".to_owned()))?,
    };

    if parsed.films.is_empty() {
        return Err(CoreError::NoValidFilms);
    }

    let mut eligible: Vec<&Film> = parsed
        .films
        .iter()
        .filter(|film| {
            let film_metadata = metadata_for_film(metadata, film);
            filters.matches_with_metadata(film, film_metadata)
        })
        .collect();
    if sample_count > eligible.len() {
        return Err(CoreError::InsufficientEligibleFilms {
            eligible: eligible.len(),
            requested: sample_count,
        });
    }

    eligible.sort_by(|a, b| a.key.dedupe_key.cmp(&b.key.dedupe_key));

    let mut rng = ChaCha12Rng::seed_from_u64(seed);
    let indices = sample(&mut rng, eligible.len(), sample_count);
    let results: Vec<ResultFilm> = indices
        .into_vec()
        .into_iter()
        .map(|index| {
            let film = eligible[index];
            ResultFilm {
                title: film.title.clone(),
                year: film.year,
                letterboxd_uri: film.letterboxd_uri.clone(),
                key: film.key.dedupe_key.clone(),
                metadata: metadata_for_film(metadata, film).cloned(),
            }
        })
        .collect();

    Ok(RandomPickerOutput {
        seed: format_seed(seed),
        sample_count,
        eligible_count: eligible.len(),
        watchlist: parsed.stats.clone(),
        results,
    })
}

fn metadata_for_film<'a>(
    metadata: Option<&'a MetadataMap>,
    film: &Film,
) -> Option<&'a FilmMetadata> {
    metadata.and_then(|map| map.get(&film.key.dedupe_key))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_parse::parse_watchlist;
    use crate::metadata::GenreRef;
    use crate::seed::SeedError;

    struct FixedSeed(u64);

    impl SeedSource for FixedSeed {
        fn next_seed(&self) -> Result<u64, SeedError> {
            Ok(self.0)
        }
    }

    const VALID_SMALL: &[u8] = include_bytes!("../../../fixtures/csv/valid_small.csv");

    fn genre(id: u16, name: &str) -> GenreRef {
        GenreRef {
            id,
            name: name.to_owned(),
        }
    }

    fn film_meta(tmdb_id: u64, runtime: Option<u16>, genres: Vec<GenreRef>) -> FilmMetadata {
        FilmMetadata {
            tmdb_id,
            runtime_minutes: runtime,
            genres,
            ..FilmMetadata::default()
        }
    }

    fn metadata_map() -> MetadataMap {
        MetadataMap::from([
            (
                "boxd:aa01".to_owned(),
                film_meta(101, Some(120), vec![genre(28, "Action")]),
            ),
            (
                "boxd:bb02".to_owned(),
                film_meta(102, Some(95), vec![genre(35, "Comedy")]),
            ),
            (
                "boxd:dd04".to_owned(),
                film_meta(103, Some(140), vec![genre(18, "Drama")]),
            ),
            (
                "unknown:key".to_owned(),
                film_meta(999, Some(60), vec![genre(27, "Horror")]),
            ),
        ])
    }

    #[test]
    fn seeded_results_are_reproducible() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let options = RandomRequestOptions {
            sample_count: Some(3),
            seed: Some("123456789".to_owned()),
            filters: None,
        };
        let a = pick_random(&parsed, &options, &FixedSeed(1)).unwrap();
        let b = pick_random(&parsed, &options, &FixedSeed(1)).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.results.len(), 3);
        assert_eq!(a.seed, "123456789");
    }

    #[test]
    fn generated_seed_is_returned() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let options = RandomRequestOptions::default();
        let out = pick_random(&parsed, &options, &FixedSeed(777)).unwrap();
        assert_eq!(out.seed, "777");
        assert_eq!(out.sample_count, 1);
        assert_eq!(out.results.len(), 1);
    }

    #[test]
    fn rejects_out_of_range_sample_count() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let zero = RandomRequestOptions {
            sample_count: Some(0),
            ..RandomRequestOptions::default()
        };
        assert_eq!(
            pick_random(&parsed, &zero, &FixedSeed(1))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        let too_many = RandomRequestOptions {
            sample_count: Some(11),
            ..RandomRequestOptions::default()
        };
        assert_eq!(
            pick_random(&parsed, &too_many, &FixedSeed(1))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn insufficient_eligible_films() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let options = RandomRequestOptions {
            sample_count: Some(10),
            ..RandomRequestOptions::default()
        };
        let err = pick_random(&parsed, &options, &FixedSeed(1)).unwrap_err();
        assert_eq!(err.code(), "INSUFFICIENT_ELIGIBLE_FILMS");
        assert_eq!(err.http_status(), 422);
    }

    #[test]
    fn empty_watchlist_has_no_valid_films() {
        let parsed = parse_watchlist(b"Date,Name,Year,Letterboxd URI\n", "watchlist.csv").unwrap();
        let err =
            pick_random(&parsed, &RandomRequestOptions::default(), &FixedSeed(1)).unwrap_err();
        assert_eq!(err.code(), "NO_VALID_FILMS");
    }

    #[test]
    fn options_json_size_limit() {
        let big = " ".repeat(MAX_OPTIONS_BYTES + 1);
        assert_eq!(
            parse_random_options_json(&big).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        assert!(parse_random_options_json("").is_ok());
        assert!(parse_random_options_json("{\"sample_count\":2}").is_ok());
    }

    #[test]
    fn golden_fixed_seed_ordering() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let options = RandomRequestOptions {
            sample_count: Some(3),
            seed: Some("123456789".to_owned()),
            filters: None,
        };
        let output = pick_random(&parsed, &options, &FixedSeed(1)).unwrap();
        let titles: Vec<&str> = output.results.iter().map(|r| r.title.as_str()).collect();
        assert_eq!(titles, vec!["First Light", "Fourth Estate", "Second Wind"]);
    }

    #[test]
    fn count_eligible_applies_filters_and_validates() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        assert_eq!(count_eligible(&parsed, None).unwrap(), 5);
        let filters = Filters {
            year_from: Some(2003),
            year_to: Some(2004),
            ..Filters::default()
        };
        assert_eq!(count_eligible(&parsed, Some(&filters)).unwrap(), 2);
        let removed_title_filter = Filters {
            title_contains: Some("zzzz-no-match".to_owned()),
            ..Filters::default()
        };
        assert_eq!(
            count_eligible(&parsed, Some(&removed_title_filter))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        let invalid = Filters {
            year_from: Some(2004),
            year_to: Some(2000),
            ..Filters::default()
        };
        assert_eq!(
            count_eligible(&parsed, Some(&invalid)).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn filters_apply_before_sampling() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let options = RandomRequestOptions {
            sample_count: Some(1),
            seed: Some("9".to_owned()),
            filters: Some(crate::model::Filters {
                decades: Some(vec![1990]),
                ..Default::default()
            }),
        };
        let out = pick_random(&parsed, &options, &FixedSeed(1)).unwrap();
        assert_eq!(out.eligible_count, 1);
        assert_eq!(out.results[0].title, "Fifth Element");
    }

    #[test]
    fn result_film_serde_omits_absent_metadata_and_reads_legacy_json() {
        let legacy: ResultFilm =
            serde_json::from_str(r#"{"title":"Legacy","year":1999,"letterboxd_uri":null}"#)
                .unwrap();
        assert_eq!(legacy.metadata, None);
        let legacy_json = serde_json::to_value(&legacy).unwrap();
        assert!(legacy_json.get("metadata").is_none());

        let enriched = ResultFilm {
            title: "With Metadata".to_owned(),
            year: Some(2000),
            letterboxd_uri: Some("https://boxd.it/aa01".to_owned()),
            key: "boxd:aa01".to_owned(),
            metadata: Some(film_meta(101, Some(100), vec![genre(28, "Action")])),
        };
        let value = serde_json::to_value(&enriched).unwrap();
        assert_eq!(value["metadata"]["tmdb_id"], 101);
        assert_eq!(value["metadata"]["runtime_minutes"], 100);
        assert_eq!(value["metadata"]["genres"][0]["id"], 28);
        let round_trip: ResultFilm = serde_json::from_value(value).unwrap();
        assert_eq!(round_trip, enriched);
    }

    #[test]
    fn output_without_metadata_keeps_legacy_json_shape() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let options = RandomRequestOptions {
            sample_count: Some(1),
            seed: Some("1".to_owned()),
            filters: None,
        };
        let output = pick_random(&parsed, &options, &FixedSeed(1)).unwrap();
        let text = serde_json::to_string(&output).unwrap();
        assert!(!text.contains("metadata"));
        assert!(output.results[0].key.starts_with("boxd:"));
        assert!(text.contains(r#""key":"boxd:"#));
    }

    #[test]
    fn count_eligible_with_metadata_applies_runtime_and_genre_filters() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let map = metadata_map();
        let runtime = Filters {
            runtime_from: Some(90),
            runtime_to: Some(140),
            ..Filters::default()
        };
        assert_eq!(
            count_eligible_with_metadata(&parsed, Some(&runtime), Some(&map)).unwrap(),
            3
        );
        let genres = Filters {
            genres: Some(vec![28, 18]),
            ..Filters::default()
        };
        assert_eq!(
            count_eligible_with_metadata(&parsed, Some(&genres), Some(&map)).unwrap(),
            2
        );
        let unknown_only = Filters {
            genres: Some(vec![27]),
            ..Filters::default()
        };
        assert_eq!(
            count_eligible_with_metadata(&parsed, Some(&unknown_only), Some(&map)).unwrap(),
            0
        );
        assert_eq!(
            count_eligible_with_metadata(&parsed, Some(&runtime), None)
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            count_eligible(&parsed, Some(&runtime)).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn metadata_map_does_not_change_sampling_order_without_metadata_filters() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let map = metadata_map();
        let options = RandomRequestOptions {
            sample_count: Some(3),
            seed: Some("123456789".to_owned()),
            filters: None,
        };
        let baseline = pick_random(&parsed, &options, &FixedSeed(1)).unwrap();
        let enriched =
            pick_random_with_metadata(&parsed, &options, &FixedSeed(1), Some(&map)).unwrap();
        let baseline_titles: Vec<&str> = baseline
            .results
            .iter()
            .map(|result| result.title.as_str())
            .collect();
        let enriched_titles: Vec<&str> = enriched
            .results
            .iter()
            .map(|result| result.title.as_str())
            .collect();
        assert_eq!(enriched_titles, baseline_titles);
        assert_eq!(
            enriched_titles,
            vec!["First Light", "Fourth Estate", "Second Wind"]
        );
        assert!(
            baseline
                .results
                .iter()
                .all(|result| result.metadata.is_none())
        );
        assert_eq!(enriched.eligible_count, baseline.eligible_count);
        assert!(
            enriched
                .results
                .iter()
                .all(|result| result.metadata.is_some())
        );
    }

    #[test]
    fn metadata_attaches_only_to_sampled_films_with_map_entries() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let map = metadata_map();
        let options = RandomRequestOptions {
            sample_count: Some(5),
            seed: Some("42".to_owned()),
            filters: None,
        };
        let output =
            pick_random_with_metadata(&parsed, &options, &FixedSeed(1), Some(&map)).unwrap();
        assert_eq!(output.results.len(), 5);
        let by_title = |title: &str| {
            output
                .results
                .iter()
                .find(|result| result.title == title)
                .unwrap()
        };
        assert_eq!(
            by_title("First Light").metadata.as_ref().unwrap().tmdb_id,
            101
        );
        assert_eq!(
            by_title("Second Wind").metadata.as_ref().unwrap().tmdb_id,
            102
        );
        assert_eq!(
            by_title("Fourth Estate").metadata.as_ref().unwrap().tmdb_id,
            103
        );
        assert!(by_title("Third Coast").metadata.is_none());
        assert!(by_title("Fifth Element").metadata.is_none());
    }

    #[test]
    fn metadata_filters_pick_and_attach_before_sampling() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let map = metadata_map();
        let options = RandomRequestOptions {
            sample_count: Some(2),
            seed: Some("123456789".to_owned()),
            filters: Some(Filters {
                genres: Some(vec![28, 18]),
                ..Filters::default()
            }),
        };
        let output =
            pick_random_with_metadata(&parsed, &options, &FixedSeed(1), Some(&map)).unwrap();
        assert_eq!(output.eligible_count, 2);
        assert_eq!(output.results.len(), 2);
        for result in &output.results {
            assert!(matches!(
                result.title.as_str(),
                "First Light" | "Fourth Estate"
            ));
            assert!(result.metadata.is_some());
            assert!(!result.metadata.as_ref().unwrap().genres.is_empty());
        }
        let csv_only = pick_random(&parsed, &options, &FixedSeed(1)).unwrap_err();
        assert_eq!(csv_only.code(), "INVALID_OPTIONS");
        let empty_map =
            pick_random_with_metadata(&parsed, &options, &FixedSeed(1), Some(&MetadataMap::new()))
                .unwrap_err();
        assert_eq!(empty_map.code(), "INVALID_OPTIONS");
    }

    #[test]
    fn runtime_filter_pick_excludes_missing_metadata_entries() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").unwrap();
        let map = metadata_map();
        let options = RandomRequestOptions {
            sample_count: Some(1),
            seed: Some("7".to_owned()),
            filters: Some(Filters {
                runtime_to: Some(100),
                ..Filters::default()
            }),
        };
        let output =
            pick_random_with_metadata(&parsed, &options, &FixedSeed(1), Some(&map)).unwrap();
        assert_eq!(output.eligible_count, 1);
        assert_eq!(output.results[0].title, "Second Wind");
        assert_eq!(
            output.results[0].metadata.as_ref().unwrap().runtime_minutes,
            Some(95)
        );
    }
}
