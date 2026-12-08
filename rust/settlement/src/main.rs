//! settlement: the port of `services/settlement/src/main.ts`. It projects the
//! merchants' rates (hierarchy.nodes.v1) and the ledger
//! (ledger.transactions.v1) into daily figures and serves them to button,
//! portal-next and api-edge inside the mesh.

use std::sync::{Arc, Mutex, MutexGuard};

use acme_kernel::events::{topics, Event};
use acme_kernel::figures::{statement_csv, summarize, Figures, PeriodSummary};
use acme_kernel::http::{
    handler, json, ready_now, require_get, require_get_method, serve, Request, Response,
};
use acme_kernel::kafka::{Apply, Projection};
use acme_kernel::validation::{matches, MERCHANT, PERIOD};
use acme_kernel::{Error, Result};

/// Merchants in Chapter 0's input; the figures are ready with all of them.
const MERCHANTS: usize = 18;

fn lock(figures: &Mutex<Figures>) -> MutexGuard<'_, Figures> {
    figures
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn not_found() -> Error {
    Error::http(404, "not found")
}

#[derive(Debug, PartialEq, Eq)]
enum Action {
    Summary,
    Daily,
    Statement,
}

/// `/^\/internal\/m\/(M\d{3})\/(\d{4}-\d{2})\/(summary|daily|statement\.csv)$/`
/// (`\d` without the `u` flag is an ASCII digit).
fn figure_route(path: &str) -> Option<(&str, &str, Action)> {
    let mut parts = path.strip_prefix("/internal/m/")?.split('/');
    let (merchant_id, period, action) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !matches(merchant_id, MERCHANT) || !matches(period, PERIOD) {
        return None;
    }
    let action = match action {
        "summary" => Action::Summary,
        "daily" => Action::Daily,
        "statement.csv" => Action::Statement,
        _ => return None,
    };
    Some((merchant_id, period, action))
}

/// The projection step: rates and approved transactions; the other node
/// events are not figures.
fn apply(figures: &Mutex<Figures>, event: Event) -> Result<()> {
    match event {
        Event::MerchantRegistered(event) => {
            lock(figures).register_merchant(&event.merchant_id, event.fee_bp)
        }
        Event::TransactionRecorded(event) => lock(figures).record(event.transaction()),
        Event::AgencyRegistered(_) | Event::DistributorRegistered(_) => Ok(()),
        _ => Err(Error::new("Unexpected settlement event")),
    }
}

async fn respond(figures: Arc<Mutex<Figures>>, request: Request, response: Response) -> Result<()> {
    require_get(&request)?;
    let path = request.path();
    if path == "/internal/periods" {
        let periods = lock(&figures).periods();
        json(&response, &serde_json::json!({ "periods": periods }), 200).await;
        return Ok(());
    }
    let (merchant_id, period, action, days) = {
        let figures = lock(&figures);
        let Some((merchant_id, period, action)) = figure_route(&path) else {
            return Err(not_found());
        };
        if !figures.has_merchant(merchant_id) || !figures.periods().iter().any(|p| p == period) {
            return Err(not_found());
        }
        let days = figures.days(merchant_id, period);
        (merchant_id.to_owned(), period.to_owned(), action, days)
    };
    match action {
        Action::Statement => {
            let csv = statement_csv(&days)?;
            response
                .write(200, csv, "text/csv; charset=utf-8", &[])
                .await;
        }
        Action::Daily => {
            json(&response, &days, 200).await;
        }
        Action::Summary => {
            let summary = PeriodSummary::new(&merchant_id, &period, summarize(&days)?);
            json(&response, &summary, 200).await;
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() {
    let figures = Arc::new(Mutex::new(Figures::new()));
    let applying = Arc::clone(&figures);
    let step: Apply = Arc::new(move |event| {
        let result = apply(&applying, event);
        Box::pin(async move { result })
    });
    // Node: the projection starts (topics ensured, end offsets read) before
    // the servers listen.
    let projection =
        match Projection::start("settlement", &[topics::NODES, topics::TRANSACTIONS], step).await {
            Ok(projection) => projection,
            Err(error) => {
                println!("{error}");
                std::process::exit(1);
            }
        };
    let ready = {
        let (projection, figures) = (Arc::clone(&projection), Arc::clone(&figures));
        ready_now(move || {
            projection.ready() && {
                let figures = lock(&figures);
                figures.complete() && figures.merchant_count() == MERCHANTS
            }
        })
    };
    let serving = Arc::clone(&figures);
    serve(
        handler(move |request, response| respond(Arc::clone(&serving), request, response)),
        ready,
        async move { projection.stop().await },
        require_get_method(),
        || {},
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn figure_routes_match_the_node_pattern() {
        assert_eq!(
            figure_route("/internal/m/M001/2026-07/statement.csv"),
            Some(("M001", "2026-07", Action::Statement))
        );
        assert_eq!(
            figure_route("/internal/m/M018/2026-08/summary"),
            Some(("M018", "2026-08", Action::Summary))
        );
        for path in [
            "/internal/m/M001/2026-07/statement.CSV",
            "/internal/m/M001/2026-07/daily/",
            "/internal/m/m001/2026-07/daily",
            "/internal/m/M001/2026-7/daily",
            "/internal/m/M001/./2026-07/daily",
            "/internal/m/M001/2026-07",
            "/internal/periods/x",
        ] {
            assert_eq!(figure_route(path), None, "{path}");
        }
    }

    #[test]
    fn only_rates_and_transactions_change_the_figures() {
        let figures = Mutex::new(Figures::new());
        let pressed = Event::ButtonPressed(acme_kernel::events::ButtonPressed::new(
            "p".to_owned(),
            "M001".to_owned(),
            "2026-07".to_owned(),
            "2026-10-21T00:00:00.000Z".to_owned(),
        ));
        assert_eq!(
            apply(&figures, pressed).unwrap_err().message(),
            "Unexpected settlement event"
        );
        let agency = Event::AgencyRegistered(acme_kernel::events::AgencyRegistered::new(
            "node:A01".to_owned(),
            "A01".to_owned(),
            "Agency".to_owned(),
        ));
        apply(&figures, agency).unwrap();
        assert_eq!(lock(&figures).merchant_count(), 0);
    }
}
