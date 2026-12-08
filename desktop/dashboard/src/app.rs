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
use std::rc::Rc;

use dioxus::prelude::*;

use crate::api::{Api, Counter, Day, Merchant, Summary};
use crate::figures::{commify, fee_rate_bp, percent};
use crate::route::Route;
use crate::save::{self, Outcome, Seam};

const STYLE: &str = concat!(
    include_str!("../../../services/design-system/styles/tokens.css"),
    include_str!("../../../services/design-system/styles/components.css"),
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

/// Moves to another screen, as following a link does.
#[derive(Clone, Copy)]
struct Navigator {
    route: Signal<Route>,
    status: Signal<Option<Outcome>>,
}

impl Navigator {
    fn go(mut self, target: Route) {
        self.status.set(None);
        self.route.set(target);
    }
}

/// `start`: the first screen. `follow_refresh`: follow the merchant screen's
/// meta refresh, as a browser does (the window); the headless dump leaves it
/// unfollowed, as tools/parity.ts reads the web page.
#[component]
pub fn App(start: Route, api: Api, probe: Probe, follow_refresh: bool) -> Element {
    let route = use_signal(|| start.clone());
    let status = use_signal(|| None::<Outcome>);
    let navigator = Navigator { route, status };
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
        let mut status = status;
        spawn(async move {
            let file_name = format!("acme-statement-{merchant}-{period}.csv");
            let outcome = save::press(Seam::from_env().choose(file_name), || api.statement(&merchant, &period)).await;
            probe.press(outcome.clone());
            status.set(Some(outcome));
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
                    let message = status.read().as_ref().and_then(Outcome::message);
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
