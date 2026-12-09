//! figures.test.ts "all 54 statements, summary and source bytes match the
//! frozen golden files", in Rust: the whole seeded dataset through
//! acme-kernel's figures against Chapter 0's outputs. Reads baseline/ (Bazel:
//! //:baseline_fixtures; cargo: a working copy after `perl baseline/button.pl
//! generate` and `build`) and golden/, and writes nothing.

use std::fs;
use std::path::{Path, PathBuf};

use acme_kernel::figures::{
    parse_merchants, parse_transactions, statement_csv, summarize, Figures, PeriodSummary,
};
use acme_kernel::json::parse_json;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// The repository root: Bazel runs tests in the runfiles root, cargo in the
/// crate's directory.
fn repository() -> PathBuf {
    let start = std::env::current_dir().expect("working directory");
    start
        .ancestors()
        .find(|dir| dir.join("golden/statements.sha256").is_file())
        .unwrap_or_else(|| panic!("no golden/ above {}", start.display()))
        .to_path_buf()
}

fn read(root: &Path, path: &str) -> String {
    fs::read_to_string(root.join(path)).unwrap_or_else(|error| {
        panic!("{path}: {error} (in a working copy, run `perl baseline/button.pl generate` and `build` first)")
    })
}

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[test]
fn all_54_statements_summaries_and_days_match_chapter_0() {
    let root = repository();
    let data: String = ["merchants.csv", "transactions.csv"]
        .iter()
        .map(|file| {
            format!(
                "{}  data/{file}\n",
                sha(read(&root, &format!("baseline/data/{file}")).as_bytes())
            )
        })
        .collect();
    assert_eq!(data, read(&root, "golden/data.sha256"));

    let merchants = parse_merchants(&read(&root, "baseline/data/merchants.csv")).unwrap();
    let mut figures = Figures::new();
    for merchant in &merchants {
        figures
            .register_merchant(&merchant.merchant_id, merchant.fee_bp)
            .unwrap();
    }
    for transaction in parse_transactions(&read(&root, "baseline/data/transactions.csv")).unwrap() {
        figures.record(transaction).unwrap();
    }
    assert!(figures.complete());

    let mut hashes = String::new();
    let mut summary = String::from("merchant_id\tperiod\ttransactions\tamount\tfee\tpayout\n");
    let mut count = 0;
    for merchant in &merchants {
        let mid = &merchant.merchant_id;
        for period in figures.periods() {
            let days = figures.days(mid, &period);
            let total = summarize(&days).unwrap();
            let api = |name: &str| {
                parse_json(&read(
                    &root,
                    &format!("baseline/out/api/m/{mid}/{period}/{name}.json"),
                ))
                .unwrap()
            };
            assert_eq!(
                serde_json::to_value(PeriodSummary::new(mid, &period, total)).unwrap(),
                api("summary"),
                "{mid} {period}"
            );
            assert_eq!(
                serde_json::to_value(&days).unwrap(),
                api("daily"),
                "{mid} {period}"
            );
            let csv = statement_csv(&days).unwrap();
            assert_eq!(
                csv,
                read(&root, &format!("baseline/out/m/{mid}/{period}.csv")),
                "{mid} {period}"
            );
            hashes += &format!("{}  m/{mid}/{period}.csv\n", sha(csv.as_bytes()));
            summary += &format!(
                "{mid}\t{period}\t{}\t{}\t{}\t{}\n",
                total.transactions, total.amount, total.fee, total.payout
            );
            count += 1;
        }
    }
    assert_eq!(count, 54);
    assert_eq!(hashes, read(&root, "golden/statements.sha256"));
    assert_eq!(summary, read(&root, "golden/summary.tsv"));
    // Nothing above may compare empty values.
    assert!(
        matches!(parse_json(&read(&root, "baseline/out/api/m/M001/2026-07/daily.json")).unwrap(), Value::Array(days) if !days.is_empty())
    );
}
