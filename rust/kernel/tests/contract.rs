//! The Rust side of the contract golden files in testdata/contract/, which
//! tools/contract-golden.ts generates from the TypeScript kernel and
//! tools/contract.test.ts checks against it. Reads them and writes nothing.

use std::fs;
use std::path::{Path, PathBuf};

use acme_kernel::events::{decode_event, input_count, topics};
use acme_kernel::figures::{
    fee_for, statement_csv, summarize, Counter, Figures, PeriodSummary, Transaction,
};
use acme_kernel::http::{error_body, upstream_status};
use acme_kernel::json::stringify;
use acme_kernel::kafka::topic_configuration;
use acme_kernel::time::settlement_date;
use serde_json::{json, Value};

/// The repository root: Bazel runs tests in the runfiles root, cargo in the
/// crate's directory.
fn repository() -> PathBuf {
    let start = std::env::current_dir().expect("working directory");
    start
        .ancestors()
        .find(|dir| dir.join("testdata/contract/events.json").is_file())
        .unwrap_or_else(|| panic!("no testdata/contract/ above {}", start.display()))
        .to_path_buf()
}

fn golden(root: &Path, name: &str) -> Value {
    let text = fs::read_to_string(root.join("testdata/contract").join(name))
        .unwrap_or_else(|error| panic!("{name}: {error}"));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn text(value: &Value) -> &str {
    value
        .as_str()
        .unwrap_or_else(|| panic!("expected a string, got {value}"))
}

fn integer(value: &Value) -> i64 {
    value
        .as_i64()
        .unwrap_or_else(|| panic!("expected an integer, got {value}"))
}

#[test]
fn events_decode_and_encode_to_the_typescript_bytes() {
    let root = repository();
    let entries = golden(&root, "events.json");
    let entries = entries.as_array().expect("events.json is an array");
    assert_eq!(entries.len(), 16);
    let producer_bytes = |file: &str| {
        fs::read_to_string(root.join("testdata/contract").join(file))
            .unwrap_or_else(|error| panic!("{file}: {error}"))
    };
    for entry in entries {
        let (file, topic) = (text(&entry["file"]), text(&entry["topic"]));
        let wire = producer_bytes(file);
        let event = decode_event(topic, &wire).unwrap_or_else(|error| panic!("{file}: {error}"));
        assert_eq!(event.event_type(), text(&entry["type"]), "{file}");
        // decodeEvent's value, compared member by member.
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            entry["decoded"],
            "{file}"
        );
        if entry["producer"].as_bool() == Some(true) {
            // A Rust producer writes the bytes the TypeScript producer wrote.
            assert_eq!(stringify(&event), wire, "{file}");
        } else {
            // Read in decodeEvent's key order, written in the producer's.
            assert_eq!(
                stringify(&event),
                producer_bytes("events/TransactionRecorded.json"),
                "{file}"
            );
        }
        // Every producer's key rule: the event's `merchant_id`, else its
        // `child_id` (an edge's merchant or agency), else its `event_id`.
        let decoded = &entry["decoded"];
        let rule = ["merchant_id", "child_id", "event_id"]
            .into_iter()
            .find_map(|field| decoded.get(field))
            .map(text);
        assert_eq!(Some(text(&entry["key"])), rule, "{file}");
    }
}

#[test]
fn rejected_wires_fail_with_the_typescript_messages() {
    let root = repository();
    let entries = golden(&root, "rejected.json");
    let entries = entries.as_array().expect("rejected.json is an array");
    assert_eq!(entries.len(), 32);
    for entry in entries {
        let (topic, wire, expected) = (
            text(&entry["topic"]),
            text(&entry["wire"]),
            text(&entry["error"]),
        );
        let error = decode_event(topic, wire).expect_err(wire);
        match expected.strip_prefix("Error: ") {
            Some(message) => assert_eq!(error.message(), message, "{wire}"),
            // JSON.parse and serde_json word syntax errors differently.
            None => assert!(
                expected.starts_with("SyntaxError: ")
                    && error.message().starts_with("Invalid JSON"),
                "{wire}: {error}"
            ),
        }
    }
}

#[test]
fn figures_match_the_typescript_kernel() {
    let root = repository();
    let figures_golden = golden(&root, "figures.json");
    for case in figures_golden["fees"].as_array().unwrap() {
        let bp = u64::try_from(integer(&case["fee_bp"])).unwrap();
        assert_eq!(
            fee_for(integer(&case["amount"]), bp).unwrap(),
            integer(&case["fee"]),
            "{case}"
        );
    }
    for case in figures_golden["settlement_dates"].as_array().unwrap() {
        assert_eq!(
            settlement_date(text(&case["date"])).unwrap(),
            text(&case["settlement_date"]),
            "{case}"
        );
    }
    let mut figures = Figures::new();
    for step in figures_golden["ledger"].as_array().unwrap() {
        if let Some(register) = step.get("register") {
            figures
                .register_merchant(
                    text(&register["merchant_id"]),
                    u64::try_from(integer(&register["fee_bp"])).unwrap(),
                )
                .unwrap();
        } else {
            let transaction: Transaction = serde_json::from_value(step["record"].clone()).unwrap();
            figures.record(transaction).unwrap();
        }
    }
    assert_eq!(Value::Bool(figures.complete()), figures_golden["complete"]);
    assert_eq!(
        stringify(&json!({"periods": figures.periods()})) + "\n",
        text(&figures_golden["periods"])
    );
    let statements = figures_golden["statements"].as_array().unwrap();
    assert_eq!(statements.len(), 4);
    for statement in statements {
        let (merchant_id, period) = (text(&statement["merchant_id"]), text(&statement["period"]));
        let days = figures.days(merchant_id, period);
        let summary = PeriodSummary::new(merchant_id, period, summarize(&days).unwrap());
        assert_eq!(
            stringify(&summary) + "\n",
            text(&statement["summary"]),
            "{merchant_id} {period}"
        );
        assert_eq!(
            stringify(&days) + "\n",
            text(&statement["daily"]),
            "{merchant_id} {period}"
        );
        assert_eq!(
            statement_csv(&days).unwrap(),
            text(&statement["statement"]),
            "{merchant_id} {period}"
        );
    }
    let mut counter = Counter::default();
    for merchant_id in figures_golden["counter"]["presses"].as_array().unwrap() {
        counter.increment(text(merchant_id));
    }
    assert_eq!(
        stringify(&counter) + "\n",
        text(&figures_golden["counter"]["body"])
    );
}

#[test]
fn http_vocabulary_matches_the_typescript_kernel() {
    let root = repository();
    let http = golden(&root, "http.json");
    for case in http["error_bodies"].as_array().unwrap() {
        assert_eq!(
            error_body(u16::try_from(integer(&case["status"])).unwrap()),
            text(&case["body"]),
            "{case}"
        );
    }
    for case in http["upstream_statuses"].as_array().unwrap() {
        assert_eq!(
            i64::from(upstream_status(
                u16::try_from(integer(&case["status"])).unwrap()
            )),
            integer(&case["mapped"]),
            "{case}"
        );
    }
}

#[test]
fn kafka_topics_match_the_typescript_kernel() {
    let root = repository();
    let kafka = golden(&root, "kafka.json");
    let golden_topics = kafka["topics"].as_array().unwrap();
    assert_eq!(
        golden_topics
            .iter()
            .map(|entry| text(&entry["topic"]))
            .collect::<Vec<_>>(),
        topics::ALL
    );
    for entry in golden_topics {
        let topic = text(&entry["topic"]);
        let configuration: Vec<Value> = topic_configuration(topic)
            .iter()
            .map(|(name, value)| json!({"name": name, "value": value}))
            .collect();
        assert_eq!(
            Value::Array(configuration),
            entry["configuration"],
            "{topic}"
        );
    }
    let counts = kafka["input_counts"].as_object().unwrap();
    assert_eq!(counts.len(), 3);
    for (topic, count) in counts {
        assert_eq!(input_count(topic), Some(integer(count)), "{topic}");
    }
}
