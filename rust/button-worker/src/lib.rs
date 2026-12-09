//! Chapter 5 (S-06, D2): the statement Worker in front of button (D3/D4 of
//! Chapter 2), a port of the TypeScript Worker (`handler.ts`, `probes.ts`) to
//! workers-rs. workerd runs it as before (config.capnp). The ingress sends
//! only ^/m/M[0-9]{3}/[0-9]{4}-[0-9]{2}\.csv$ here; button still decides the
//! status, writes the CSV and counts the press (FR-4).
//!
//! It handles the JavaScript Request and Response objects themselves
//! (web_sys), as the TypeScript did, so workerd sees the same calls: a new
//! Request of method, URL and signal; the binding's fetch; a new Response of
//! the upstream body stream, status and four headers.

use wasm_bindgen::prelude::wasm_bindgen;
use wasm_bindgen::{JsCast, JsValue};
use worker::wasm_bindgen_futures::JsFuture;
use worker::{worker_sys, Env};

/// button's data port inside the mesh. The Host names button so the outbound
/// sidecar routes the request over mTLS.
pub const UPSTREAM_ORIGIN: &str = "http://button.acme.svc.cluster.local:8080";

/// The upstream headers that reach the client. workerd frames a known-length
/// body with Content-Length; Connection is hop-by-hop (the ingress closes
/// every connection).
pub const PRESERVED_HEADERS: [&str; 4] = ["Date", "Content-Type", "Content-Disposition", "Content-Length"];

/// `^/m/M[0-9]{3}/[0-9]{4}-[0-9]{2}\.csv$` on a URL's pathname, without a
/// regular expression engine. `[0-9]` is ASCII only, as in JavaScript.
pub fn is_statement_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    let digits = |range: std::ops::Range<usize>| bytes[range].iter().all(u8::is_ascii_digit);
    bytes.len() == 19
        && bytes.starts_with(b"/m/M")
        && digits(4..7)
        && bytes[7] == b'/'
        && digits(8..12)
        && bytes[12] == b'-'
        && digits(13..15)
        && bytes.ends_with(b".csv")
}

/// `upstreamOrigin + url.pathname + url.search`. JavaScript's `search` is
/// empty for an empty query and starts with `?` otherwise, so a bare `?` is
/// not forwarded.
pub fn upstream_url(pathname: &str, search: &str) -> String {
    format!("{UPSTREAM_ORIGIN}{pathname}{search}")
}

/// `new URL(request.url)`: JavaScript's URL, the parser workerd itself uses,
/// as the TypeScript did. The url crate's parser (worker::Url) is stricter:
/// it checks IDNA host labels, so a `Host: xn--a` that workerd and the
/// TypeScript accepted (200, a press) was a 500 without a press.
fn request_url(request: &web_sys::Request) -> Result<web_sys::Url, JsValue> {
    web_sys::Url::new(&request.url())
}

/// `new Response(body, { status, headers })` with the headers in this order.
fn text_response(status: u16, body: &str, headers: &[(&str, &str)]) -> Result<web_sys::Response, JsValue> {
    let fields = web_sys::Headers::new()?;
    for (name, value) in headers {
        fields.set(name, value)?;
    }
    let init = web_sys::ResponseInit::new();
    init.set_status(status);
    init.set_headers(&fields);
    web_sys::Response::new_with_opt_str_and_init(Some(body), &init)
}

/// A plain-text answer of the Worker's own, with its length.
fn plain(status: u16, body: &str) -> Result<web_sys::Response, JsValue> {
    text_response(status, body, &[("Content-Type", "text/plain"), ("Content-Length", &body.len().to_string())])
}

/// Only method, path and query travel upstream. No client header is copied,
/// so the Worker adds nothing that could change button's behaviour; no body
/// either. The client's abort signal goes along.
fn upstream_request(request: &web_sys::Request, url: &web_sys::Url) -> Result<web_sys::Request, JsValue> {
    let init = web_sys::RequestInit::new();
    init.set_method(&request.method());
    init.set_signal(Some(&request.signal()));
    web_sys::Request::new_with_str_and_init(&upstream_url(&url.pathname(), &url.search()), &init)
}

/// `env.BUTTON.fetch(upstreamRequest(request))`: building the request, the
/// binding lookup and the call all fail into the 502 answer, as they sat in
/// the TypeScript's one try block.
async fn forward(request: &web_sys::Request, url: &web_sys::Url, env: &Env) -> Result<web_sys::Response, JsValue> {
    let upstream = upstream_request(request, url)?;
    let button: worker_sys::Fetcher = JsValue::from(env.service("BUTTON").map_err(|error| JsValue::from(error.to_string()))?).unchecked_into();
    JsFuture::from(button.fetch(&upstream)?).await?.dyn_into()
}

async fn handle(request: web_sys::Request, env: &Env) -> Result<web_sys::Response, JsValue> {
    let url = request_url(&request)?;
    if !is_statement_path(&url.pathname()) {
        return plain(404, "not found\n");
    }
    let response = match forward(&request, &url, env).await {
        Ok(response) => response,
        Err(_) => return plain(502, "bad gateway\n"),
    };
    // Status, the preserved headers and the body stream pass through.
    let headers = web_sys::Headers::new()?;
    for name in PRESERVED_HEADERS {
        if let Some(value) = response.headers().get(name)? {
            headers.set(name, &value)?;
        }
    }
    let init = web_sys::ResponseInit::new();
    init.set_status(response.status());
    init.set_headers(&headers);
    web_sys::Response::new_with_opt_readable_stream_and_init(response.body().as_ref(), &init)
}

/// The statement Worker's fetch handler (config.capnp's statementWorker),
/// which js/shim.js calls. Every answer the TypeScript gave is an `Ok` here;
/// an `Err` is what threw there, at the same JavaScript calls:
/// `new URL(request.url)` and the Headers, Request and Response
/// constructors. It rejects the call as the exception did, and workerd
/// answers its own 500 (`Internal Server Error`). workers-rs's
/// `#[event(fetch)]` would answer one of its own instead, with the body
/// `INTERNAL SERVER ERROR`. (The futures crate is worker's, as the macro
/// names it.)
#[wasm_bindgen(wasm_bindgen_futures = worker::wasm_bindgen_futures)]
pub async fn fetch(request: web_sys::Request, env: Env, _ctx: worker_sys::Context) -> Result<web_sys::Response, JsValue> {
    handle(request, &env).await
}

/// The probe Worker on 8081 (config.capnp's probeWorker), mirroring the
/// kernel's separate probe listener: the data socket never answers /healthz
/// or /readyz (those are 404 publicly).
#[wasm_bindgen]
pub fn probe(request: web_sys::Request) -> Result<web_sys::Response, JsValue> {
    let path = request_url(&request)?.pathname();
    let text = [("Content-Type", "text/plain")];
    if request.method() != "GET" {
        return text_response(405, "GET only\n", &text);
    }
    if path != "/healthz" && path != "/readyz" {
        return text_response(404, "not found\n", &text);
    }
    text_response(200, "ok\n", &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    // handler.test.ts: "rejects non-statement paths itself" and the
    // statementPath assertion.
    #[test]
    fn statement_paths_are_the_ingress_route_only() {
        for path in ["/m/M001/2026-07.csv", "/m/M018/2026-09.csv", "/m/M999/0000-00.csv"] {
            assert!(is_statement_path(path), "{path}");
        }
        for path in [
            "/healthz",
            "/m/M001/2026-07.html",
            "/m/m001/2026-07.csv",
            "/api/periods.json",
            "/m/M01/2026-07.csv",
            "/m/M0001/2026-07.csv",
            "/m/M001/2026-7.csv",
            "/m/M001/2026-07.csv/",
            "/m/M001/2026-07.CSV",
            "/m/M001/2026_07.csv",
            "/m/M00a/2026-07.csv",
            "/x/M001/2026-07.csv",
            "/m/M001/2026-07xcsv",
            "/m/M001/2026-07.csv\n",
            "/m/M٠٠١/2026-07.csv",
            "",
        ] {
            assert!(!is_statement_path(path), "{path:?}");
        }
    }

    // handler.test.ts: "forwards only method, path and query to button".
    #[test]
    // The parsing is JavaScript's (tools/button-worker.test.ts runs it).
    fn the_upstream_url_is_buttons_origin_with_path_and_query() {
        assert_eq!(upstream_url("/m/M001/2026-07.csv", "?q=xyz"), "http://button.acme.svc.cluster.local:8080/m/M001/2026-07.csv?q=xyz");
        assert_eq!(upstream_url("/m/M001/2026-07.csv", ""), "http://button.acme.svc.cluster.local:8080/m/M001/2026-07.csv");
    }

    #[test]
    fn four_headers_pass_through() {
        assert_eq!(PRESERVED_HEADERS, ["Date", "Content-Type", "Content-Disposition", "Content-Length"]);
    }
}
