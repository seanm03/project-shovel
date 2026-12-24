#![no_main]

use libfuzzer_sys::fuzz_target;
use toolboxd_core::film_key::{
    FilmKey, fallback_key, is_strict_watchlist_uri, normalize_title, parse_uri_key,
};

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    let normalized = normalize_title(text);
    assert_eq!(normalize_title(&normalized), normalized);
    let year = Some(2000u16);
    let fallback = fallback_key(text, year);
    assert_eq!(fallback_key(&normalized, year), fallback);
    if let Some(value) = &fallback {
        assert!(!value.is_empty());
    }

    let uri_key = parse_uri_key(text);
    let _ = is_strict_watchlist_uri(text);
    let with_uri_a = FilmKey::new(Some(text), text, year);
    let with_uri_b = FilmKey::new(Some(text), text, year);
    assert_eq!(with_uri_a, with_uri_b);
    let without_uri = FilmKey::new(None, text, year);
    assert!(without_uri.uri_key.is_none());
    assert_eq!(without_uri.fallback_key, fallback);

    match uri_key {
        Some(key) => {
            let rendered = key.to_key_string();
            assert!(rendered.starts_with("boxd:") || rendered.starts_with("film:"));
            assert!(with_uri_a.uri_key.is_some());
        }
        None => assert!(with_uri_a.uri_key.is_none()),
    }
});
