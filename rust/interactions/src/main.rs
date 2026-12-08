//! interactions: the port of `services/interactions/src/main.ts`. It takes the
//! browser's hover beacon (POST /i/button-hovered) and publishes it.

mod handler;

use std::sync::Arc;

use acme_kernel::http::{ready_now, serve};
use acme_kernel::kafka::Publisher;

use crate::handler::{interaction_handler, require_interaction_method, Publish};

#[tokio::main]
async fn main() {
    // Node: the publisher starts before the servers listen.
    let events = match Publisher::start("interactions").await {
        Ok(events) => events,
        Err(error) => {
            println!("{error}");
            std::process::exit(1);
        }
    };
    let publish: Publish = {
        let events = Arc::clone(&events);
        Arc::new(move |topic, event, key| {
            let events = Arc::clone(&events);
            Box::pin(async move { events.publish(topic, &event, key.as_deref()).await })
        })
    };
    let ready = {
        let events = Arc::clone(&events);
        ready_now(move || events.ready())
    };
    let stopping = Arc::clone(&events);
    serve(
        interaction_handler(publish),
        ready,
        async move { stopping.stop().await },
        Arc::new(require_interaction_method),
        move || events.begin_shutdown(),
    )
    .await
}
