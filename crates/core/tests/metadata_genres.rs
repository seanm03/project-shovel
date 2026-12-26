use std::fs;

use toolboxd_core::{CANONICAL_MOVIE_GENRES, GenreRef, canonical_genre_name, canonical_genres};

fn fixture_path() -> String {
    format!(
        "{}/tests/fixtures/tmdb_movie_genres.json",
        env!("CARGO_MANIFEST_DIR")
    )
}

#[test]
fn canonical_genre_fixture_matches_compiled_list() {
    let raw = fs::read_to_string(fixture_path()).expect("genre parity fixture exists");
    let fixture: Vec<GenreRef> = serde_json::from_str(&raw).expect("fixture is valid JSON");
    let compiled = canonical_genres();
    assert_eq!(fixture, compiled);
    assert_eq!(fixture.len(), 19);

    let constant_entries: Vec<GenreRef> = CANONICAL_MOVIE_GENRES
        .iter()
        .map(|entry| GenreRef {
            id: entry.id,
            name: entry.name.to_owned(),
        })
        .collect();
    assert_eq!(fixture, constant_entries);

    for genre in &fixture {
        assert_eq!(canonical_genre_name(genre.id), Some(genre.name.as_str()));
    }
}

#[test]
fn canonical_genre_fixture_has_unique_sorted_ids_and_names() {
    let raw = fs::read_to_string(fixture_path()).expect("genre parity fixture exists");
    let fixture: Vec<GenreRef> = serde_json::from_str(&raw).expect("fixture is valid JSON");

    let mut ids: Vec<u16> = fixture.iter().map(|genre| genre.id).collect();
    let id_count = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), id_count);

    let mut names: Vec<&str> = fixture.iter().map(|genre| genre.name.as_str()).collect();
    let name_count = names.len();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), name_count);

    assert_eq!(
        ids,
        vec![
            12, 14, 16, 18, 27, 28, 35, 36, 37, 53, 80, 99, 878, 9648, 10402, 10749, 10751, 10752,
            10770
        ]
    );
}
