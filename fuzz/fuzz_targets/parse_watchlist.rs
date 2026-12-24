#![no_main]

use libfuzzer_sys::fuzz_target;
use toolboxd_core::limits::MAX_ROWS_PER_FILE;
use toolboxd_core::parse_watchlist;

fuzz_target!(|data: &[u8]| {
    let Ok(parsed) = parse_watchlist(data, "watchlist.csv") else {
        return;
    };
    let stats = &parsed.stats;
    assert!(stats.row_count <= MAX_ROWS_PER_FILE);
    assert_eq!(parsed.films.len(), stats.unique_film_count);
    assert!(stats.valid_row_count <= stats.row_count);
    assert!(stats.duplicates_removed <= stats.valid_row_count);
    if let (Some(min), Some(max)) = (stats.year_min, stats.year_max) {
        assert!(min <= max);
    }
    for film in &parsed.films {
        assert!(!film.title.is_empty());
    }
});
