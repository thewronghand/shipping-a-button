//! The HTML of portal-next's three holes, rendered with Leptos (D1). The
//! design system stays React (services/design-system/components); these are
//! its `DataTable` and `Counter`, composed as portal-next's holes composed
//! them, with the same elements, class names and text. Parity reads them
//! literally (tools/parity.ts), and testdata/contract/markup.json, rendered
//! from the React components, pins every byte (the tests below).
//!
//! Two differences between Leptos's server rendering and React's are closed
//! here (measured in the Chapter 5 T1 spike):
//! - Leptos writes a hydration marker `<!>` between adjacent text nodes and
//!   after every list. Nothing hydrates these fragments (no `hydrate` feature,
//!   no client Wasm), so `render` removes the markers.
//! - React escapes `& < > " '` in text, Leptos only `& < >`, and Leptos writes
//!   an empty text as a space. Text that comes from data is therefore escaped
//!   as React escapes it (`escape_text`) and set as the element's inner HTML.

use leptos::prelude::*;

/// A `DataTable` column (`Column` in DataTable.tsx).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Column {
    pub label: String,
    pub numeric: bool,
}

/// A `DataTable` row (`Row` in DataTable.tsx); the key is React's list key,
/// which is not rendered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Row {
    pub key: String,
    pub cells: Vec<String>,
}

fn column(label: &str, numeric: bool) -> Column {
    Column {
        label: label.to_owned(),
        numeric,
    }
}

/// react-dom's `escapeTextForBrowser`: text content and attribute values.
pub fn escape_text(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '"' => escaped.push_str("&quot;"),
            '&' => escaped.push_str("&amp;"),
            '\'' => escaped.push_str("&#x27;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            _ => escaped.push(character),
        }
    }
    escaped
}

/// The kernel's `commify` (presentation.ts): a comma before every group of
/// three digits that ends the number, `-` left alone.
pub fn commify(value: impl std::fmt::Display) -> String {
    let text = value.to_string();
    let (sign, digits) = match text.strip_prefix('-') {
        Some(digits) => ("-", digits),
        None => ("", text.as_str()),
    };
    let mut out = String::from(sign);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// A view as one HTML string: `RenderHtml::to_html` inside a reactive owner,
/// hydration markers removed. Text is escaped, so a literal `<!>` in the
/// output can only be a marker.
pub fn render<V: IntoView + 'static>(view: impl FnOnce() -> V) -> String {
    Owner::new()
        .with(|| view().into_view().to_html())
        .replace("<!>", "")
}

/// `DataTable`: a header row of `<th>` and one `<tr>` per row; numeric cells
/// carry Chapter 0's class `n`. A row whose cells do not match the columns
/// panics with `check_rows`'s message, as DataTable.tsx throws, instead of
/// `zip` dropping cells; `table` checks first and returns the message.
#[component]
pub fn DataTable(columns: Vec<Column>, rows: Vec<Row>) -> impl IntoView {
    if let Err(message) = check_rows(&columns, &rows) {
        panic!("{message}");
    }
    let header = columns
        .iter()
        .map(|column| leptos::html::th().inner_html(escape_text(&column.label)))
        .collect_view();
    let body = rows
        .into_iter()
        .map(|row| {
            let cells = row
                .cells
                .iter()
                .zip(&columns)
                // `.attr` leaves out a `None` attribute; `class=` would write
                // `class=""`.
                .map(|(cell, column)| {
                    leptos::html::td()
                        .attr("class", column.numeric.then_some("n"))
                        .inner_html(escape_text(cell))
                })
                .collect_view();
            view! { <tr>{cells}</tr> }
        })
        .collect_view();
    view! {
        <table>
            <tbody>
                <tr>{header}</tr>
                {body}
            </tbody>
        </table>
    }
}

/// DataTable.tsx refuses a row whose cells do not match the columns (parity
/// classifies a row by its cell count), with this message.
pub fn check_rows(columns: &[Column], rows: &[Row]) -> Result<(), String> {
    match rows.iter().find(|row| row.cells.len() != columns.len()) {
        Some(row) => Err(format!(
            "Row {} has {} cells for {} columns",
            row.key,
            row.cells.len(),
            columns.len()
        )),
        None => Ok(()),
    }
}

/// A `DataTable` as HTML, or DataTable.tsx's error.
pub fn table(columns: Vec<Column>, rows: Vec<Row>) -> Result<String, String> {
    check_rows(&columns, &rows)?;
    Ok(render(move || view! { <DataTable columns rows /> }))
}

/// `Counter`: FR-4's panel. Parity reads up to its first `</div>`, so it
/// holds no `<div>`.
#[component]
pub fn Counter(children: Children) -> impl IntoView {
    view! { <div class="counter">{children()}</div> }
}

/// The summary hole: one row of the period's totals.
pub fn summary(transactions: u64, amount: i64, fee: i64, payout: i64) -> Result<String, String> {
    let columns = vec![
        column("Transactions", true),
        column("Amount (KRW)", true),
        column("Fees (KRW)", true),
        column("Expected payout (KRW)", true),
    ];
    let row = Row {
        key: "total".to_owned(),
        cells: vec![
            commify(transactions),
            commify(amount),
            commify(fee),
            commify(payout),
        ],
    };
    table(columns, vec![row])
}

/// One day of the daily table (settlement's `Day`, money as i64).
pub struct DayFigures<'a> {
    pub date: &'a str,
    pub settlement_date: &'a str,
    pub transactions: u64,
    pub amount: i64,
    pub fee: i64,
    pub payout: i64,
}

/// The daily hole's table (FR-2); the chart beside it stays React.
pub fn daily<'a>(days: impl IntoIterator<Item = DayFigures<'a>>) -> Result<String, String> {
    let columns = vec![
        column("Date", false),
        column("Settles on", false),
        column("Transactions", true),
        column("Amount", true),
        column("Fees", true),
        column("Payout", true),
    ];
    let rows = days
        .into_iter()
        .map(|day| Row {
            key: day.date.to_owned(),
            cells: vec![
                day.date.to_owned(),
                day.settlement_date.to_owned(),
                commify(day.transactions),
                commify(day.amount),
                commify(day.fee),
                commify(day.payout),
            ],
        })
        .collect();
    table(columns, rows)
}

/// The counter hole: this merchant's presses, all presses, and when they
/// were counted (`utcTimestamp()`).
pub fn counter(mine: u64, total: u64, clock: &str) -> String {
    let mine = escape_text(&commify(mine));
    let total = escape_text(&commify(total));
    let counted = escape_text(&format!("(Counted from the event log at {clock}.)"));
    render(move || {
        view! {
            <Counter>
                "This button has been pressed "<strong inner_html=mine></strong>
                " times for this merchant,\n"<strong inner_html=total></strong>
                " times in total. "<small inner_html=counted></small>
            </Counter>
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commify_groups_digits_as_the_kernel_does() {
        assert_eq!(commify(0), "0");
        assert_eq!(commify(999), "999");
        assert_eq!(commify(1000), "1,000");
        assert_eq!(commify(-1234567), "-1,234,567");
        assert_eq!(commify(i64::MAX), "9,223,372,036,854,775,807");
        assert_eq!(commify(i64::MIN), "-9,223,372,036,854,775,808");
        assert_eq!(commify(u64::MAX), "18,446,744,073,709,551,615");
    }

    #[test]
    fn text_is_escaped_as_react_escapes_it() {
        assert_eq!(
            escape_text(r#"& < > " ' é"#),
            "&amp; &lt; &gt; &quot; &#x27; é"
        );
        assert_eq!(escape_text(""), "");
    }

    #[test]
    fn rendered_html_carries_no_hydration_markers() {
        // Adjacent texts and a list: the two places Leptos writes `<!>`.
        let html = render(|| view! { <p>"a"{"b".to_owned()}{vec!["c", "d"]}</p> });
        assert_eq!(html, "<p>abcd</p>");
    }

    #[test]
    #[should_panic(expected = "Row r1 has 1 cells for 2 columns")]
    fn data_table_refuses_a_row_that_does_not_match_the_columns() {
        let columns = vec![column("Date", false), column("Amount", true)];
        let rows = vec![Row {
            key: "r1".to_owned(),
            cells: vec!["2026-07-01".to_owned()],
        }];
        render(move || view! { <DataTable columns rows /> });
    }
}
