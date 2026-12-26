//! Group overlap aggregation, validation, and deterministic sorting.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use unicode_normalization::UnicodeNormalization;

use crate::csv_parse::{Film, ParsedWatchlist};
use crate::error::CoreError;
use crate::film_key::UriKey;
use crate::limits::{
    DEFAULT_THRESHOLD, MAX_FILES_GROUP, MAX_LABEL_CHARS, MAX_OPTIONS_BYTES, MAX_TOTAL_ROWS_GROUP,
    MIN_FILES_GROUP,
};
use crate::model::{GroupMatch, GroupRequestOptions, GroupWatchlistOutput, ParticipantStats};

#[derive(Debug, Clone)]
pub struct ParticipantInput {
    pub label: String,
    pub parsed: ParsedWatchlist,
}

pub fn parse_group_options_json(options_json: &str) -> Result<GroupRequestOptions, CoreError> {
    if options_json.len() > MAX_OPTIONS_BYTES {
        return Err(CoreError::InvalidOptions(
            "options payload is too large".to_owned(),
        ));
    }
    let trimmed = options_json.trim();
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
    normalized_title: String,
    sort_key: String,
    participants: Vec<usize>,
}

struct UnionFind {
    parent: Vec<usize>,
    rank: Vec<u8>,
    boxd_keys: Vec<Option<String>>,
    film_keys: Vec<Option<String>>,
}

impl UnionFind {
    fn new() -> Self {
        Self {
            parent: Vec::new(),
            rank: Vec::new(),
            boxd_keys: Vec::new(),
            film_keys: Vec::new(),
        }
    }

    fn add(&mut self, uri_key: Option<&UriKey>) -> usize {
        let index = self.parent.len();
        self.parent.push(index);
        self.rank.push(0);
        self.boxd_keys.push(match uri_key {
            Some(UriKey::Boxd(code)) => Some(code.clone()),
            _ => None,
        });
        self.film_keys.push(match uri_key {
            Some(UriKey::Film(slug)) => Some(slug.clone()),
            _ => None,
        });
        index
    }

    fn find(&mut self, mut index: usize) -> usize {
        while self.parent[index] != index {
            self.parent[index] = self.parent[self.parent[index]];
            index = self.parent[index];
        }
        index
    }

    fn union(&mut self, a: usize, b: usize) {
        let root_a = self.find(a);
        let root_b = self.find(b);
        if root_a == root_b {
            return;
        }
        let (root, child) = if self.rank[root_a] < self.rank[root_b] {
            (root_b, root_a)
        } else {
            (root_a, root_b)
        };
        self.parent[child] = root;
        if self.rank[root_a] == self.rank[root_b] {
            self.rank[root] += 1;
        }
        if self.boxd_keys[root].is_none() {
            self.boxd_keys[root] = self.boxd_keys[child].take();
        }
        if self.film_keys[root].is_none() {
            self.film_keys[root] = self.film_keys[child].take();
        }
    }
}

struct Accumulator {
    best_participant: usize,
    best_film: usize,
    best_order: (String, bool, String, String),
    min_year: Option<u16>,
    participants: Vec<usize>,
}

fn uri_node_name(key: &UriKey) -> String {
    format!("uri:{}", key.to_key_string())
}

fn fallback_node_name(fallback: &str) -> String {
    format!("fb:{fallback}")
}

fn film_node_name(film: &Film) -> Option<String> {
    match (&film.key.uri_key, &film.key.fallback_key) {
        (Some(key), _) => Some(uri_node_name(key)),
        (None, Some(fallback)) => Some(fallback_node_name(fallback)),
        (None, None) => None,
    }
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

    let mut all_nodes: BTreeSet<String> = BTreeSet::new();
    let mut node_uri_keys: HashMap<String, UriKey> = HashMap::new();
    let mut buckets: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for participant in participants {
        for film in &participant.parsed.films {
            let Some(node) = film_node_name(film) else {
                continue;
            };
            all_nodes.insert(node.clone());
            if let Some(key) = &film.key.uri_key {
                node_uri_keys.insert(node.clone(), key.clone());
            }
            if let Some(fallback) = &film.key.fallback_key {
                buckets.entry(fallback.clone()).or_default().insert(node);
            }
        }
    }

    let mut union_find = UnionFind::new();
    let mut node_indices: HashMap<String, usize> = HashMap::new();
    for node in &all_nodes {
        let index = union_find.add(node_uri_keys.get(node));
        node_indices.insert(node.clone(), index);
    }

    for nodes in buckets.values() {
        let mut roots: Vec<usize> = Vec::new();
        for node in nodes {
            if let Some(&index) = node_indices.get(node) {
                let root = union_find.find(index);
                if !roots.contains(&root) {
                    roots.push(root);
                }
            }
        }
        if roots.len() <= 1 {
            continue;
        }
        let boxd_keys: HashSet<String> = roots
            .iter()
            .filter_map(|&root| union_find.boxd_keys[root].clone())
            .collect();
        let film_keys: HashSet<String> = roots
            .iter()
            .filter_map(|&root| union_find.film_keys[root].clone())
            .collect();
        if boxd_keys.len() <= 1 && film_keys.len() <= 1 {
            let first = roots[0];
            for &root in &roots[1..] {
                union_find.union(first, root);
            }
        }
    }

    let mut groups: BTreeMap<usize, Accumulator> = BTreeMap::new();
    for (participant_index, participant) in participants.iter().enumerate() {
        for (film_index, film) in participant.parsed.films.iter().enumerate() {
            let Some(node) = film_node_name(film) else {
                continue;
            };
            let Some(&index) = node_indices.get(&node) else {
                continue;
            };
            let root = union_find.find(index);
            let order = (
                film.key.dedupe_key.clone(),
                film.year.is_none(),
                film.title.clone(),
                film.letterboxd_uri.clone().unwrap_or_default(),
            );
            let accumulator = groups.entry(root).or_insert_with(|| Accumulator {
                best_participant: participant_index,
                best_film: film_index,
                best_order: order.clone(),
                min_year: film.year,
                participants: Vec::new(),
            });
            if order < accumulator.best_order {
                accumulator.best_participant = participant_index;
                accumulator.best_film = film_index;
                accumulator.best_order = order;
            }
            accumulator.min_year = match (accumulator.min_year, film.year) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };
            if accumulator.participants.last() != Some(&participant_index) {
                accumulator.participants.push(participant_index);
            }
        }
    }

    let entries: Vec<Entry> = groups
        .into_values()
        .map(|accumulator| {
            let participant_films = &participants[accumulator.best_participant].parsed.films;
            let film = &participant_films[accumulator.best_film];
            Entry {
                title: film.title.clone(),
                year: film.year.or(accumulator.min_year),
                letterboxd_uri: film.letterboxd_uri.clone(),
                normalized_title: film.normalized_title.clone(),
                sort_key: film.key.dedupe_key.clone(),
                participants: accumulator.participants,
            }
        })
        .collect();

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
            key: entry.sort_key.clone(),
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
        assert_eq!(
            output.matches[0].participants,
            vec!["Alice", "Bob", "Carol"]
        );
        assert_eq!(output.matches[0].key, "boxd:ccCC");
        assert_eq!(output.matches[1].key, "boxd:ddDD");
        assert_eq!(output.matches[2].overlap_count, 2);
        assert_eq!(output.matches[2].participants, vec!["Alice", "Bob"]);
        assert_eq!(output.matches[2].key, "boxd:bbBB");
    }

    #[test]
    fn threshold_three_excludes_two_way_matches() {
        let options = GroupRequestOptions { threshold: Some(3) };
        let output = compare_watchlists(&three(), &options).unwrap();
        assert_eq!(output.match_count, 2);
        assert!(output.matches.iter().all(|m| m.overlap_count >= 3));
    }

    #[test]
    fn duplicate_rows_count_one_participant() {
        let dup = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Shared Film,2000,https://boxd.it/sh01\n2024-01-02,Shared Film,2000,https://boxd.it/sh01\n";
        let other =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,Shared Film,2000,https://boxd.it/sh01\n";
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
        let input = vec![participant("A", a, "a.csv"), participant("B", b, "b.csv")];
        let output = compare_watchlists(&input, &GroupRequestOptions::default()).unwrap();
        assert_eq!(output.match_count, 0);
        assert!(output.matches.is_empty());
    }

    #[test]
    fn cross_namespace_films_merge_via_fallback() {
        let slug = b"Date,Name,Year,Letterboxd URI\n2024-01-01,Parasite,2019,https://letterboxd.com/film/parasite-2019/\n";
        let code =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,Parasite,2019,https://boxd.it/para19\n";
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
        let a =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,Remake Test,2000,https://boxd.it/rmkA\n";
        let b =
            b"Date,Name,Year,Letterboxd URI\n2024-01-01,Remake Test,2000,https://boxd.it/rmkB\n";
        let input = vec![participant("A", a, "a.csv"), participant("B", b, "b.csv")];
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

    type FilmRow = (&'static str, &'static str, &'static str);
    type GroupRows = (&'static str, &'static [FilmRow]);

    fn film_list(rows: &[FilmRow]) -> Vec<u8> {
        let mut out = String::from("Date,Name,Year,Letterboxd URI\n");
        for (title, year, uri) in rows {
            out.push_str(&format!("2024-01-01,{title},{year},{uri}\n"));
        }
        out.into_bytes()
    }

    fn compare_rows(groups: &[GroupRows]) -> GroupWatchlistOutput {
        let input: Vec<ParticipantInput> = groups
            .iter()
            .map(|(label, rows)| ParticipantInput {
                label: (*label).to_owned(),
                parsed: parse_watchlist(&film_list(rows), "watchlist.csv").unwrap(),
            })
            .collect();
        compare_watchlists(&input, &GroupRequestOptions::default()).unwrap()
    }

    #[test]
    fn cross_namespace_matching_is_order_independent_when_multiple_codes_conflict() {
        let rows: &[FilmRow] = &[("Ambiguous Film", "2000", "https://boxd.it/aaa1")];
        let slug: &[FilmRow] = &[(
            "Ambiguous Film",
            "2000",
            "https://letterboxd.com/film/ambiguous-film/",
        )];
        let code_b: &[FilmRow] = &[("Ambiguous Film", "2000", "https://boxd.it/bbb2")];
        let permutations: [[GroupRows; 3]; 3] = [
            [("A", rows), ("Slug", slug), ("B", code_b)],
            [("Slug", slug), ("A", rows), ("B", code_b)],
            [("A", rows), ("B", code_b), ("Slug", slug)],
        ];
        for groups in permutations {
            let output = compare_rows(&groups);
            assert_eq!(output.unique_film_count, 3);
            assert_eq!(output.match_count, 0);
            assert!(output.matches.is_empty());
        }
    }

    #[test]
    fn cross_namespace_single_code_and_slug_merge_regardless_of_order() {
        let code: &[FilmRow] = &[("Parasite", "2019", "https://boxd.it/para19")];
        let slug: &[FilmRow] = &[(
            "Parasite",
            "2019",
            "https://letterboxd.com/film/parasite-2019/",
        )];
        let first = compare_rows(&[("A", code), ("B", slug)]);
        let second = compare_rows(&[("B", slug), ("A", code)]);
        assert_eq!(first.unique_film_count, 1);
        assert_eq!(second.unique_film_count, 1);
        assert_eq!(first.match_count, 1);
        assert_eq!(second.match_count, 1);
        assert_eq!(first.matches[0].overlap_count, 2);
        assert_eq!(second.matches[0].overlap_count, 2);
    }

    #[test]
    fn match_sort_tie_breaks_are_deterministic() {
        let shared: &[FilmRow] = &[
            ("Zeta", "2001", "https://boxd.it/z001"),
            ("Alpha", "2002", "https://boxd.it/a002"),
            ("Alpha", "2000", "https://boxd.it/a001"),
            ("Alpha", "2000", "https://boxd.it/a000"),
        ];
        let output = compare_rows(&[("One", shared), ("Two", shared)]);
        let keys: Vec<(&str, Option<u16>, &str)> = output
            .matches
            .iter()
            .map(|m| {
                (
                    m.title.as_str(),
                    m.year,
                    m.letterboxd_uri.as_deref().unwrap_or(""),
                )
            })
            .collect();
        assert_eq!(
            keys,
            vec![
                ("Alpha", Some(2000), "https://boxd.it/a000"),
                ("Alpha", Some(2000), "https://boxd.it/a001"),
                ("Alpha", Some(2002), "https://boxd.it/a002"),
                ("Zeta", Some(2001), "https://boxd.it/z001"),
            ]
        );
    }

    #[test]
    fn boundary_limits_return_contract_errors() {
        let eleven: Vec<ParticipantInput> = (0..11)
            .map(|index| ParticipantInput {
                label: format!("P{index}"),
                parsed: parse_watchlist(ALICE, "alice.csv").unwrap(),
            })
            .collect();
        assert_eq!(
            compare_watchlists(&eleven, &GroupRequestOptions::default())
                .unwrap_err()
                .code(),
            "TOO_MANY_FILES"
        );

        let mut parsed = parse_watchlist(ALICE, "alice.csv").unwrap();
        parsed.stats.row_count = MAX_TOTAL_ROWS_GROUP / 2 + 1;
        let heavy = vec![
            ParticipantInput {
                label: "Heavy A".to_owned(),
                parsed: parsed.clone(),
            },
            ParticipantInput {
                label: "Heavy B".to_owned(),
                parsed,
            },
        ];
        assert_eq!(
            compare_watchlists(&heavy, &GroupRequestOptions::default())
                .unwrap_err()
                .code(),
            "TOO_MANY_ROWS"
        );

        let long_label = vec![
            ParticipantInput {
                label: "x".repeat(MAX_LABEL_CHARS + 1),
                parsed: parse_watchlist(ALICE, "alice.csv").unwrap(),
            },
            ParticipantInput {
                label: "Bob".to_owned(),
                parsed: parse_watchlist(BOB, "bob.csv").unwrap(),
            },
        ];
        assert_eq!(
            compare_watchlists(&long_label, &GroupRequestOptions::default())
                .unwrap_err()
                .code(),
            "INVALID_LABEL"
        );
    }
}
