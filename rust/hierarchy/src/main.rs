//! hierarchy: the port of `services/hierarchy/src/main.ts`. It projects the
//! node and edge topics into Neo4j and Dgraph and serves the merchant
//! hierarchy to api-edge.

mod graphs;
mod retry;

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use acme_kernel::events::{topics, Event};
use acme_kernel::http::{
    cached_readiness, handler, json, require_get, require_get_method, serve, Ready, Request,
    Response,
};
use acme_kernel::kafka::{Abort, Apply, Projection};
use acme_kernel::validation::{matches, MERCHANT};
use acme_kernel::{Error, Result};

use crate::graphs::{Graphs, Neo4j};
use crate::retry::StoreRetry;

type Store = Graphs<Neo4j>;

/// `/internal/m/(M\d{3})`.
fn merchant_route(path: &str) -> Option<&str> {
    path.strip_prefix("/internal/m/")
        .filter(|merchant_id| matches(merchant_id, MERCHANT))
}

async fn respond(graphs: &Store, request: Request, response: Response) -> Result<()> {
    require_get(&request)?;
    let path = request.path();
    if path == "/internal/merchants" {
        json(&response, &graphs.merchants(None).await?, 200).await;
        return Ok(());
    }
    if let Some(merchant_id) = merchant_route(&path) {
        let merchants = graphs.merchants(Some(merchant_id)).await?;
        let Some(merchant) = merchants.first() else {
            return Err(Error::http(404, "not found"));
        };
        json(&response, merchant, 200).await;
        return Ok(());
    }
    Err(Error::http(404, "not found"))
}

#[tokio::main]
async fn main() {
    let neo4j_url = std::env::var("NEO4J_URL")
        .unwrap_or_else(|_| "bolt://neo4j.acme-data.svc.cluster.local:7687".to_owned());
    let dgraph_url = std::env::var("DGRAPH_URL")
        .unwrap_or_else(|_| "http://dgraph.acme-data.svc.cluster.local:8080".to_owned());
    let driver = match Neo4j::connect(&neo4j_url).await {
        Ok(driver) => driver,
        Err(error) => {
            println!("{error}");
            std::process::exit(1);
        }
    };
    let graphs: Arc<Store> = Arc::new(Graphs::new(driver, dgraph_url));
    let abort = Abort::new();
    let projection: Arc<OnceLock<Arc<Projection>>> = Arc::new(OnceLock::new());
    let graph_ready = {
        let graphs = Arc::clone(&graphs);
        cached_readiness(
            move || {
                let graphs = Arc::clone(&graphs);
                async move { Ok(graphs.healthy().await) }
            },
            Duration::from_millis(2_000),
        )
    };
    // Start probes while stores initialize/retry so liveness does not turn a
    // temporary store outage into a hierarchy crash loop.
    let startup = tokio::spawn({
        let (graphs, abort, projection) =
            (Arc::clone(&graphs), abort.clone(), Arc::clone(&projection));
        async move {
            let started = async {
                let retry = StoreRetry {
                    signal: Some(abort.clone()),
                    ..StoreRetry::default()
                };
                graphs.initialize(&retry).await?;
                let apply: Apply = Arc::new(move |event: Event| {
                    let (graphs, retry) = (Arc::clone(&graphs), retry.clone());
                    Box::pin(async move {
                        match event {
                            Event::EdgeAdded(_)
                            | Event::DistributorRegistered(_)
                            | Event::AgencyRegistered(_)
                            | Event::MerchantRegistered(_) => graphs.apply(&event, &retry).await,
                            _ => Err(Error::new("Unexpected hierarchy event")),
                        }
                    })
                });
                let started =
                    Projection::start("hierarchy", &[topics::NODES, topics::EDGES], apply).await?;
                let _ = projection.set(started);
                Ok::<(), Error>(())
            }
            .await;
            if let Err(error) = started {
                if !abort.is_aborted() {
                    println!("{error}");
                    std::process::exit(1);
                }
            }
        }
    });
    let ready: Ready = {
        let projection = Arc::clone(&projection);
        Arc::new(move || {
            if projection
                .get()
                .is_some_and(|projection| projection.ready())
            {
                graph_ready()
            } else {
                Box::pin(async { false })
            }
        })
    };
    let cleanup = {
        let (projection, graphs) = (Arc::clone(&projection), Arc::clone(&graphs));
        async move {
            // Stop the projection first, so an apply cut short by the abort
            // below does not count as a failed application.
            let mut stopping = projection
                .get()
                .cloned()
                .map(|running| Box::pin(async move { running.stop().await }));
            let mut stopped = false;
            if let Some(stopping) = stopping.as_mut() {
                stopped = tokio::select! {
                    biased;
                    () = stopping => true,
                    () = std::future::ready(()) => false,
                };
            }
            abort.abort(Error::new("This operation was aborted"));
            let _ = startup.await;
            match stopping {
                Some(stopping) if !stopped => stopping.await,
                Some(_) => {}
                None => {
                    if let Some(running) = projection.get() {
                        running.stop().await;
                    }
                }
            }
            graphs.close().await;
        }
    };
    let handler = handler(move |request, response| {
        let graphs = Arc::clone(&graphs);
        async move { respond(&graphs, request, response).await }
    });
    serve(handler, ready, cleanup, require_get_method(), || {}).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merchant_route_matches_the_typescript_pattern() {
        assert_eq!(merchant_route("/internal/m/M001"), Some("M001"));
        for path in [
            "/internal/m/M01",
            "/internal/m/M0001",
            "/internal/m/m001",
            "/internal/m/M001/",
            "/internal/merchants",
        ] {
            assert_eq!(merchant_route(path), None, "{path}");
        }
    }
}
