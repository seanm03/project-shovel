use std::fs;

use serde::Deserialize;
use toolboxd_core::film_key::normalize_title;
use toolboxd_core::{Film, FilmKey, FilmMetadata, FilterSpec, GenreRef};

#[derive(Deserialize)]
struct ParityFixture {
    cases: Vec<ParityCase>,
}

#[derive(Deserialize)]
struct ParityCase {
    name: String,
    #[serde(default)]
    filters: FilterValues,
    #[serde(default = "default_true")]
    apply_metadata_constraints: bool,
    film: FilmValues,
    metadata: Option<MetadataValues>,
    expected: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize, Default)]
struct FilterValues {
    #[serde(default)]
    year_from: Option<u16>,
    #[serde(default)]
    year_to: Option<u16>,
    #[serde(default)]
    require_known_year: bool,
    #[serde(default)]
    runtime_from: Option<u16>,
    #[serde(default)]
    runtime_to: Option<u16>,
    #[serde(default)]
    genres: Vec<u16>,
}

#[derive(Deserialize)]
struct FilmValues {
    year: Option<u16>,
}

#[derive(Deserialize)]
struct MetadataValues {
    runtime_minutes: Option<u16>,
    #[serde(default)]
    genres: Vec<u16>,
}

fn fixture_path() -> String {
    format!(
        "{}/tests/fixtures/group_metadata_filter_parity.json",
        env!("CARGO_MANIFEST_DIR")
    )
}

fn load_fixture() -> ParityFixture {
    let raw = fs::read_to_string(fixture_path()).expect("group filter parity fixture exists");
    serde_json::from_str(&raw).expect("fixture is valid JSON")
}

/// Mirrors `parseMetadataFilters` in `web/src/lib/metadata/filters.ts`: an
/// active known-year requirement is expressed as the full valid year range.
fn build_spec(case: &ParityCase) -> FilterSpec {
    let values = &case.filters;
    let (year_from, year_to) = if values.require_known_year {
        (values.year_from.or(Some(0)), values.year_to.or(Some(9999)))
    } else {
        (values.year_from, values.year_to)
    };
    let (runtime_from, runtime_to) = if case.apply_metadata_constraints {
        (values.runtime_from, values.runtime_to)
    } else {
        (None, None)
    };
    let genres = if case.apply_metadata_constraints {
        values.genres.clone()
    } else {
        Vec::new()
    };
    FilterSpec {
        year_from,
        year_to,
        decades: Vec::new(),
        runtime_from,
        runtime_to,
        genres,
    }
}

fn build_film(year: Option<u16>) -> Film {
    let title = "Parity Film";
    Film {
        title: title.to_owned(),
        year,
        letterboxd_uri: None,
        key: FilmKey::new(None, title, year),
        normalized_title: normalize_title(title),
    }
}

fn build_metadata(values: &MetadataValues) -> FilmMetadata {
    FilmMetadata {
        tmdb_id: 1,
        runtime_minutes: values.runtime_minutes,
        genres: values
            .genres
            .iter()
            .map(|id| GenreRef {
                id: *id,
                name: format!("Genre {id}"),
            })
            .collect(),
        ..FilmMetadata::default()
    }
}

#[test]
fn group_metadata_filter_fixture_matches_core_predicate() {
    let fixture = load_fixture();
    assert!(
        fixture.cases.len() >= 20,
        "parity fixture should cover the filter matrix"
    );
    for case in &fixture.cases {
        let spec = build_spec(case);
        let film = build_film(case.film.year);
        let metadata = case.metadata.as_ref().map(build_metadata);
        let actual = spec.matches_with_metadata(&film, metadata.as_ref());
        assert_eq!(
            actual, case.expected,
            "core predicate disagreed with fixture case: {}",
            case.name
        );
    }
}
