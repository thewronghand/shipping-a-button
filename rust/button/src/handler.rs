//! Port of `services/button/src/handler.ts`: a canonical statement GET
//! answers the CSV, and only a response the OS accepted in full counts as a
//! press.

use std::sync::Arc;

use acme_kernel::events::ButtonPressed;
use acme_kernel::http::{handler, require_get, BoxFuture, Handler};
use acme_kernel::time::iso_timestamp_now;
use acme_kernel::validation::{matches, MERCHANT, PERIOD};
use acme_kernel::{Error, Result};
use bytes::Bytes;

/// The statement bytes of a merchant and period.
pub type Statement = Arc<dyn Fn(String, String) -> BoxFuture<Result<Bytes>> + Send + Sync>;
/// Publishes one press under its Kafka key.
pub type Publish = Arc<dyn Fn(ButtonPressed, String) -> BoxFuture<Result<()>> + Send + Sync>;

/// `/^\/m\/(M\d{3})\/(\d{4}-\d{2})\.csv$/` (`\d` without the `u` flag is an
/// ASCII digit).
fn csv_route(path: &str) -> Option<(&str, &str)> {
    let (merchant_id, file) = path.strip_prefix("/m/")?.split_once('/')?;
    let period = file.strip_suffix(".csv")?;
    (matches(merchant_id, MERCHANT) && matches(period, PERIOD)).then_some((merchant_id, period))
}

/// `buttonHandler(statement, publish)`.
pub fn button_handler(statement: Statement, publish: Publish) -> Handler {
    handler(move |request, response| {
        let (statement, publish) = (Arc::clone(&statement), Arc::clone(&publish));
        async move {
            require_get(&request)?;
            let path = request.path();
            let Some((merchant_id, period)) = csv_route(&path) else {
                return Err(Error::http(404, "not found"));
            };
            let (merchant_id, period) = (merchant_id.to_owned(), period.to_owned());
            let bytes = statement(merchant_id.clone(), period.clone()).await?;
            let disposition =
                format!("attachment; filename=\"acme-statement-{merchant_id}-{period}.csv\"");
            let written = response
                .write(
                    200,
                    bytes,
                    "text/csv; charset=utf-8",
                    &[("Content-Disposition", &disposition)],
                )
                .await;
            if written {
                let event_id = uuid::Uuid::new_v4().to_string();
                let event = ButtonPressed::new(event_id, merchant_id, period, iso_timestamp_now());
                // Keyed by merchant, as main.ts published it
                // (`events.publish(topics.pressed, event, event.merchant_id)`).
                let key = event.merchant_id.clone();
                publish(event, key).await?;
            }
            Ok(())
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::net::SocketAddr;
    use std::sync::Mutex;
    use std::time::Duration;

    use acme_kernel::http::{ready_now, require_get_method, HttpServers};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio::sync::{oneshot, Notify};

    // A raw HTTP/1.1 exchange: the request bytes, then everything until the
    // server closes.
    async fn exchange(address: SocketAddr, request: &str) -> String {
        let mut stream = TcpStream::connect(address).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut reply = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut reply))
            .await
            .expect("connection closes")
            .unwrap();
        String::from_utf8(reply).unwrap()
    }

    fn get(path: &str) -> String {
        format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n")
    }

    fn header<'a>(reply: &'a str, name: &str) -> Option<&'a str> {
        reply
            .split("\r\n\r\n")
            .next()?
            .split("\r\n")
            .find_map(|line| {
                let (key, value) = line.split_once(": ")?;
                key.eq_ignore_ascii_case(name).then_some(value)
            })
    }

    // handler.test.ts "only a successfully written, canonical GET publishes a
    // press; long queries count".
    #[tokio::test]
    async fn only_a_written_canonical_get_publishes_a_press() {
        let events = Arc::new(Mutex::new(Vec::<(ButtonPressed, String)>::new()));
        let started = Arc::new(Notify::new());
        let release = Arc::new(Mutex::new(None::<oneshot::Sender<()>>));
        let statement: Statement = {
            let (started, release) = (Arc::clone(&started), Arc::clone(&release));
            Arc::new(move |merchant_id, _period| {
                let (started, release) = (Arc::clone(&started), Arc::clone(&release));
                Box::pin(async move {
                    if merchant_id == "M999" {
                        return Err(Error::http(404, "not found"));
                    }
                    if merchant_id == "M002" {
                        let (sender, receiver) = oneshot::channel();
                        *release.lock().unwrap() = Some(sender);
                        started.notify_one();
                        let _ = receiver.await;
                    }
                    Ok(Bytes::from_static(b"statement\n"))
                })
            })
        };
        let publish: Publish = {
            let events = Arc::clone(&events);
            Arc::new(move |event, key| {
                events.lock().unwrap().push((event, key));
                Box::pin(async { Ok(()) })
            })
        };
        let mut servers = HttpServers::bind(
            "127.0.0.1:0".parse().unwrap(),
            "127.0.0.1:0".parse().unwrap(),
            button_handler(statement, publish),
            ready_now(|| true),
            require_get_method(),
        )
        .await
        .unwrap();
        let address = servers.application;
        for suffix in [String::new(), format!("?q={}", "x".repeat(6_000))] {
            let reply = exchange(address, &get(&format!("/m/M001/2026-07.csv{suffix}"))).await;
            assert!(reply.starts_with("HTTP/1.1 200 "), "{reply}");
            assert_eq!(
                header(&reply, "content-type"),
                Some("text/csv; charset=utf-8")
            );
            assert_eq!(
                header(&reply, "content-disposition"),
                Some("attachment; filename=\"acme-statement-M001-2026-07.csv\"")
            );
            assert!(reply.ends_with("\r\n\r\nstatement\n"), "{reply}");
        }
        for path in [
            "/M/M001/2026-07.csv",
            "/m/m001/2026-07.csv",
            "/m/M001/2026-07.CSV",
            "/m/M001/2026-07.csv/",
            "/m/M999/2026-07.csv",
            "/m/M001/./2026-07.csv",
        ] {
            let reply = exchange(address, &get(path)).await;
            assert!(reply.starts_with("HTTP/1.1 404 "), "{path}: {reply}");
        }
        let reply = exchange(
            address,
            "POST /m/M001/2026-07.csv HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n",
        )
        .await;
        assert!(reply.starts_with("HTTP/1.1 405 "), "{reply}");
        // A client that resets while the statement is fetched gets nothing,
        // and nothing is counted.
        let mut socket = TcpStream::connect(address).await.unwrap();
        let reached = started.notified();
        socket
            .write_all(get("/m/M002/2026-07.csv").as_bytes())
            .await
            .unwrap();
        reached.await;
        socket.set_zero_linger().unwrap();
        drop(socket);
        tokio::time::sleep(Duration::from_millis(20)).await;
        if let Some(release) = release.lock().unwrap().take() {
            let _ = release.send(());
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
        let events = events.lock().unwrap().clone();
        assert_eq!(events.len(), 2);
        assert!(events
            .iter()
            .all(|(event, key)| event.merchant_id == "M001" && key == "M001"));
        let ids: HashSet<&str> = events
            .iter()
            .map(|(event, _)| event.event_id.as_str())
            .collect();
        assert_eq!(ids.len(), 2);
        servers.close().await;
    }

    #[test]
    fn csv_routes_match_the_node_pattern() {
        assert_eq!(csv_route("/m/M001/2026-07.csv"), Some(("M001", "2026-07")));
        for path in [
            "/m/M001/2026-07.csv/x",
            "/m/M001/x/2026-07.csv",
            "/m/M0011/2026-07.csv",
        ] {
            assert_eq!(csv_route(path), None, "{path}");
        }
    }

    /// testdata/contract/events.json's key for `file`.
    fn pinned_key(file: &str) -> String {
        let contract: serde_json::Value =
            serde_json::from_str(include_str!("../../../testdata/contract/events.json")).unwrap();
        contract
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["file"] == file)
            .and_then(|entry| entry["key"].as_str())
            .unwrap_or_else(|| panic!("{file} is not in events.json"))
            .to_owned()
    }

    // testdata/contract/events/ButtonPressed.json: button is the only producer
    // since Chapter 5, so its bytes and key are pinned here. The handler builds
    // the press with ButtonPressed::new; main.rs keys it by its merchant.
    #[test]
    fn presses_are_written_as_the_contract_pins_them() {
        let press = ButtonPressed::new(
            "00000000-0000-4000-8000-000000000001".to_owned(),
            "M001".to_owned(),
            "2026-07".to_owned(),
            "2026-10-21T00:00:00.000Z".to_owned(),
        );
        assert_eq!(pinned_key("events/ButtonPressed.json"), press.merchant_id);
        assert_eq!(
            acme_kernel::json::stringify(&acme_kernel::events::Event::ButtonPressed(press)),
            include_str!("../../../testdata/contract/events/ButtonPressed.json")
        );
    }
}
