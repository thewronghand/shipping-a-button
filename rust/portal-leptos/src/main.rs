//! portal-leptos (Chapter 5, S-06; D1): the HTML inside portal-next's three
//! Suspense holes, rendered with Leptos on the server. portal-next stays the
//! shell (PPR static shell, streaming SSR, README C-15); each hole's server
//! component calls one route here inside the mesh and inserts the `html` it
//! gets back. Each route reads what that hole read before (settlement's
//! summary or daily figures, counter's count), so a hole is still one read,
//! and an upstream failure is answered with the kernel's mapped status
//! (`upstream`: 404, 503 or 502), which portal-next's `getJson` turns into
//! the same hole failure as before.

mod markup;

use std::collections::HashMap;
use std::sync::Arc;

use acme_kernel::figures::{Day, PeriodSummary};
use acme_kernel::http::{
    get_json, handler, json, ready_now, require_get, require_get_method, serve, utc_timestamp,
    Request, Response,
};
use acme_kernel::validation::{matches, MERCHANT, PERIOD};
use acme_kernel::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Eq)]
enum Hole {
    Summary,
    Daily,
    Counter,
}

/// `/internal/m/(M\d{3})/(\d{4}-\d{2})/(summary|daily|counter)`: settlement's
/// figure paths, plus `counter`.
fn hole_route(path: &str) -> Option<(&str, &str, Hole)> {
    let mut parts = path.strip_prefix("/internal/m/")?.split('/');
    let (merchant_id, period, hole) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !matches(merchant_id, MERCHANT) || !matches(period, PERIOD) {
        return None;
    }
    let hole = match hole {
        "summary" => Hole::Summary,
        "daily" => Hole::Daily,
        "counter" => Hole::Counter,
        _ => return None,
    };
    Some((merchant_id, period, hole))
}

/// What a hole gets back: the HTML to insert.
#[derive(Serialize)]
struct Fragment {
    html: String,
}

/// The daily hole also gets each day's payout for the chart beside the
/// table, which stays React (S-03) and scales them itself (`barHeights`).
/// Each sits under the key `payout`, so portal-next's `parseJson` reads it
/// as BigInt, as it read settlement's days.
#[derive(Serialize)]
struct DailyFragment {
    html: String,
    days: Vec<Payout>,
}

#[derive(Serialize)]
struct Payout {
    payout: i64,
}

/// counter's body (`Counter`).
#[derive(Deserialize)]
struct CounterBody {
    total: u64,
    by_merchant: HashMap<String, u64>,
}

struct Origins {
    settlement: String,
    counter: String,
}

fn rendering(message: String) -> Error {
    Error::new(format!("Rendering failed: {message}"))
}

fn daily_html(days: &[Day]) -> std::result::Result<String, String> {
    markup::daily(days.iter().map(|day| markup::DayFigures {
        date: &day.date,
        settlement_date: &day.settlement_date,
        transactions: day.transactions,
        amount: day.amount,
        fee: day.fee,
        payout: day.payout,
    }))
}

fn summary_html(summary: &PeriodSummary) -> std::result::Result<String, String> {
    markup::summary(
        summary.transactions,
        summary.amount,
        summary.fee,
        summary.payout,
    )
}

fn counter_html(counter: &CounterBody, merchant_id: &str, clock: &str) -> String {
    let mine = counter.by_merchant.get(merchant_id).copied().unwrap_or(0);
    markup::counter(mine, counter.total, clock)
}

async fn respond(origins: Arc<Origins>, request: Request, response: Response) -> Result<()> {
    require_get(&request)?;
    let path = request.path();
    let Some((merchant_id, period, hole)) = hole_route(&path) else {
        return Err(Error::http(404, "not found"));
    };
    let figures = format!("/internal/m/{merchant_id}/{period}");
    match hole {
        Hole::Summary => {
            let summary: PeriodSummary =
                get_json(&origins.settlement, &format!("{figures}/summary")).await?;
            let html = summary_html(&summary).map_err(rendering)?;
            json(&response, &Fragment { html }, 200).await;
        }
        Hole::Daily => {
            let days: Vec<Day> = get_json(&origins.settlement, &format!("{figures}/daily")).await?;
            let html = daily_html(&days).map_err(rendering)?;
            let days = days
                .iter()
                .map(|day| Payout { payout: day.payout })
                .collect();
            json(&response, &DailyFragment { html, days }, 200).await;
        }
        Hole::Counter => {
            let counter: CounterBody = get_json(&origins.counter, "/internal/counter").await?;
            let html = counter_html(&counter, merchant_id, &utc_timestamp());
            json(&response, &Fragment { html }, 200).await;
        }
    }
    Ok(())
}

fn origin(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_owned())
}

#[tokio::main]
async fn main() {
    // portal-next's defaults for the same two upstreams.
    let origins = Arc::new(Origins {
        settlement: origin(
            "SETTLEMENT_URL",
            "http://settlement.acme.svc.cluster.local:8080",
        ),
        counter: origin("COUNTER_URL", "http://counter.acme.svc.cluster.local:8080"),
    });
    // Nothing to replay or connect: ready once listening. Whether settlement
    // and counter are ready is portal-next's admission check, as before.
    serve(
        handler(move |request, response| respond(Arc::clone(&origins), request, response)),
        ready_now(|| true),
        async {},
        require_get_method(),
        || {},
    )
    .await
}

#[cfg(test)]
mod contract;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hole_routes_take_a_merchant_and_a_period() {
        assert_eq!(
            hole_route("/internal/m/M001/2026-07/summary"),
            Some(("M001", "2026-07", Hole::Summary))
        );
        assert_eq!(
            hole_route("/internal/m/M018/2026-09/daily"),
            Some(("M018", "2026-09", Hole::Daily))
        );
        assert_eq!(
            hole_route("/internal/m/M005/2026-08/counter"),
            Some(("M005", "2026-08", Hole::Counter))
        );
        for path in [
            "/internal/m/M001/2026-07/statement.csv",
            "/internal/m/M001/2026-07/summary/",
            "/internal/m/m001/2026-07/summary",
            "/internal/m/M001/2026-7/daily",
            "/internal/m/M001/./2026-07/daily",
            "/internal/m/M001/2026-07",
            "/internal/counter",
            "/m/M001/2026-07/summary",
        ] {
            assert_eq!(hole_route(path), None, "{path}");
        }
    }

    #[test]
    fn a_merchant_without_presses_reads_zero() {
        let counter = CounterBody {
            total: 3,
            by_merchant: HashMap::from([("M001".to_owned(), 3)]),
        };
        let html = counter_html(&counter, "M002", "2026-12-08 06:21:48 UTC");
        assert!(html.contains("pressed <strong>0</strong> times"), "{html}");
        assert!(html.contains("<strong>3</strong> times in total"), "{html}");
    }
}
