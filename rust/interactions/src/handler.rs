//! Port of `services/interactions/src/handler.ts`: only the hover beacon is
//! public (README C-11); page views and period selections come from
//! portal-next, presses from button.

use std::sync::Arc;

use acme_kernel::events::{topics, BeaconEvent, BeaconType, Event};
use acme_kernel::http::{handler, require_get, BoxFuture, Handler, Request};
use acme_kernel::time::iso_timestamp_now;
use acme_kernel::validation::{identifier, MERCHANT, PERIOD};
use acme_kernel::{Error, Result};

/// `publish(topic, event, key)`.
pub type Publish =
    Arc<dyn Fn(&'static str, Event, Option<String>) -> BoxFuture<Result<()>> + Send + Sync>;

/// `requireInteractionMethod(request)`: POST to the hover beacon, otherwise
/// GET only (405).
pub fn require_interaction_method(request: &Request) -> Result<()> {
    if request.method().as_str() == "POST" && request.path() == "/i/button-hovered" {
        return Ok(());
    }
    require_get(request)
}

/// `interactionHandler(publish)`.
pub fn interaction_handler(publish: Publish) -> Handler {
    handler(move |mut request, response| {
        let publish = Arc::clone(&publish);
        async move {
            require_interaction_method(&request)?;
            if request.method().as_str() == "GET" {
                return Err(Error::http(404, "not found"));
            }
            let input = request.read_json().await?;
            // `input.x === undefined ? undefined : identifier(input.x, …)`: an
            // explicit null is present, and fails.
            let context = || -> Result<(Option<String>, Option<String>)> {
                let merchant_id = input
                    .get("merchant_id")
                    .map(|value| identifier(Some(value), MERCHANT).map(str::to_owned))
                    .transpose()?;
                let period = input
                    .get("period")
                    .map(|value| identifier(Some(value), PERIOD).map(str::to_owned))
                    .transpose()?;
                Ok((merchant_id, period))
            };
            let (merchant_id, period) =
                context().map_err(|_| Error::http(400, "invalid beacon context"))?;
            let event = BeaconEvent::new(
                BeaconType::ButtonHovered,
                uuid::Uuid::new_v4().to_string(),
                iso_timestamp_now(),
                merchant_id.clone(),
                period,
            );
            publish(topics::BUTTON_HOVERED, Event::Beacon(event), merchant_id).await?;
            response.write(204, "", "text/plain", &[]).await;
            Ok(())
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use std::time::Duration;

    use acme_kernel::http::{ready_now, HttpServers};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    async fn status(address: SocketAddr, method: &str, path: &str, body: Option<&str>) -> u16 {
        let mut stream = TcpStream::connect(address).await.unwrap();
        let request = match body {
            Some(body) => format!(
                "{method} {path} HTTP/1.1\r\nHost: test\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            ),
            None => format!("{method} {path} HTTP/1.1\r\nHost: test\r\n\r\n"),
        };
        // A refused request may close before the whole body is written.
        let _ = stream.write_all(request.as_bytes()).await;
        let mut reply = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut reply))
            .await
            .expect("connection closes");
        String::from_utf8_lossy(&reply)[9..12].parse().unwrap()
    }

    // handler.test.ts "only the hover beacon is public; other POSTs retain
    // baseline method ordering, even unready".
    #[tokio::test]
    async fn only_the_hover_beacon_is_public() {
        let sent = Arc::new(Mutex::new(Vec::<(String, Option<String>)>::new()));
        let publish: Publish = {
            let sent = Arc::clone(&sent);
            Arc::new(move |topic, _event, key| {
                sent.lock().unwrap().push((topic.to_owned(), key));
                Box::pin(async { Ok(()) })
            })
        };
        let ready = Arc::new(AtomicBool::new(true));
        let flag = Arc::clone(&ready);
        let mut servers = HttpServers::bind(
            "127.0.0.1:0".parse().unwrap(),
            "127.0.0.1:0".parse().unwrap(),
            interaction_handler(publish),
            ready_now(move || flag.load(Ordering::SeqCst)),
            Arc::new(require_interaction_method),
        )
        .await
        .unwrap();
        let base = servers.application;
        let context = r#"{"merchant_id":"M001","period":"2026-07"}"#;
        assert_eq!(
            status(base, "POST", "/i/button-hovered", Some(context)).await,
            204
        );
        for path in [
            "/i/page-viewed",
            "/i/period-selected",
            "/i/button-hovered",
            "/i/unknown",
            "/i/button-pressed",
            "/i/",
            "/i/unknown/nested",
        ] {
            assert_eq!(status(base, "GET", path, None).await, 404, "GET {path}");
            for method in ["HEAD", "PUT", "DELETE"] {
                assert_eq!(
                    status(base, method, path, None).await,
                    405,
                    "{method} {path}"
                );
            }
        }
        assert_eq!(
            status(base, "POST", "/i/button-hovered", Some("invalid")).await,
            400
        );
        assert_eq!(
            status(
                base,
                "POST",
                "/i/button-hovered",
                Some(r#"{"merchant_id":"m001"}"#)
            )
            .await,
            400
        );
        let large = "x".repeat(4_097);
        assert_eq!(
            status(base, "POST", "/i/button-hovered", Some(&large)).await,
            413
        );
        for state in [true, false] {
            ready.store(state, Ordering::SeqCst);
            for kind in [
                "page-viewed",
                "period-selected",
                "button-pressed",
                "unknown",
                "Page-Viewed",
                "",
                "unknown/nested",
            ] {
                let path = format!("/i/{kind}");
                assert_eq!(
                    status(base, "POST", &path, Some("{}")).await,
                    405,
                    "POST {path}"
                );
            }
            for method in ["HEAD", "PUT", "DELETE"] {
                assert_eq!(status(base, method, "/i/button-hovered", None).await, 405);
            }
        }
        assert_eq!(
            status(base, "POST", "/i/button-hovered", Some("{}")).await,
            503
        );
        assert_eq!(
            *sent.lock().unwrap(),
            [(topics::BUTTON_HOVERED.to_owned(), Some("M001".to_owned()))]
        );
        servers.close().await;
    }

    #[tokio::test]
    async fn a_null_context_is_invalid_and_an_empty_one_is_anonymous() {
        let sent = Arc::new(Mutex::new(Vec::<String>::new()));
        let publish: Publish = {
            let sent = Arc::clone(&sent);
            Arc::new(move |_topic, event, key| {
                sent.lock()
                    .unwrap()
                    .push(acme_kernel::json::stringify(&event));
                assert_eq!(key, None);
                Box::pin(async { Ok(()) })
            })
        };
        let mut servers = HttpServers::bind(
            "127.0.0.1:0".parse().unwrap(),
            "127.0.0.1:0".parse().unwrap(),
            interaction_handler(publish),
            ready_now(|| true),
            Arc::new(require_interaction_method),
        )
        .await
        .unwrap();
        let base = servers.application;
        assert_eq!(
            status(
                base,
                "POST",
                "/i/button-hovered",
                Some(r#"{"merchant_id":null}"#)
            )
            .await,
            400
        );
        assert_eq!(
            status(base, "POST", "/i/button-hovered", Some("{}")).await,
            204
        );
        let sent = sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1);
        assert!(
            sent[0].contains(r#""type":"ButtonHovered","occurred_at":"#),
            "{}",
            sent[0]
        );
        assert!(!sent[0].contains("merchant_id"));
        servers.close().await;
    }

    // Measured against services/interactions on Node 24: JSON.parse accepts a
    // lone surrogate escape, nesting past 128 levels and 1e400, so only the
    // two context members decide the answer.
    #[tokio::test]
    async fn members_serde_cannot_hold_are_answered_as_node_does() {
        let keys = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let publish: Publish = {
            let keys = Arc::clone(&keys);
            Arc::new(move |_topic, _event, key| {
                keys.lock().unwrap().push(key);
                Box::pin(async { Ok(()) })
            })
        };
        let mut servers = HttpServers::bind(
            "127.0.0.1:0".parse().unwrap(),
            "127.0.0.1:0".parse().unwrap(),
            interaction_handler(publish),
            ready_now(|| true),
            Arc::new(require_interaction_method),
        )
        .await
        .unwrap();
        let base = servers.application;
        let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
        for (body, expected) in [
            (r#"{"note":"\ud800"}"#.to_owned(), 204),
            (format!(r#"{{"note":{deep}}}"#), 204),
            (r#"{"note":1e400}"#.to_owned(), 204),
            (r#"{"note":"\udc00\ud800x"}"#.to_owned(), 204),
            (r#"{"merchant_id":"\ud800"}"#.to_owned(), 400),
            (r#"{"merchant_id":1e400}"#.to_owned(), 400),
            (format!(r#"{{"merchant_id":{deep}}}"#), 400),
            (
                r#"{"merchant_id":"M001","merchant_id":"M002"}"#.to_owned(),
                204,
            ),
            (r#"{"note":"\\ud800"}"#.to_owned(), 204),
            (r#"{"\ud800":1}"#.to_owned(), 204),
        ] {
            assert_eq!(
                status(base, "POST", "/i/button-hovered", Some(&body)).await,
                expected,
                "{body}"
            );
        }
        assert_eq!(
            *keys.lock().unwrap(),
            [None, None, None, None, Some("M002".to_owned()), None, None]
        );
        servers.close().await;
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

    // testdata/contract/events/ButtonHovered*.json: interactions is the only
    // producer since Chapter 5, so the bytes and keys are pinned here. The
    // handler passes the merchant as the key; the kernel's publish_event uses
    // the event ID without one.
    #[test]
    fn hovers_are_written_as_the_contract_pins_them() {
        let cases = [
            (
                "ButtonHovered",
                Some("M001"),
                Some("2026-07"),
                include_str!("../../../testdata/contract/events/ButtonHovered.json"),
            ),
            (
                "ButtonHovered-empty",
                None,
                None,
                include_str!("../../../testdata/contract/events/ButtonHovered-empty.json"),
            ),
            (
                "ButtonHovered-period",
                None,
                Some("2026-07"),
                include_str!("../../../testdata/contract/events/ButtonHovered-period.json"),
            ),
        ];
        for (name, merchant_id, period, wire) in cases {
            let event = BeaconEvent::new(
                BeaconType::ButtonHovered,
                "00000000-0000-4000-8000-000000000001".to_owned(),
                "2026-10-21T00:00:00.000Z".to_owned(),
                merchant_id.map(str::to_owned),
                period.map(str::to_owned),
            );
            let event = Event::Beacon(event);
            let key = merchant_id.unwrap_or(event.event_id());
            assert_eq!(pinned_key(&format!("events/{name}.json")), key, "{name}");
            assert_eq!(acme_kernel::json::stringify(&event), wire, "{name}");
        }
    }
}
