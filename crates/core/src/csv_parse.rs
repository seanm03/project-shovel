//! Tolerant CSV parsing, validation, wrong-file rejection, and renamed-file
//! verification.

use std::collections::HashMap;

use csv::ReaderBuilder;

use crate::error::CoreError;
use crate::film_key::{
    FilmKey, fallback_key, is_strict_watchlist_uri, normalize_title, parse_uri_key,
};
use crate::limits::{
    MAX_COLUMNS, MAX_DISPLAY_FILENAME_CHARS, MAX_FIELD_BYTES, MAX_FILE_BYTES, MAX_ROWS_PER_FILE,
};
use crate::model::WatchlistStats;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Film {
    pub title: String,
    pub year: Option<u16>,
    pub letterboxd_uri: Option<String>,
    pub key: FilmKey,
    pub normalized_title: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedWatchlist {
    pub films: Vec<Film>,
    pub stats: WatchlistStats,
}

const KNOWN_WRONG_COLUMNS: [&str; 12] = [
    "rating",
    "rewatch",
    "rewatched",
    "tags",
    "watched date",
    "review",
    "content",
    "comment",
    "position",
    "also known as",
    "tmdb id",
    "imdb id",
];

fn basename(hint: &str) -> String {
    let normalized = hint.trim().replace('\\', "/");
    normalized
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim()
        .to_owned()
}

fn cap_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

fn is_known_wrong_filename(hint: &str) -> Option<&'static str> {
    let normalized = hint.trim().replace('\\', "/").to_ascii_lowercase();
    if normalized.starts_with("deleted/") || normalized.contains("/deleted/") {
        return Some("deleted/*.csv");
    }
    if normalized.starts_with("orphaned/") || normalized.contains("/orphaned/") {
        return Some("orphaned/*.csv");
    }
    let base = normalized.rsplit('/').next().unwrap_or("");
    match base {
        "watched.csv" => Some("watched.csv"),
        "ratings.csv" => Some("ratings.csv"),
        "diary.csv" => Some("diary.csv"),
        "reviews.csv" => Some("reviews.csv"),
        "comments.csv" => Some("comments.csv"),
        "profile.csv" => Some("profile.csv"),
        "films.csv" if normalized.ends_with("likes/films.csv") => Some("likes/films.csv"),
        "lists.csv" if normalized.ends_with("likes/lists.csv") => Some("likes/lists.csv"),
        _ => None,
    }
}

fn has_unterminated_quote(bytes: &[u8]) -> bool {
    let mut in_quotes = false;
    let mut at_field_start = true;
    let mut i = 0;
    while i < bytes.len() {
        let byte = bytes[i];
        if in_quotes {
            if byte == b'"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    i += 2;
                    continue;
                }
                in_quotes = false;
            }
            i += 1;
            continue;
        }
        match byte {
            b',' | b'\n' | b'\r' => at_field_start = true,
            b'"' if at_field_start => {
                in_quotes = true;
                at_field_start = false;
            }
            _ => at_field_start = false,
        }
        i += 1;
    }
    in_quotes
}

fn map_csv_error(err: &csv::Error) -> CoreError {
    match err.kind() {
        csv::ErrorKind::Utf8 { .. } => CoreError::InvalidUtf8,
        csv::ErrorKind::UnequalLengths { .. } => {
            CoreError::MalformedCsv("A row has the wrong number of columns.".to_owned())
        }
        _ => CoreError::MalformedCsv("The file could not be parsed as CSV.".to_owned()),
    }
}

fn parse_year(raw: &str) -> Option<u16> {
    let trimmed = raw.trim();
    if trimmed.len() == 4 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        trimmed.parse::<u16>().ok()
    } else {
        None
    }
}

fn is_strict_year(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.is_empty() || (trimmed.len() == 4 && trimmed.bytes().all(|b| b.is_ascii_digit()))
}

fn is_strict_date(raw: &str) -> bool {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10 {
        return false;
    }
    let digits_ok = bytes.iter().enumerate().all(|(i, b)| {
        (matches!(i, 4 | 7) && *b == b'-') || (!matches!(i, 4 | 7) && b.is_ascii_digit())
    });
    if !digits_ok {
        return false;
    }
    let year = trimmed[0..4].parse::<u32>().unwrap_or(0);
    let month = trimmed[5..7].parse::<u8>().unwrap_or(0);
    let day = trimmed[8..10].parse::<u8>().unwrap_or(0);
    if !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        _ => return false,
    };
    day <= max_day
}

pub fn parse_watchlist(bytes: &[u8], filename_hint: &str) -> Result<ParsedWatchlist, CoreError> {
    let base = basename(filename_hint);
    let base_lower = base.to_ascii_lowercase();
    let filename_display = cap_chars(&base, MAX_DISPLAY_FILENAME_CHARS);

    if let Some(wrong) = is_known_wrong_filename(filename_hint) {
        return Err(CoreError::WrongExportType(format!(
            "This file is {wrong}, not watchlist.csv. Upload watchlist.csv from your Letterboxd export."
        )));
    }
    if !base_lower.ends_with(".csv") {
        return Err(CoreError::WrongExportType(
            "Only .csv watchlist exports are accepted.".to_owned(),
        ));
    }
    if bytes.len() > MAX_FILE_BYTES {
        return Err(CoreError::FileTooLarge {
            limit: MAX_FILE_BYTES,
        });
    }

    let content = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if content.iter().all(|b| b.is_ascii_whitespace()) {
        return Err(CoreError::EmptyWatchlist);
    }
    if has_unterminated_quote(content) {
        return Err(CoreError::MalformedCsv(
            "A quoted field is not closed.".to_owned(),
        ));
    }

    let mut reader = ReaderBuilder::new()
        .has_headers(true)
        .flexible(false)
        .from_reader(content);
    let header = reader
        .byte_headers()
        .map_err(|e| map_csv_error(&e))?
        .clone();
    if header.is_empty() {
        return Err(CoreError::EmptyWatchlist);
    }
    if header.len() > MAX_COLUMNS {
        return Err(CoreError::MalformedCsv("Too many columns.".to_owned()));
    }

    let mut headers: Vec<String> = Vec::with_capacity(header.len());
    for field in header.iter() {
        if field.len() > MAX_FIELD_BYTES {
            return Err(CoreError::FieldTooLong {
                limit: MAX_FIELD_BYTES,
            });
        }
        let text = std::str::from_utf8(field).map_err(|_| CoreError::InvalidUtf8)?;
        let cleaned = text.trim().trim_start_matches('\u{feff}').trim();
        if cleaned.is_empty() {
            return Err(CoreError::InvalidHeader(
                "Header contains an empty column name.".to_owned(),
            ));
        }
        headers.push(cleaned.to_lowercase());
    }

    let mut seen: HashMap<&str, usize> = HashMap::new();
    for name in &headers {
        let count = seen.entry(name.as_str()).or_insert(0);
        *count += 1;
        if *count > 1 {
            return Err(CoreError::InvalidHeader(
                "Header contains a duplicate column name.".to_owned(),
            ));
        }
    }

    if headers
        .iter()
        .any(|h| KNOWN_WRONG_COLUMNS.contains(&h.as_str()))
    {
        return Err(CoreError::WrongExportType(
            "This file has columns from a different export (such as ratings, diary, reviews, or comments), not watchlist.csv.".to_owned(),
        ));
    }

    let name_idx = headers.iter().position(|h| h == "name");
    let year_idx = headers.iter().position(|h| h == "year");
    let uri_idx = headers.iter().position(|h| h == "letterboxd uri");
    let date_idx = headers.iter().position(|h| h == "date");

    let mut missing: Vec<&str> = Vec::new();
    if name_idx.is_none() {
        missing.push("Name");
    }
    if year_idx.is_none() {
        missing.push("Year");
    }
    if uri_idx.is_none() {
        missing.push("Letterboxd URI");
    }
    if !missing.is_empty() {
        return Err(CoreError::MissingColumns(missing.join(", ")));
    }
    let name_idx = name_idx.unwrap_or(0);
    let year_idx = year_idx.unwrap_or(0);
    let uri_idx = uri_idx.unwrap_or(0);

    let mut stats = WatchlistStats {
        filename_display,
        ..WatchlistStats::default()
    };
    let mut films: Vec<Film> = Vec::new();
    let mut index_by_key: HashMap<String, usize> = HashMap::new();
    let mut strict_row_ok = true;
    let mut row_count = 0usize;

    for record_result in reader.byte_records() {
        let record = record_result.map_err(|e| map_csv_error(&e))?;
        row_count += 1;
        if row_count > MAX_ROWS_PER_FILE {
            return Err(CoreError::TooManyRows {
                limit: MAX_ROWS_PER_FILE,
            });
        }
        if record.len() > MAX_COLUMNS {
            return Err(CoreError::MalformedCsv("Too many columns.".to_owned()));
        }
        for field in record.iter() {
            if field.len() > MAX_FIELD_BYTES {
                return Err(CoreError::FieldTooLong {
                    limit: MAX_FIELD_BYTES,
                });
            }
        }
        let mut decoded: Vec<&str> = Vec::with_capacity(record.len());
        for field in record.iter() {
            let text = std::str::from_utf8(field).map_err(|_| CoreError::InvalidUtf8)?;
            decoded.push(text);
        }
        if decoded.len() != headers.len() {
            return Err(CoreError::MalformedCsv(
                "A row has the wrong number of columns.".to_owned(),
            ));
        }
        let field = |idx: usize| decoded.get(idx).copied().unwrap_or("");

        let name = field(name_idx).trim();
        let year_raw = field(year_idx).trim();
        let uri_raw = field(uri_idx).trim();
        let date_raw = date_idx.map(|idx| field(idx).trim()).unwrap_or("");

        let year = parse_year(year_raw);
        if year.is_none() {
            stats.missing_year_rows += 1;
        }
        if name.is_empty() {
            stats.skipped_rows += 1;
            strict_row_ok = false;
            continue;
        }
        if !is_strict_year(year_raw) || !is_strict_date(date_raw) {
            strict_row_ok = false;
        }

        let uri_key = parse_uri_key(uri_raw);
        if uri_key.is_none() {
            stats.invalid_uri_rows += 1;
        }
        if !is_strict_watchlist_uri(uri_raw) {
            strict_row_ok = false;
        }

        let key = FilmKey::new(Some(uri_raw), name, year);
        if key.uri_key.is_none() && fallback_key(name, year).is_none() {
            stats.skipped_rows += 1;
            continue;
        }
        let letterboxd_uri = if key.uri_key.is_some() {
            Some(uri_raw.to_owned())
        } else {
            None
        };
        let film = Film {
            title: name.to_owned(),
            year,
            letterboxd_uri,
            normalized_title: normalize_title(name),
            key,
        };

        stats.valid_row_count += 1;
        if let Some(&existing) = index_by_key.get(&film.key.dedupe_key) {
            stats.duplicates_removed += 1;
            if films[existing].year.is_none() && film.year.is_some() {
                films[existing].year = film.year;
                films[existing].key = FilmKey::new(
                    films[existing].letterboxd_uri.as_deref(),
                    &films[existing].title,
                    film.year,
                );
            }
        } else {
            let idx = films.len();
            index_by_key.insert(film.key.dedupe_key.clone(), idx);
            films.push(film);
        }
    }

    stats.row_count = row_count;
    stats.unique_film_count = films.len();
    for film in &films {
        if let Some(year) = film.year {
            stats.year_min = Some(stats.year_min.map_or(year, |m| m.min(year)));
            stats.year_max = Some(stats.year_max.map_or(year, |m| m.max(year)));
        }
    }

    let is_watchlist_name = base_lower.starts_with("watchlist") && base_lower.ends_with(".csv");
    let requires_confirmation = if is_watchlist_name {
        false
    } else {
        let exact_header = headers.len() == 4 && date_idx.is_some();
        if !exact_header {
            return Err(CoreError::InvalidHeader(
                "Renamed files must contain exactly the columns Date, Name, Year, Letterboxd URI."
                    .to_owned(),
            ));
        }
        if !strict_row_ok || stats.skipped_rows > 0 || stats.invalid_uri_rows > 0 {
            return Err(CoreError::WrongExportType(
                "This file is not named watchlist.csv and failed strict watchlist export verification."
                    .to_owned(),
            ));
        }
        true
    };
    stats.requires_confirmation = requires_confirmation;

    Ok(ParsedWatchlist { films, stats })
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID_SMALL: &[u8] = include_bytes!("../../../fixtures/csv/valid_small.csv");

    #[test]
    fn accepts_valid_small() {
        let parsed = parse_watchlist(VALID_SMALL, "watchlist.csv").expect("valid");
        assert_eq!(parsed.films.len(), 5);
        assert_eq!(parsed.stats.row_count, 5);
        assert_eq!(parsed.stats.valid_row_count, 5);
        assert_eq!(parsed.stats.unique_film_count, 5);
        assert!(!parsed.stats.requires_confirmation);
        assert_eq!(parsed.stats.year_min, Some(1997));
        assert_eq!(parsed.stats.year_max, Some(2004));
    }

    #[test]
    fn rejects_zero_bytes_and_whitespace() {
        let err = parse_watchlist(b"", "watchlist.csv").unwrap_err();
        assert_eq!(err.code(), "EMPTY_WATCHLIST");
        let err = parse_watchlist(b"   \n\t\n", "watchlist.csv").unwrap_err();
        assert_eq!(err.code(), "EMPTY_WATCHLIST");
    }

    #[test]
    fn header_only_is_valid_empty_watchlist() {
        let parsed = parse_watchlist(b"Date,Name,Year,Letterboxd URI\n", "watchlist.csv").unwrap();
        assert!(parsed.films.is_empty());
        assert_eq!(parsed.stats.row_count, 0);
    }

    #[test]
    fn rejects_wrong_filenames() {
        let err = parse_watchlist(VALID_SMALL, "watched.csv").unwrap_err();
        assert_eq!(err.code(), "WRONG_EXPORT_TYPE");
        let err = parse_watchlist(VALID_SMALL, "likes/films.csv").unwrap_err();
        assert_eq!(err.code(), "WRONG_EXPORT_TYPE");
        let err = parse_watchlist(VALID_SMALL, "profile.csv").unwrap_err();
        assert_eq!(err.code(), "WRONG_EXPORT_TYPE");
    }

    #[test]
    fn renamed_file_requires_confirmation_when_valid() {
        let parsed = parse_watchlist(VALID_SMALL, "my-watchlist.csv").expect("valid renamed");
        assert!(parsed.stats.requires_confirmation);
        let parsed = parse_watchlist(VALID_SMALL, "watchlist-user-2026.csv").unwrap();
        assert!(!parsed.stats.requires_confirmation);
    }

    #[test]
    fn renamed_file_strict_gates_reject() {
        let extra =
            b"Date,Name,Year,Letterboxd URI,Notes\n2024-01-01,Film,2000,https://boxd.it/a1,n\n";
        assert_eq!(
            parse_watchlist(extra, "renamed.csv").unwrap_err().code(),
            "INVALID_HEADER"
        );
        let bad_uri =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,Film,2000,https://example.com/x\n";
        assert_eq!(
            parse_watchlist(bad_uri, "renamed.csv").unwrap_err().code(),
            "WRONG_EXPORT_TYPE"
        );
        let bad_date = b"Date,Name,Year,Letterboxd URI\n01/01/2024,Film,2000,https://boxd.it/a1\n";
        assert_eq!(
            parse_watchlist(bad_date, "renamed.csv").unwrap_err().code(),
            "WRONG_EXPORT_TYPE"
        );
    }

    #[test]
    fn invalid_utf8_is_rejected() {
        let bytes =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,Am\xE9lie,2001,https://boxd.it/am01\n";
        assert_eq!(
            parse_watchlist(bytes, "watchlist.csv").unwrap_err().code(),
            "INVALID_UTF8"
        );
    }

    #[test]
    fn unterminated_quote_is_malformed() {
        let bytes =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,\"Unclosed,2000,https://boxd.it/u1\n";
        assert_eq!(
            parse_watchlist(bytes, "watchlist.csv").unwrap_err().code(),
            "MALFORMED_CSV"
        );
    }

    #[test]
    fn quoted_fields_parse() {
        let bytes = "Date,Name,Year,Letterboxd URI\n2024-01-01,\"Girl, Interrupted\",1999,https://boxd.it/q1\n2024-01-02,\"A \"\"Quoted\"\" Title\",1995,https://boxd.it/q2\n".as_bytes();
        let parsed = parse_watchlist(bytes, "watchlist.csv").unwrap();
        assert_eq!(parsed.films[0].title, "Girl, Interrupted");
        assert_eq!(parsed.films[1].title, "A \"Quoted\" Title");
    }

    #[test]
    fn duplicate_codes_are_case_sensitive() {
        let bytes = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Lower Film,1990,https://boxd.it/1jzg\n2024-01-02,Upper Film,2009,https://boxd.it/1JzG\n";
        let parsed = parse_watchlist(bytes, "watchlist.csv").unwrap();
        assert_eq!(parsed.films.len(), 2);
    }

    #[test]
    fn dedupes_identical_uri_and_counts() {
        let bytes = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Film,2000,https://boxd.it/dup1\n2024-01-02,Film,2000,https://boxd.it/dup1\n";
        let parsed = parse_watchlist(bytes, "watchlist.csv").unwrap();
        assert_eq!(parsed.films.len(), 1);
        assert_eq!(parsed.stats.duplicates_removed, 1);
        assert_eq!(parsed.stats.valid_row_count, 2);
    }

    #[test]
    fn errors_never_echo_uploaded_content() {
        let secret = "SECRET_TITLE_SHOULD_NOT_LEAK";
        let bytes = format!("Date,Name,Year\n2024-01-01,{secret},2000\n");
        let err = parse_watchlist(bytes.as_bytes(), "watchlist.csv").unwrap_err();
        assert!(!err.message().contains(secret));
    }

    #[test]
    fn literal_quotes_in_unquoted_fields_are_not_unterminated_quotes() {
        let bytes =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,A \"B\" Film,2000,https://boxd.it/q3\n";
        let parsed = parse_watchlist(bytes, "watchlist.csv").unwrap();
        assert_eq!(parsed.films[0].title, "A \"B\" Film");
    }

    #[test]
    fn strict_dates_respect_calendar_months_and_leap_years() {
        let bad = b"Date,Name,Year,Letterboxd URI\n2024-02-31,Film,2000,https://boxd.it/a1\n";
        assert_eq!(
            parse_watchlist(bad, "renamed.csv").unwrap_err().code(),
            "WRONG_EXPORT_TYPE"
        );
        let not_leap = b"Date,Name,Year,Letterboxd URI\n2023-02-29,Film,2000,https://boxd.it/a1\n";
        assert_eq!(
            parse_watchlist(not_leap, "renamed.csv").unwrap_err().code(),
            "WRONG_EXPORT_TYPE"
        );
        let leap = b"Date,Name,Year,Letterboxd URI\n2024-02-29,Film,2000,https://boxd.it/a1\n";
        let parsed = parse_watchlist(leap, "renamed.csv").unwrap();
        assert!(parsed.stats.requires_confirmation);
    }

    #[test]
    fn raw_file_and_column_limits_are_enforced() {
        let oversized = vec![b'a'; MAX_FILE_BYTES + 1];
        assert_eq!(
            parse_watchlist(&oversized, "watchlist.csv")
                .unwrap_err()
                .code(),
            "FILE_TOO_LARGE"
        );

        let mut many_columns = String::from("Date,Name,Year,Letterboxd URI");
        for index in 0..(MAX_COLUMNS - 3) {
            many_columns.push_str(&format!(",Extra{index}"));
        }
        many_columns.push('\n');
        assert_eq!(
            parse_watchlist(many_columns.as_bytes(), "watchlist.csv")
                .unwrap_err()
                .code(),
            "MALFORMED_CSV"
        );

        let mut many_rows = String::from("Date,Name,Year,Letterboxd URI\n");
        for index in 0..=MAX_ROWS_PER_FILE {
            many_rows.push_str(&format!(
                "2024-01-01,Film {index},2000,https://boxd.it/r{index:05}\n"
            ));
        }
        assert_eq!(
            parse_watchlist(many_rows.as_bytes(), "watchlist.csv")
                .unwrap_err()
                .code(),
            "TOO_MANY_ROWS"
        );
    }
}
