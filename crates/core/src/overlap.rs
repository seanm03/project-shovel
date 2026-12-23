//! Group overlap aggregation, validation, and deterministic sorting.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use unicode_normalization::UnicodeNormalization;

use crate::csv_parse::ParsedWatchlist;
use crate::error::CoreError;
use crate::film_key::FilmKey;
use crate::limits::{
    DEFAULT_THRESHOLD, MAX_FILES_GROUP, MAX_LABEL_CHARS, MAX_OPTIONS_BYTES, MAX_TOTAL_ROWS_GROUP,
    MIN_FILES_GROUP,
};
use crate::model::{
    GroupMatch, GroupRequestOptions, GroupWatchlistOutput, ParticipantStats,
};

#[derive(Debug, Clone)]
pub struct ParticipantInput {
    pub label: String,
    pub parsed: ParsedWatchlist,
}

pub fn parse_group_options_json(options_json: &str) -> Result<GroupRequestOptions, CoreError> {
    let trimmed = options_json.trim();
    if trimmed.len() > MAX_OPTIONS_BYTES {
        return Err(CoreError::InvalidOptions(
            "options payload is too large".to_owned(),
        ));
    }
    if trimmed.is_empty() {
        return Ok(GroupRequestOptions::default());
    }
    serde_json::from_str(trimmed)
        .map_err(|_| CoreError::InvalidOptions("options could not be parsed".to_owned()))
}

fn normalize_label(raw: &str) -> Result<(String, String), CoreError> {
    if raw.chars().any(|c| c.is_control()) {
        return Err(CoreError::InvalidLabel(
            "labels must not contain control characters".to_owned(),
        ));
    }
    let nfkc: String = raw.trim().nfkc().collect();
    let mut display = String::with_capacity(nfkc.len());
    let mut pending_space = false;
    for ch in nfkc.chars() {
        if ch.is_whitespace() {
            pending_space = true;
        } else {
            if pending_space && !display.is_empty() {
                display.push(' ');
            }
            pending_space = false;
            display.push(ch);
        }
    }
    let display = display.trim().to_owned();
    let count = display.chars().count();
    if count == 0 {
        return Err(CoreError::InvalidLabel(
            "a label is required for every file".to_owned(),
        ));
    }
    if count > MAX_LABEL_CHARS {
        return Err(CoreError::InvalidLabel(format!(
            "labels must be at most {MAX_LABEL_CHARS} characters"
        )));
    }
    let lower = display.to_lowercase();
    Ok((display, lower))
}

struct Entry {
    title: String,
    year: Option<u16>,
    letterboxd_uri: Option<String>,
    key: FilmKey,
    normalized_title: String,
    sort_key: String,
    participants: Vec<usize>,
}

pub fn compare_watchlists(
    participants: &[ParticipantInput],
    options: &GroupRequestOptions,
) -> Result<GroupWatchlistOutput, CoreError> {
    if participants.len() < MIN_FILES_GROUP {
        return Err(CoreError::InsufficientParticipants {
            count: participants.len(),
            min: MIN_FILES_GROUP,
        });
    }
    if participants.len() > MAX_FILES_GROUP {
        return Err(CoreError::TooManyFiles {
            count: participants.len(),
            max: MAX_FILES_GROUP,
        });
    }

    let mut labels: Vec<String> = Vec::with_capacity(participants.len());
    let mut seen_labels: HashSet<String> = HashSet::new();
    for participant in participants {
        let (display, lower) = normalize_label(&participant.label)?;
        if !seen_labels.insert(lower) {
            return Err(CoreError::DuplicateParticipantLabel(
                "labels must be unique (case-insensitive)".to_owned(),
            ));
        }
        labels.push(display);
    }

    let threshold = options
        .threshold
        .map(|v| v as usize)
        .unwrap_or(DEFAULT_THRESHOLD);
    if threshold < DEFAULT_THRESHOLD {
        return Err(CoreError::InvalidOptions(format!(
            "threshold must be at least {DEFAULT_THRESHOLD}"
        )));
    }
    if threshold > participants.len() {
        return Err(CoreError::ThresholdExceedsParticipants {
            threshold,
            participants: participants.len(),
        });
    }

    let total_rows: usize = participants
        .iter()
        .map(|participant| participant.parsed.stats.row_count)
        .sum();
    if total_rows > MAX_TOTAL_ROWS_GROUP {
        return Err(CoreError::TooManyRows {
            limit: MAX_TOTAL_ROWS_GROUP,
        });
    }

    let mut entries: Vec<Entry> = Vec::new();
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut by_fallback: HashMap<String, Vec<usize>> = HashMap::new();

    for (participant_index, participant) in participants.iter().enumerate() {
        for film in &participant.parsed.films {
            let primary = film.key.dedupe_key.clone();
            let mut found = by_key.get(&primary).copied();
            if found.is_none() {
                if let Some(fallback) = &film.key.fallback_key {
                    if let Some(candidates) = by_fallback.get(fallback) {
                        for &candidate in candidates {
                            if entries[candidate].key.matches(&film.key) {
                                found = Some(candidate);
                                break;
                            }
                        }
                    }
                }
            }
            let idx = match found {
                Some(idx) => idx,
                None => {
                    let idx = entries.len();
                    entries.push(Entry {
                        title: film.title.clone(),
                        year: film.year,
                        letterboxd_uri: film.letterboxd_uri.clone(),
                        key: film.key.clone(),
                        normalized_title: film.normalized_title.clone(),
                        sort_key: film.key.dedupe_key.clone(),
                        participants: Vec::new(),
                    });
                    by_key.insert(primary.clone(), idx);
                    if let Some(fallback) = &film.key.fallback_key {
                        by_fallback
                            .entry(fallback.clone())
                            .or_default()
                            .push(idx);
                    }
                    idx
                }
            };
            if !primary.is_empty() {
                by_key.entry(primary).or_insert(idx);
            }
            let entry = &mut entries[idx];
            if entry.year.is_none() && film.year.is_some() {
                entry.year = film.year;
            }
            if entry.participants.last() != Some(&participant_index) {
                entry.participants.push(participant_index);
            }
        }
    }

    let unique_film_count = entries.len();
    let mut matched: Vec<&Entry> = entries
        .iter()
        .filter(|entry| entry.participants.len() >= threshold)
        .collect();
    matched.sort_by(|a, b| {
        let overlap_a = a.participants.len();
        let overlap_b = b.participants.len();
        overlap_b
            .cmp(&overlap_a)
            .then_with(|| a.normalized_title.cmp(&b.normalized_title))
            .then_with(|| match (a.year, b.year) {
                (Some(x), Some(y)) => x.cmp(&y),
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (None, None) => Ordering::Equal,
            })
            .then_with(|| a.sort_key.cmp(&b.sort_key))
    });

    let matches: Vec<GroupMatch> = matched
        .into_iter()
        .map(|entry| GroupMatch {
            title: entry.title.clone(),
            year: entry.year,
            letterboxd_uri: entry.letterboxd_uri.clone(),
            overlap_count: entry.participants.len(),
            participants: entry
                .participants
                .iter()
                .map(|&index| labels[index].clone())
                .collect(),
        })
        .collect();

    let participant_stats = participants
        .iter()
        .zip(labels.iter())
        .enumerate()
        .map(|(index, (participant, label))| ParticipantStats {
            index,
            label: label.clone(),
            stats: participant.parsed.stats.clone(),
        })
        .collect();

    Ok(GroupWatchlistOutput {
        threshold,
        participant_count: participants.len(),
        unique_film_count,
        match_count: matches.len(),
        participants: participant_stats,
        matches,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_parse::parse_watchlist;

    const ALICE: &[u8] = include_bytes!("../../../fixtures/csv/group_alice.csv");
    const BOB: &[u8] = include_bytes!("../../../fixtures/csv/group_bob.csv");
    const CAROL: &[u8] = include_bytes!("../../../fixtures/csv/group_carol.csv");
    const EMPTY: &[u8] = include_bytes!("../../../fixtures/csv/group_one_empty.csv");

    fn participant(label: &str, bytes: &[u8], filename: &str) -> ParticipantInput {
        ParticipantInput {
            label: label.to_owned(),
            parsed: parse_watchlist(bytes, filename).unwrap(),
        }
    }

    fn three() -> Vec<ParticipantInput> {
        vec![
            participant("Alice", ALICE, "alice.csv"),
            participant("Bob", BOB, "bob.csv"),
            participant("Carol", CAROL, "carol.csv"),
        ]
    }

    #[test]
    fn default_threshold_returns_two_way_and_three_way_matches_sorted() {
        let output = compare_watchlists(&three(), &GroupRequestOptions::default()).unwrap();
        assert_eq!(output.threshold, 2);
        assert_eq!(output.participant_count, 3);
        assert_eq!(output.unique_film_count, 6);
        assert_eq!(output.match_count, 3);
        let titles: Vec<&str> = output.matches.iter().map(|m| m.title.as_str()).collect();
        assert_eq!(
            titles,
            vec!["Charlie Meridian", "Delta Orchard", "Bravo Junction"]
        );
        assert_eq!(output.matches[0].overlap_count, 3);
        assert_eq!(output.matches[0].participants, vec!["Alice", "Bob", "Carol"]);
        assert_eq!(output.matches[2].overlap_count, 2);
        assert_eq!(output.matches[2].participants, vec!["Alice", "Bob"]);
    }

    #[test]
    fn threshold_three_excludes_two_way_matches() {
        let options = GroupRequestOptions {
            threshold: Some(3),
        };
        let output = compare_watchlists(&three(), &options).unwrap();
        assert_eq!(output.match_count, 2);
        assert!(output.matches.iter().all(|m| m.overlap_count >= 3));
    }

    #[test]
    fn duplicate_rows_count_one_participant() {
        let dup = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Shared Film,2000,https://boxd.it/sh01\n2024-01-02,Shared Film,2000,https://boxd.it/sh01\n";
        let other = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Shared Film,2000,https://boxd.it/sh01\n";
        let input = vec![
            participant("One", dup, "one.csv"),
            participant("Two", other, "two.csv"),
        ];
        let output = compare_watchlists(&input, &GroupRequestOptions::default()).unwrap();
        assert_eq!(output.match_count, 1);
        assert_eq!(output.matches[0].overlap_count, 2);
        assert_eq!(output.matches[0].participants, vec!["One", "Two"]);
    }

    #[test]
    fn empty_participant_contributes_nothing() {
        let input = vec![
            participant("Alice", ALICE, "alice.csv"),
            participant("Empty", EMPTY, "empty.csv"),
        ];
        let output = compare_watchlists(&input, &GroupRequestOptions::default()).unwrap();
        assert_eq!(output.match_count, 0);
        assert_eq!(output.unique_film_count, 4);
    }

    #[test]
    fn disjoint_lists_return_empty_result_not_error() {
        let a = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Only A,2000,https://boxd.it/oa01\n";
        let b = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Only B,2001,https://boxd.it/ob02\n";
        let input = vec![
            participant("A", a, "a.csv"),
            participant("B", b, "b.csv"),
        ];
        let output = compare_watchlists(&input, &GroupRequestOptions::default()).unwrap();
        assert_eq!(output.match_count, 0);
        assert!(output.matches.is_empty());
    }

    #[test]
    fn cross_namespace_films_merge_via_fallback() {
        let slug = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Parasite,2019,https://letterboxd.com/film/parasite-2019/\n";
        let code = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Parasite,2019,https://boxd.it/para19\n";
        let input = vec![
            participant("Slug", slug, "slug.csv"),
            participant("Code", code, "code.csv"),
        ];
        let output = compare_watchlists(&input, &GroupRequestOptions::default()).unwrap();
        assert_eq!(output.match_count, 1);
        assert_eq!(output.matches[0].overlap_count, 2);
    }

    #[test]
    fn different_codes_with_same_title_year_do_not_merge() {
        let a = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Remake Test,2000,https://boxd.it/rmkA\n";
        let b = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Remake Test,2000,https://boxd.it/rmkB\n";
        let input = vec![
            participant("A", a, "a.csv"),
            participant("B", b, "b.csv"),
        ];
        let output = compare_watchlists(&input, &GroupRequestOptions::default()).unwrap();
        assert_eq!(output.match_count, 0);
    }

    #[test]
    fn validation_errors() {
        let one = vec![participant("Alice", ALICE, "alice.csv")];
        assert_eq!(
            compare_watchlists(&one, &GroupRequestOptions::default())
                .unwrap_err()
                .code(),
            "INSUFFICIENT_PARTICIPANTS"
        );

        let dup_labels = vec![
            participant("Alice", ALICE, "alice.csv"),
            participant("alice", BOB, "bob.csv"),
        ];
        assert_eq!(
            compare_watchlists(&dup_labels, &GroupRequestOptions::default())
                .unwrap_err()
                .code(),
            "DUPLICATE_PARTICIPANT_LABEL"
        );

        let blank_label = vec![
            participant("   ", ALICE, "alice.csv"),
            participant("Bob", BOB, "bob.csv"),
        ];
        assert_eq!(
            compare_watchlists(&blank_label, &GroupRequestOptions::default())
                .unwrap_err()
                .code(),
            "INVALID_LABEL"
        );

        let too_high = GroupRequestOptions { threshold: Some(4) };
        assert_eq!(
            compare_watchlists(&three(), &too_high).unwrap_err().code(),
            "THRESHOLD_EXCEEDS_PARTICIPANTS"
        );

        let too_low = GroupRequestOptions { threshold: Some(1) };
        assert_eq!(
            compare_watchlists(&three(), &too_low).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn totals_and_options_limits() {
        assert_eq!(
            parse_group_options_json(&" ".repeat(MAX_OPTIONS_BYTES + 1))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        assert!(parse_group_options_json("").is_ok());
    }
}
