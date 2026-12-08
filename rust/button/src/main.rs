//! button: the port of `services/button/src/main.ts`. It serves
//! /m/<mid>/<period>.csv from settlement's statement and publishes a
//! ButtonPressed event for each response written in full.

mod handler;

use std::sync::Arc;

use acme_kernel::events::{topics, Event};
use acme_kernel::http::{ready_now, require_get_method, serve, upstream};
use acme_kernel::kafka::Publisher;

use crate::handler::{button_handler, Publish, Statement};

#[tokio::main]
async fn main() {
    // Node: the publisher starts (topics ensured, producer connected) before
    // the servers listen.
    let events = match Publisher::start("button").await {
        Ok(events) => events,
        Err(error) => {
            println!("{error}");
            std::process::exit(1);
        }
    };
    let settlement = std::env::var("SETTLEMENT_URL")
        .unwrap_or_else(|_| "http://settlement.acme.svc.cluster.local:8080".to_owned());
    let statement: Statement = Arc::new(move |merchant_id, period| {
        let settlement = settlement.clone();
        Box::pin(async move {
            upstream(
                &settlement,
                &format!("/internal/m/{merchant_id}/{period}/statement.csv"),
            )
            .await
        })
    });
    let publish: Publish = {
        let events = Arc::clone(&events);
        Arc::new(move |event| {
            let events = Arc::clone(&events);
            Box::pin(async move {
                let key = event.merchant_id.clone();
                events
                    .publish(topics::PRESSED, &Event::ButtonPressed(event), Some(&key))
                    .await
            })
        })
    };
    let ready = {
        let events = Arc::clone(&events);
        ready_now(move || events.ready())
    };
    let stopping = Arc::clone(&events);
    serve(
        button_handler(statement, publish),
        ready,
        async move { stopping.stop().await },
        require_get_method(),
        move || events.begin_shutdown(),
    )
    .await
}
