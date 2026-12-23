use std::fs;

use proptest::prelude::*;
use toolboxd_core::film_key::normalize_title;
use toolboxd_core::{
    GroupRequestOptions, ParticipantInput, RandomRequestOptions, SeedError, SeedSource, pick_random,
    compare_watchlists, parse_watchlist,
};

struct FixedSeed(u64);

impl SeedSource for FixedSeed {
    fn next_seed(&self) -> Result<u64, SeedError> {
        Ok(self.0)
    }
}

fn fixture(name: &str) -> Vec<u8> {
    let path = format!(
        "{}/../../fixtures/csv/{}",
        env!("CARGO_MANIFEST_DIR"),
        name
    );
    fs::read(path).expect("fixture exists")
}

proptest! {
    #[test]
    fn arbitrary_bytes_never_panic(bytes in proptest::collection::vec(any::<u8>(), 0..8192)) {
        let _ = parse_watchlist(&bytes, "watchlist.csv");
    }

    #[test]
    fn normalization_is_idempotent(text in "\\PC{0,50}") {
        let once = normalize_title(&text);
        prop_assert_eq!(normalize_title(&once), once);
    }

    #[test]
    fn sampling_returns_unique_subset(seed in any::<u64>(), k in 1usize..=10) {
        let parsed = parse_watchlist(&fixture("valid_realistic.csv"), "watchlist.csv").unwrap();
        let options = RandomRequestOptions {
            sample_count: Some(k as u32),
            seed: Some(seed.to_string()),
            filters: None,
        };
        let output = pick_random(&parsed, &options, &FixedSeed(0)).unwrap();
        prop_assert_eq!(output.results.len(), k);
        let mut titles: Vec<&str> = output.results.iter().map(|r| r.title.as_str()).collect();
        titles.sort_unstable();
        let original_len = titles.len();
        titles.dedup();
        prop_assert_eq!(titles.len(), original_len);
        for result in &output.results {
            prop_assert!(parsed.films.iter().any(|f| f.title == result.title));
        }
    }

    #[test]
    fn overlap_invariants(threshold in 2u32..=3) {
        let participants = vec![
            ParticipantInput {
                label: "Alice".to_owned(),
                parsed: parse_watchlist(&fixture("group_alice.csv"), "alice.csv").unwrap(),
            },
            ParticipantInput {
                label: "Bob".to_owned(),
                parsed: parse_watchlist(&fixture("group_bob.csv"), "bob.csv").unwrap(),
            },
            ParticipantInput {
                label: "Carol".to_owned(),
                parsed: parse_watchlist(&fixture("group_carol.csv"), "carol.csv").unwrap(),
            },
        ];
        let output = compare_watchlists(
            &participants,
            &GroupRequestOptions {
                threshold: Some(threshold),
            },
        )
        .unwrap();
        for item in &output.matches {
            prop_assert!(item.overlap_count >= threshold as usize);
            prop_assert_eq!(item.participants.len(), item.overlap_count);
        }
        prop_assert_eq!(output.match_count, output.matches.len());
    }
}
