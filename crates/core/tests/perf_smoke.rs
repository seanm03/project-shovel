use std::time::Instant;

use toolboxd_core::{GroupRequestOptions, ParticipantInput, compare_watchlists, parse_watchlist};

fn generated_csv(rows: usize, prefix: &str) -> Vec<u8> {
    let mut out = String::from("Date,Name,Year,Letterboxd URI\n");
    for i in 0..rows {
        out.push_str(&format!(
            "2024-01-01,{prefix} Film {i},{},https://boxd.it/{prefix}{i:05}\n",
            1950 + (i % 76)
        ));
    }
    out.into_bytes()
}

#[test]
fn parses_ten_thousand_rows_within_bound() {
    let bytes = generated_csv(10_000, "p");
    let start = Instant::now();
    let parsed = parse_watchlist(&bytes, "watchlist.csv").unwrap();
    let elapsed = start.elapsed();
    assert_eq!(parsed.films.len(), 10_000);
    assert!(elapsed.as_secs() < 30, "took {:?}", elapsed);
}

#[test]
fn group_fifty_thousand_rows_within_bound() {
    let participants: Vec<ParticipantInput> = (0..5)
        .map(|index| ParticipantInput {
            label: format!("Participant {index}"),
            parsed: parse_watchlist(
                &generated_csv(10_000, &format!("g{index}")),
                "watchlist.csv",
            )
            .unwrap(),
        })
        .collect();
    let start = Instant::now();
    let output = compare_watchlists(&participants, &GroupRequestOptions::default()).unwrap();
    let elapsed = start.elapsed();
    assert_eq!(output.participant_count, 5);
    assert!(elapsed.as_secs() < 60, "took {:?}", elapsed);
}
