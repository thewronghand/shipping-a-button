//! The markup contract: testdata/contract/markup.json holds every fixture
//! rendered by the React design system (tools/markup-golden.ts, checked by
//! //tools:contract_test). Leptos must render each one to the same bytes.

use serde_json::Value;

use super::markup::{self, Column, Row};
use super::{counter_html, daily_html, summary_html, CounterBody};
use acme_kernel::figures::{Day, PeriodSummary};

fn golden() -> Value {
    serde_json::from_str(include_str!("../../../testdata/contract/markup.json")).unwrap()
}

fn cases<'a>(golden: &'a Value, kind: &str) -> &'a [Value] {
    let cases = golden[kind].as_array().unwrap();
    assert!(!cases.is_empty(), "{kind}");
    cases
}

fn string(value: &Value) -> &str {
    value
        .as_str()
        .unwrap_or_else(|| panic!("expected a string, got {value}"))
}

fn input<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
}

/// React's output: `html`, or the message DataTable threw.
fn expected(case: &Value) -> Result<String, String> {
    match (&case["html"], &case["error"]) {
        (Value::String(html), Value::Null) => Ok(html.clone()),
        (Value::Null, Value::String(error)) => Err(error.clone()),
        _ => panic!("{} has neither html nor error", case["name"]),
    }
}

#[test]
fn data_table_renders_as_the_react_component() {
    let golden = golden();
    for case in cases(&golden, "tables") {
        let columns = case["columns"]
            .as_array()
            .unwrap()
            .iter()
            .map(|column| Column {
                label: string(&column["label"]).to_owned(),
                numeric: column["numeric"].as_bool().unwrap_or(false),
            })
            .collect();
        let rows = case["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| Row {
                key: string(&row["key"]).to_owned(),
                cells: row["cells"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|cell| string(cell).to_owned())
                    .collect(),
            })
            .collect();
        assert_eq!(
            markup::table(columns, rows),
            expected(case),
            "{}",
            case["name"]
        );
    }
}

#[test]
fn summary_hole_renders_as_portal_next_rendered_it() {
    let golden = golden();
    for case in cases(&golden, "summaries") {
        let summary: PeriodSummary = input(&case["summary"]);
        assert_eq!(summary_html(&summary), expected(case), "{}", case["name"]);
    }
}

#[test]
fn daily_table_renders_as_portal_next_rendered_it() {
    let golden = golden();
    let mut lengths = Vec::new();
    for case in cases(&golden, "dailies") {
        let days: Vec<Day> = input(&case["days"]);
        lengths.push(days.len());
        assert_eq!(daily_html(&days), expected(case), "{}", case["name"]);
    }
    // Real months (31 and 30 days) and the edge shapes.
    assert!(lengths.contains(&31) && lengths.contains(&30) && lengths.contains(&0));
}

#[test]
fn counter_hole_renders_as_portal_next_rendered_it() {
    let golden = golden();
    for case in cases(&golden, "counters") {
        let counter: CounterBody = input(&case["counter"]);
        let html = counter_html(
            &counter,
            string(&case["merchant_id"]),
            string(&case["clock"]),
        );
        assert_eq!(Ok(html), expected(case), "{}", case["name"]);
    }
}
