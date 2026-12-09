//! counter: the port of `services/counter/src/main.ts`. It replays
//! interaction.button-pressed.v1 from the beginning and serves the count on
//! /internal/counter.

mod projection;

use std::sync::{Arc, Mutex, MutexGuard};

use acme_kernel::events::{topics, Event};
use acme_kernel::http::{
    handler, json, ready_now, require_get, require_get_method, serve, Request, Response,
};
use acme_kernel::kafka::{Apply, Projection};
use acme_kernel::{Error, Result};

use crate::projection::{PressCounter, PRESS_DEDUPE_WINDOW};

fn lock(counter: &Mutex<PressCounter>) -> MutexGuard<'_, PressCounter> {
    counter
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn apply(counter: &Mutex<PressCounter>, event: Event) -> Result<()> {
    let Event::ButtonPressed(event) = event else {
        return Err(Error::new("Unexpected counter event"));
    };
    lock(counter).apply(&event);
    Ok(())
}

async fn respond(
    counter: Arc<Mutex<PressCounter>>,
    request: Request,
    response: Response,
) -> Result<()> {
    require_get(&request)?;
    if request.path() != "/internal/counter" {
        return Err(Error::http(404, "not found"));
    }
    let value = lock(&counter).value().clone();
    json(&response, &value, 200).await;
    Ok(())
}

#[tokio::main]
async fn main() {
    let counter = match PressCounter::new(PRESS_DEDUPE_WINDOW) {
        Ok(counter) => Arc::new(Mutex::new(counter)),
        Err(error) => {
            println!("{error}");
            std::process::exit(1);
        }
    };
    let applying = Arc::clone(&counter);
    let step: Apply = Arc::new(move |event| {
        let result = apply(&applying, event);
        Box::pin(async move { result })
    });
    // Node: the projection starts before the servers listen.
    let projection = match Projection::start("counter", &[topics::PRESSED], step).await {
        Ok(projection) => projection,
        Err(error) => {
            println!("{error}");
            std::process::exit(1);
        }
    };
    let ready = {
        let projection = Arc::clone(&projection);
        ready_now(move || projection.ready())
    };
    serve(
        handler(move |request, response| respond(Arc::clone(&counter), request, response)),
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
    fn only_presses_are_counted() {
        let counter = Mutex::new(PressCounter::new(PRESS_DEDUPE_WINDOW).unwrap());
        let hovered = Event::Beacon(acme_kernel::events::BeaconEvent::new(
            acme_kernel::events::BeaconType::ButtonHovered,
            "h".to_owned(),
            "2026-10-21T00:00:00.000Z".to_owned(),
            None,
            None,
        ));
        assert_eq!(
            apply(&counter, hovered).unwrap_err().message(),
            "Unexpected counter event"
        );
        assert_eq!(lock(&counter).value().total, 0);
    }
}
