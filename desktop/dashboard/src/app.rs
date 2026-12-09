//! The dashboard's screens: the web portal's pages drawn by Blitz as HTML
//! with the design system's element structure, class names and style sheet
//! (services/design-system: components/basics.tsx and DataTable.tsx, and
//! styles/tokens.css and components.css, read from there at compile time).
//! tools/parity.ts reads the same elements literally, so they keep its
//! contract: `<h1>`, `<h2>` and `<nav>` without attributes, the crumb and
//! counter with exactly their class, the button with `class` first and then
//! `href` and `download` only, and no `<div>` inside the counter.
//!
//! Left out of the web page: the WebGPU daily chart (not one of the five
//! fixed elements) and the beacons (README C-11).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use dioxus::prelude::*;

use crate::api::{Api, Counter, Day, Merchant, Summary};
use crate::figures::{commify, fee_rate_bp, percent};
use crate::route::Route;
use crate::save::{self, Outcome, Seam};

const STYLE: &str = concat!(
    include_str!("../../../services/design-system/styles/tokens.css"),
    include_str!("../../../services/design-system/styles/components.css"),
    // Blitz 0.2.4 ignores an inline element's margin, so `nav a {
    // margin-right: .8em }` left the period links run together. Making the
    // links inline-blocks parted them but raised them off the line: an inline
    // box sits on the baseline by its bottom, not by its text's baseline. So
    // the links stay inline and an empty inline-block after each one stands
    // in for the margin; with no height it changes nothing but the spacing.
    "nav a::after { content: \"\"; display: inline-block; width: .8em; }\n",
);

const FOOTER: &str = "Acme Payments merchant portal · fictional data · Chapter 5: a Dioxus Native desktop client.";

/// What the headless driver (headless.rs) waits for: the screen's data has
/// loaded or failed, and a press has ended. The app records both as it
/// renders them; the window ignores them.
#[derive(Clone, Default)]
pub struct Probe(Rc<RefCell<ProbeState>>);

#[derive(Clone, Debug, Default)]
pub struct ProbeState {
    /// `None` while the screen's data is loading.
    pub screen: Option<Result<(), String>>,
    pub press: Option<Outcome>,
}

impl Probe {
    pub fn state(&self) -> ProbeState {
        self.0.borrow().clone()
    }

    fn screen(&self, screen: Option<Result<(), String>>) {
        self.0.borrow_mut().screen = screen;
    }

    fn press(&self, outcome: Outcome) {
        self.0.borrow_mut().press = Some(outcome);
    }
}

impl PartialEq for Probe {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

/// A screen's data, read from the public API in one go.
#[derive(Clone, Debug, PartialEq)]
pub enum Screen {
    Index(Vec<Merchant>),
    /// The web page's meta refresh to the latest period (`target`, linked as
    /// `href`).
    Merchant { target: Route, href: String },
    Period(Box<PeriodData>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct PeriodData {
    merchant: Merchant,
    periods: Vec<String>,
    period: String,
    summary: Summary,
    days: Vec<Day>,
    counter: Counter,
}

async fn merchant(api: &Api, id: &str) -> Result<Merchant, String> {
    api.merchants()
        .await?
        .into_iter()
        .find(|merchant| merchant.merchant_id == id)
        .ok_or_else(|| format!("no merchant {id} in /api/merchants.json"))
}

/// Everything a screen shows, or why it cannot be shown.
pub async fn load(api: &Api, route: &Route) -> Result<Screen, String> {
    match route {
        Route::Index => Ok(Screen::Index(api.merchants().await?)),
        Route::Merchant { merchant: id } => {
            let (_, periods) = tokio::try_join!(merchant(api, id), api.periods())?;
            Ok(match periods.periods.last() {
                Some(latest) => Screen::Merchant {
                    target: Route::Period {
                        merchant: id.clone(),
                        period: latest.clone(),
                    },
                    href: format!("{latest}.html"),
                },
                None => Screen::Merchant {
                    target: Route::Index,
                    href: "../../".to_owned(),
                },
            })
        }
        Route::Period { merchant: id, period } => {
            let (merchant, periods, summary, days, counter) = tokio::try_join!(
                merchant(api, id),
                api.periods(),
                api.summary(id, period),
                api.daily(id, period),
                api.counter(),
            )?;
            if !periods.periods.contains(period) {
                return Err(format!("no period {period} in /api/periods.json"));
            }
            Ok(Screen::Period(Box::new(PeriodData {
                merchant,
                periods: periods.periods,
                period: period.clone(),
                summary,
                days,
                counter,
            })))
        }
    }
}

/// The outcome of the last press to end on each period screen, by merchant
/// and period. An outcome stays with the screen it was made on, also when it
/// ends after that screen was left (its request was still running), and is
/// shown whenever that screen is; only a new press on the same screen clears
/// it. With two presses in flight on one screen, the one that ends last is
/// shown.
type Outcomes = HashMap<(String, String), Outcome>;

/// The line under the button on `merchant`'s `period` screen.
fn status_line(outcomes: &Outcomes, merchant: &str, period: &str) -> Option<String> {
    outcomes
        .get(&(merchant.to_owned(), period.to_owned()))
        .and_then(Outcome::message)
}

/// Moves to another screen, as following a link does.
#[derive(Clone, Copy)]
struct Navigator {
    route: Signal<Route>,
}

impl Navigator {
    fn go(mut self, target: Route) {
        self.route.set(target);
    }
}

/// `start`: the first screen. `follow_refresh`: follow the merchant screen's
/// meta refresh, as a browser does (the window); the headless dump leaves it
/// unfollowed, as tools/parity.ts reads the web page. `seam`: what answers
/// the save dialog (save.rs); the window passes `Seam::Dialog`, the real one.
#[component]
pub fn App(start: Route, api: Api, probe: Probe, follow_refresh: bool, seam: Seam) -> Element {
    let route = use_signal(|| start.clone());
    let outcomes = use_signal(Outcomes::new);
    let navigator = Navigator { route };
    let loader = api.clone();
    let screen = use_resource(move || {
        let api = loader.clone();
        let route = route();
        async move { load(&api, &route).await }
    });
    use_effect(move || {
        if !follow_refresh {
            return;
        }
        if let Some(Ok(Screen::Merchant { target, .. })) = &*screen.read() {
            // peek: the effect follows the screen, not the route.
            if *route.peek() != *target {
                navigator.go(target.clone());
            }
        }
    });

    let press_probe = probe.clone();
    let press = move |merchant: String, period: String| {
        let api = api.clone();
        let probe = press_probe.clone();
        let seam = seam.clone();
        let mut outcomes = outcomes;
        // A new press on this screen: the previous one's outcome is cleared.
        outcomes.write().remove(&(merchant.clone(), period.clone()));
        spawn(async move {
            let file_name = format!("acme-statement-{merchant}-{period}.csv");
            let outcome = save::press(seam.choose(file_name), || api.statement(&merchant, &period)).await;
            probe.press(outcome.clone());
            outcomes.write().insert((merchant, period), outcome);
        });
    };

    let body = match &*screen.read() {
        None => {
            probe.screen(None);
            rsx! {}
        }
        Some(Err(error)) => {
            probe.screen(Some(Err(error.clone())));
            let path = route.peek().path();
            rsx! {
                p { role: "alert", "Could not load {path}: {error}" }
            }
        }
        Some(Ok(loaded)) => {
            probe.screen(Some(Ok(())));
            match loaded {
                Screen::Index(merchants) => index(merchants, navigator),
                Screen::Merchant { target, href } => refresh(target, href, navigator),
                Screen::Period(data) => {
                    let message = status_line(&outcomes.read(), &data.merchant.merchant_id, &data.period);
                    period_screen(data, message, navigator, press)
                }
            }
        }
    };

    rsx! {
        style { {STYLE} }
        {body}
        footer { "{FOOTER}" }
    }
}

/// A `DataTable` column (DataTable.tsx's `Column`).
struct Column {
    label: &'static str,
    numeric: bool,
}

const fn column(label: &'static str, numeric: bool) -> Column {
    Column { label, numeric }
}

/// A cell: text, or a link to another screen.
enum Cell {
    Text(String),
    Link { href: String, text: String, target: Route },
}

/// DataTable.tsx: a header row of `<th>` and one `<tr>` per row; numeric
/// cells carry Chapter 0's class `n`. The rows are built against these
/// columns below, so a row always has one cell per column.
fn data_table<const N: usize>(columns: &[Column; N], rows: Vec<[Cell; N]>, navigator: Navigator) -> Element {
    rsx! {
        table {
            tbody {
                tr {
                    for column in columns.iter() {
                        th { "{column.label}" }
                    }
                }
                for row in rows {
                    tr {
                        for (cell, column) in row.into_iter().zip(columns.iter()) {
                            {table_cell(cell, column.numeric, navigator)}
                        }
                    }
                }
            }
        }
    }
}

fn table_cell(cell: Cell, numeric: bool, navigator: Navigator) -> Element {
    match cell {
        Cell::Text(text) if numeric => rsx! { td { class: "n", "{text}" } },
        Cell::Text(text) => rsx! { td { "{text}" } },
        Cell::Link { href, text, target } => rsx! {
            td {
                a { href: "{href}", onclick: move |event: MouseEvent| {
                        event.prevent_default();
                        navigator.go(target.clone());
                    },
                    "{text}"
                }
            }
        },
    }
}

/// `/`: app/page.tsx.
fn index(merchants: &[Merchant], navigator: Navigator) -> Element {
    const TITLE: &str = "Acme Payments — Merchant Portal";
    let rows = merchants
        .iter()
        .map(|merchant| {
            [
                Cell::Link {
                    href: format!("m/{}/", merchant.merchant_id),
                    text: merchant.merchant_name.clone(),
                    target: Route::Merchant {
                        merchant: merchant.merchant_id.clone(),
                    },
                },
                Cell::Text(merchant.agency_name.clone()),
                Cell::Text(merchant.distributor_name.clone()),
            ]
        })
        .collect();
    let columns = [column("Merchant", false), column("Agency", false), column("Distributor", false)];
    rsx! {
        title { "{TITLE}" }
        h1 { "{TITLE}" }
        p { class: "crumb", "Select your merchant account." }
        {data_table(&columns, rows, navigator)}
    }
}

/// `/m/<mid>/`: app/m/[mid]/page.tsx, Chapter 0's meta refresh page.
fn refresh(target: &Route, href: &str, navigator: Navigator) -> Element {
    let target = target.clone();
    rsx! {
        meta { http_equiv: "refresh", content: "0; url={href}" }
        a { href: "{href}", onclick: move |event: MouseEvent| {
                event.prevent_default();
                navigator.go(target.clone());
            },
            "Continue"
        }
    }
}

/// The crumb's fee rate: derived from the public summary (figures.rs), or an
/// explicit error instead of a guess.
fn fee_rate(summary: &Summary) -> String {
    match fee_rate_bp(summary.amount, summary.fee, summary.transactions) {
        Ok(bp) => format!("fee rate {}%", percent(bp)),
        Err(error) => format!("fee rate not derivable from the public summary: {error}"),
    }
}

/// `/m/<mid>/<period>.html`: app/m/[mid]/[period]/page.tsx with its three
/// holes (summary, counter, daily table) filled as portal-leptos fills them.
fn period_screen(
    data: &PeriodData,
    message: Option<String>,
    navigator: Navigator,
    press: impl FnMut(String, String) + 'static,
) -> Element {
    let mut press = press;
    let merchant = &data.merchant;
    let mid = merchant.merchant_id.clone();
    let period = data.period.clone();
    let crumb = format!(
        "{} › {} › {} · {}",
        merchant.distributor_name,
        merchant.agency_name,
        mid,
        fee_rate(&data.summary)
    );
    let summary = &data.summary;
    let summary_columns = [
        column("Transactions", true),
        column("Amount (KRW)", true),
        column("Fees (KRW)", true),
        column("Expected payout (KRW)", true),
    ];
    let summary_rows = vec![[
        Cell::Text(commify(summary.transactions)),
        Cell::Text(commify(summary.amount)),
        Cell::Text(commify(summary.fee)),
        Cell::Text(commify(summary.payout)),
    ]];
    let daily_columns = [
        column("Date", false),
        column("Settles on", false),
        column("Transactions", true),
        column("Amount", true),
        column("Fees", true),
        column("Payout", true),
    ];
    let daily_rows = data
        .days
        .iter()
        .map(|day| {
            [
                Cell::Text(day.date.clone()),
                Cell::Text(day.settlement_date.clone()),
                Cell::Text(commify(day.transactions)),
                Cell::Text(commify(day.amount)),
                Cell::Text(commify(day.fee)),
                Cell::Text(commify(day.payout)),
            ]
        })
        .collect();
    let counter = &data.counter;
    let mine = commify(counter.by_merchant.get(&mid).copied().unwrap_or(0));
    let total = commify(counter.total);
    let counted_at = counter.counted_at.clone();
    let periods: Vec<(String, Option<Route>)> = data
        .periods
        .iter()
        .map(|p| {
            let target = (*p != period).then(|| Route::Period {
                merchant: mid.clone(),
                period: p.clone(),
            });
            (p.clone(), target)
        })
        .collect();
    let (button_mid, button_period) = (mid.clone(), period.clone());
    rsx! {
        title { "{merchant.merchant_name} — Settlement {period}" }
        h1 { "{merchant.merchant_name}" }
        p { class: "crumb", "{crumb}" }
        nav {
            "Period: "
            for (label, target) in periods {
                if let Some(target) = target {
                    a { href: "{label}.html", onclick: move |event: MouseEvent| {
                            event.prevent_default();
                            navigator.go(target.clone());
                        },
                        "{label}"
                    }
                } else {
                    strong { "{label}" }
                    " "
                }
            }
            " · "
            a { href: "../../", onclick: move |event: MouseEvent| {
                    event.prevent_default();
                    navigator.go(Route::Index);
                },
                "all merchants"
            }
        }
        h2 { "Settlement summary — {period}" }
        {data_table(&summary_columns, summary_rows, navigator)}
        p {
            a {
                class: "button",
                href: "{period}.csv",
                download: "acme-statement-{mid}-{period}.csv",
                onclick: move |event: MouseEvent| {
                    event.prevent_default();
                    press(button_mid.clone(), button_period.clone());
                },
                "Download settlement statement (CSV)"
            }
        }
        if let Some(message) = message {
            p { role: "status", "{message}" }
        }
        div { class: "counter",
            "This button has been pressed "
            strong { "{mine}" }
            " times for this merchant,\n"
            strong { "{total}" }
            " times in total. "
            small { "(Counted from the event log at {counted_at}.)" }
        }
        h2 { "Daily breakdown" }
        {data_table(&daily_columns, daily_rows, navigator)}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::headless::{click, click_at, document, hits, run_until};
    use crate::html;
    use crate::save::SAVE_PATH_ENV;
    use dioxus_native::DioxusDocument;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::runtime::Runtime;
    use tokio::sync::watch;

    /// A response of the stand-in ingress for `path`: FR-5's JSON for one
    /// fictional merchant with three periods, and the button's route.
    fn answer(path: &str) -> Option<(&'static str, &'static str)> {
        const JSON: &str = "application/json";
        Some(match path {
            "/api/merchants.json" => (
                JSON,
                r#"[{"merchant_id":"M001","merchant_name":"Test Merchant","agency_name":"Test Agency","distributor_name":"Test Distributor"}]"#,
            ),
            "/api/periods.json" => (JSON, r#"{"periods":["2026-07","2026-08","2026-09"]}"#),
            "/api/m/M001/2026-07/summary.json"
            | "/api/m/M001/2026-08/summary.json"
            | "/api/m/M001/2026-09/summary.json" => {
                (JSON, r#"{"transactions":1,"amount":10000,"fee":330,"payout":9670}"#)
            }
            "/api/m/M001/2026-07/daily.json" | "/api/m/M001/2026-08/daily.json" | "/api/m/M001/2026-09/daily.json" => {
                (JSON, "[]")
            }
            "/api/counter.json" => (JSON, r#"{"total":0,"by_merchant":{},"counted_at":"2026-12-09T00:00:00Z"}"#),
            "/m/M001/2026-07.csv" => ("text/csv; charset=utf-8", "a,b\n1,2\n"),
            _ => return None,
        })
    }

    /// The stand-in ingress on 127.0.0.1: its origin and the paths it was
    /// asked for. A statement is answered only once `open` holds true.
    async fn ingress(open: watch::Receiver<bool>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let log = log.clone();
                let mut open = open.clone();
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut buffer = [0u8; 1024];
                    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                        match socket.read(&mut buffer).await {
                            Ok(0) | Err(_) => return,
                            Ok(read) => head.extend_from_slice(&buffer[..read]),
                        }
                    }
                    let head = String::from_utf8_lossy(&head).into_owned();
                    let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
                    log.lock().unwrap().push(path.clone());
                    if path.ends_with(".csv") {
                        let _ = open.wait_for(|open| *open).await;
                    }
                    let response = match answer(&path) {
                        Some((kind, body)) => format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                            body.len()
                        ),
                        None => "HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_owned(),
                    };
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        (origin, seen)
    }

    fn scratch_dir(name: &str) -> PathBuf {
        let base = std::env::var_os("TEST_TMPDIR").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
        let directory = base.join(format!("acme-app-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    /// M001's 2026-07 screen, loaded and laid out, with `seam` as its prop.
    fn loaded_july_screen(runtime: &Runtime, origin: &str, probe: &Probe, seam: Seam) -> DioxusDocument {
        loaded_screen(runtime, origin, probe, seam, "2026-07")
    }

    /// M001's `period` screen, loaded and laid out, with `seam` as its prop.
    fn loaded_screen(runtime: &Runtime, origin: &str, probe: &Probe, seam: Seam, period: &str) -> DioxusDocument {
        let mut doc = document(AppProps {
            start: Route::parse(&format!("/m/M001/{period}.html")).unwrap(),
            api: Api::new(origin).unwrap(),
            probe: probe.clone(),
            follow_refresh: false,
            seam,
        });
        doc.initial_build();
        runtime
            .block_on(run_until(&mut doc, |_| probe.state().screen.is_some(), "screen"))
            .unwrap();
        assert_eq!(probe.state().screen, Some(Ok(())));
        doc.resolve(0.0);
        doc
    }

    #[test]
    fn a_press_answers_with_the_seam_prop_not_the_environment() {
        let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let _entered = runtime.enter();
        let (_open, gate) = watch::channel(true);
        let (origin, seen) = runtime.block_on(ingress(gate));
        let leftover = scratch_dir("seam").join("leftover.csv");
        // The window's case: a path left in the environment, the prop says
        // the dialog was cancelled. The prop decides. The variable is set for
        // the whole test process while this test runs: no other test sets it,
        // and none reads it (only headless::run does, which no test calls).
        std::env::set_var(SAVE_PATH_ENV, &leftover);
        let probe = Probe::default();
        let mut doc = loaded_july_screen(&runtime, &origin, &probe, Seam::Cancel);
        click(&mut doc, "a.button").unwrap();
        let pressed = runtime.block_on(run_until(&mut doc, |_| probe.state().press.is_some(), "press"));
        std::env::remove_var(SAVE_PATH_ENV);
        pressed.unwrap();
        assert_eq!(probe.state().press, Some(Outcome::Cancelled));
        assert!(!leftover.exists());
        assert!(!seen.lock().unwrap().iter().any(|path| path.ends_with(".csv")), "{seen:?}");
    }

    /// Clicks the inline link `selector` selects, which has no box of its
    /// own to aim at: at the first point of its parent's box that hits it.
    fn click_link(doc: &mut DioxusDocument, selector: &str) {
        let id = doc.query_selector(selector).unwrap().unwrap();
        let parent = doc.get_node(doc.get_node(id).unwrap().parent.unwrap()).unwrap();
        let origin = parent.absolute_position(0.0, 0.0);
        let size = parent.final_layout.size;
        let points = (0..size.height as u32)
            .flat_map(|y| (0..size.width as u32).map(move |x| (origin.x + x as f32, origin.y + y as f32)));
        let (x, y) = points.into_iter().find(|&(x, y)| hits(doc, x, y, id)).expect(selector);
        click_at(doc, x, y);
    }

    /// Whether `doc` shows M001's `period` screen.
    fn shows(doc: &DioxusDocument, period: &str) -> bool {
        html::document(doc).contains(&format!("<h2>Settlement summary — {period}</h2>"))
    }

    #[test]
    fn a_press_that_ends_on_another_screen_shows_on_its_own_screen_only() {
        let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let _entered = runtime.enter();
        let (open, gate) = watch::channel(false);
        let (origin, seen) = runtime.block_on(ingress(gate));
        let requests = || seen.lock().unwrap().iter().filter(|path| *path == "/m/M001/2026-07.csv").count();
        let path = scratch_dir("elsewhere").join("s.csv");
        let saved = format!("<p role=\"status\">Saved 8 bytes to {}.</p>", path.display());
        let probe = Probe::default();
        let mut doc = loaded_july_screen(&runtime, &origin, &probe, Seam::Path(path.clone()));
        // Press on 2026-07, and while its statement is held back, move on
        // to 2026-08.
        click(&mut doc, "a.button").unwrap();
        click_link(&mut doc, "nav a[href='2026-08.html']");
        runtime.block_on(run_until(&mut doc, |doc| shows(doc, "2026-08"), "2026-08")).unwrap();
        assert_eq!(requests(), 1, "{seen:?}");
        // The press ends there: 2026-08 says nothing of it.
        open.send(true).unwrap();
        runtime
            .block_on(run_until(&mut doc, |_| probe.state().press.is_some(), "press"))
            .unwrap();
        assert_eq!(probe.state().press, Some(Outcome::Saved { path, bytes: 8 }));
        let screen = html::document(&doc);
        assert!(shows(&doc, "2026-08"), "{screen}");
        assert!(!screen.contains("role=\"status\""), "{screen}");
        // Back on 2026-07, its outcome is there.
        doc.resolve(0.0);
        click_link(&mut doc, "nav a[href='2026-07.html']");
        runtime.block_on(run_until(&mut doc, |doc| shows(doc, "2026-07"), "2026-07")).unwrap();
        let screen = html::document(&doc);
        assert!(screen.contains(&saved), "{screen}");
        // A new press there clears it while its statement is held back, and
        // then shows its own.
        open.send(false).unwrap();
        doc.resolve(0.0);
        click(&mut doc, "a.button").unwrap();
        let cleared = |doc: &DioxusDocument| !html::document(doc).contains("role=\"status\"");
        runtime.block_on(run_until(&mut doc, cleared, "cleared")).unwrap();
        open.send(true).unwrap();
        runtime
            .block_on(run_until(&mut doc, |doc| html::document(doc).contains(&saved), "second outcome"))
            .unwrap();
        assert_eq!(requests(), 2, "{seen:?}");
    }

    /// What the nav draws on its line, left to right: each piece of its own
    /// text ("Period:", "·") and each element in it, as (node, left, right,
    /// baseline) in document pixels, spaces left out; and how wide a space
    /// is. Read from the layout Blitz paints from, since a hit test gives a
    /// point between two items to the next one.
    fn nav_line(doc: &DioxusDocument) -> (Vec<(usize, f32, f32, f32)>, f32) {
        let nav_id = doc.query_selector("nav").unwrap().expect("nav");
        let nav = doc.get_node(nav_id).unwrap();
        let at = nav.absolute_position(0.0, 0.0);
        let (padding, border) = (nav.final_layout.padding, nav.final_layout.border);
        let (x, y) = (at.x + padding.left + border.left, at.y + padding.top + border.top);
        let text = nav.element_data().unwrap().inline_layout_data.as_ref().unwrap();
        let (scale, line) = (text.layout.scale(), text.layout.lines().next().expect("a line"));
        let baseline = y + line.metrics().baseline / scale;
        let (mut drawn, mut space) = (Vec::new(), None);
        for run in line.runs() {
            for cluster in run.visual_clusters() {
                if text.text[cluster.text_range()].trim().is_empty() {
                    space.get_or_insert(cluster.advance() / scale);
                    continue;
                }
                let left = x + cluster.visual_offset().unwrap() / scale;
                drawn.push((cluster.first_style().brush.id, left, left + cluster.advance() / scale, baseline));
            }
        }
        // An element laid out as an inline box (4ffe914 made the links so)
        // draws its own line.
        for &id in &nav.children {
            let child = doc.get_node(id).unwrap();
            let Some(own) = child.element_data().and_then(|data| data.inline_layout_data.as_ref()) else {
                continue;
            };
            let (at, own_line) = (child.absolute_position(0.0, 0.0), own.layout.lines().next().unwrap());
            let own_baseline = at.y + own_line.metrics().baseline / own.layout.scale();
            drawn.push((id, at.x, at.x + child.final_layout.size.width, own_baseline));
        }
        drawn.sort_by(|a, b| a.1.total_cmp(&b.1));
        // One piece per run of clusters of the same node.
        drawn.dedup_by(|next, piece| {
            let same = next.0 == piece.0;
            if same {
                piece.2 = next.2;
            }
            same
        });
        (drawn, space.expect("a space"))
    }

    #[test]
    fn the_period_nav_is_spaced_and_aligned_as_on_the_web() {
        let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let _entered = runtime.enter();
        let (_open, gate) = watch::channel(true);
        let (origin, _seen) = runtime.block_on(ingress(gate));
        // components.css's `nav a { margin-right: .8em }` at 16 px.
        let margin = 12.8;
        let (current, all) = ("nav strong", "nav a[href='../../']");
        let (july, august, september) =
            ("nav a[href='2026-07.html']", "nav a[href='2026-08.html']", "nav a[href='2026-09.html']");
        // The web's markup, which the window copies, on the first period:
        // `Period: <strong>2026-07</strong> <a>2026-08</a><a>2026-09</a> ·
        // <a>all merchants</a>`, the current period moving along on the
        // others. Each gap between two drawn pieces, as the margins and
        // spaces a browser leaves there: a space where the markup has
        // whitespace (a run of it collapses to one), a margin after a link.
        let pages = [
            ("2026-07", [current, august, september], [(0., 1.), (0., 1.), (1., 0.), (1., 1.), (0., 1.)]),
            ("2026-08", [july, current, september], [(0., 1.), (1., 0.), (0., 1.), (1., 1.), (0., 1.)]),
            ("2026-09", [july, august, current], [(0., 1.), (1., 0.), (1., 0.), (0., 1.), (0., 1.)]),
        ];
        for (period, periods, gaps) in pages {
            let probe = Probe::default();
            let doc = loaded_screen(&runtime, &origin, &probe, Seam::Cancel, period);
            let id = |selector: &str| doc.query_selector(selector).unwrap().expect(selector);
            let nav = id("nav");
            let order = [nav, id(periods[0]), id(periods[1]), id(periods[2]), nav, id(all)];
            let (line, space) = nav_line(&doc);
            assert_eq!(line.iter().map(|piece| piece.0).collect::<Vec<_>>(), order, "{period}: {line:?}");
            for (i, (margins, spaces)) in gaps.into_iter().enumerate() {
                let gap = line[i + 1].1 - line[i].2;
                let want = margins * margin + spaces * space;
                assert!((gap - want).abs() < 1.0, "{period}: gap {i} is {gap} px, not {want}: {line:?}");
            }
            // And on one line: a link raised off it reads as run into the
            // bold period before it.
            for piece in &line {
                assert!((piece.3 - line[0].3).abs() < 0.5, "{period}: not on one baseline: {line:?}");
            }
        }
    }

    #[test]
    fn the_status_line_belongs_to_its_screen() {
        let mut outcomes = Outcomes::new();
        outcomes.insert(("M001".to_owned(), "2026-07".to_owned()), Outcome::Failed("x".to_owned()));
        outcomes.insert(("M001".to_owned(), "2026-08".to_owned()), Outcome::Cancelled);
        assert_eq!(status_line(&outcomes, "M001", "2026-07"), Some("Download failed: x".to_owned()));
        assert_eq!(status_line(&outcomes, "M001", "2026-08"), None);
        assert_eq!(status_line(&outcomes, "M002", "2026-07"), None);
        assert_eq!(status_line(&Outcomes::new(), "M001", "2026-07"), None);
    }
}
