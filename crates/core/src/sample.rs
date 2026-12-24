//! Uniform sampling without replacement over eligible films.

use rand::SeedableRng;
use rand::seq::index::sample;
use rand_chacha::ChaCha12Rng;

use crate::csv_parse::{Film, ParsedWatchlist};
use crate::error::CoreError;
use crate::filters::FilterSpec;
use crate::limits::{DEFAULT_SAMPLE_COUNT, MAX_OPTIONS_BYTES, MAX_SAMPLE_COUNT};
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

pub fn count_eligible(
    parsed: &ParsedWatchlist,
    filters: Option<&Filters>,
) -> Result<usize, CoreError> {
    let filters = FilterSpec::from_filters(filters)?;
    Ok(parsed
        .films
        .iter()
        .filter(|film| filters.matches(film))
        .count())
}

pub fn pick_random(
    parsed: &ParsedWatchlist,
    options: &RandomRequestOptions,
    seed_source: &dyn SeedSource,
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

    let filters = FilterSpec::from_filters(options.filters.as_ref())?;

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
        .filter(|film| filters.matches(film))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_parse::parse_watchlist;
    use crate::seed::SeedError;

    struct FixedSeed(u64);

    impl SeedSource for FixedSeed {
        fn next_seed(&self) -> Result<u64, SeedError> {
            Ok(self.0)
        }
    }

    const VALID_SMALL: &[u8] = include_bytes!("../../../fixtures/csv/valid_small.csv");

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
        let empty = Filters {
            title_contains: Some("zzzz-no-match".to_owned()),
            ..Filters::default()
        };
        assert_eq!(count_eligible(&parsed, Some(&empty)).unwrap(), 0);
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
}
