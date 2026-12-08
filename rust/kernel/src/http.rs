//! Port of `services/kernel/src/http.ts` and `errors.ts` on hyper 1. The
//! services keep Node's `http` behaviour; each place it is matched (or where
//! hyper differs) carries a "Node:" comment.

use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Empty, Full};
use hyper::body::Incoming;
use hyper::header::{HeaderName, HeaderValue, CONNECTION, CONTENT_LENGTH, CONTENT_TYPE};
use hyper::{Method, StatusCode};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Map, Value};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::error::{Error, Result};
use crate::json::{parse_json_as, stringify};
use crate::time::iso_timestamp_now;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// `errorBody(status)`: the only body a public error carries.
pub fn error_body(status: u16) -> &'static str {
    match status {
        400 => "bad request",
        404 => "not found",
        405 => "GET only",
        408 => "request timeout",
        413 => "request too large",
        500 => "internal error",
        502 => "bad gateway",
        503 => "unavailable",
        _ => "request failed",
    }
}

/// `upstreamStatus(status)`: as Chapter 1's kernel `upstream()` mapped them.
pub fn upstream_status(status: u16) -> u16 {
    match status {
        404 => 404,
        503 => 503,
        _ => 502,
    }
}

/// `utcTimestamp()`: `YYYY-MM-DD HH:MM:SS UTC`.
pub fn utc_timestamp() -> String {
    let iso = iso_timestamp_now();
    format!("{} UTC", iso[..19].replacen('T', " ", 1))
}

const APPLICATION_MAX_HEADER_SIZE: usize = 32_768;
const APPLICATION_TIMEOUT: Duration = Duration::from_millis(5_000);
// Node's defaults for the probe server: `maxHeaderSize` 16 KiB and a 60 s
// `headersTimeout`.
const PROBE_MAX_HEADER_SIZE: usize = 16_384;
const PROBE_HEADERS_TIMEOUT: Duration = Duration::from_millis(60_000);
const BODY_LIMIT: usize = 4_096;
const UPSTREAM_TIMEOUT: Duration = Duration::from_millis(10_000);
/// `setTimeout(() => process.exit(1), 20_000)` in `serve()`.
const SHUTDOWN_DEADLINE: Duration = Duration::from_millis(20_000);

/// An incoming request (`IncomingMessage`).
pub struct Request {
    parts: hyper::http::request::Parts,
    body: Option<Incoming>,
    // Node `requestTimeout`: the whole request, body included, within 5 s of
    // its first byte (`Late::started`).
    deadline: Instant,
    late: Option<Arc<Late>>,
}

/// The answers Node's server writes on the socket itself and then destroys
/// it (`socketOnError`, when nothing was written yet): a head not received
/// within `headersTimeout` or a request, body included, not received within
/// `requestTimeout` (`checkConnections`) gets a bare 408, a head over
/// `maxHeaderSize` a bare 431 (`HeadCount`). hyper would add headers, so the
/// connection writes them itself (`serve_connection`). Node counts both
/// timeouts from the request's first byte (`last_message_start_`, set on
/// `on_message_begin`), and from the accept while no byte has arrived.
struct Late {
    received: watch::Sender<bool>,
    answer: watch::Sender<Option<&'static [u8]>>,
    first_byte: watch::Sender<Option<Instant>>,
}

impl Late {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            received: watch::channel(false).0,
            answer: watch::channel(None).0,
            first_byte: watch::channel(None).0,
        })
    }

    /// When the request began: its first byte (read before hyper hands over
    /// the head), or now.
    fn started(&self) -> Instant {
        (*self.first_byte.borrow()).unwrap_or_else(Instant::now)
    }
}

/// Node `maxHeaderSize`, counted as Node counts it while the head arrives:
/// the bytes of the request target and of each header name and value, a
/// value's leading spaces and tabs excluded and its trailing ones included,
/// not the method, the version, the colon or the line ends (llhttp's spans,
/// summed by node_http_parser as each chunk arrives). A count of the limit or
/// more gets Node's bare 431 at once, even before the head is complete.
struct HeadCount {
    part: HeadPart,
    counted: usize,
    limit: usize,
}

#[derive(Clone, Copy)]
enum HeadPart {
    Method,
    Target,
    Version,
    LineStart,
    Name,
    BeforeValue,
    Value,
    Done,
}

impl HeadCount {
    fn new(limit: usize) -> Self {
        Self {
            part: HeadPart::Method,
            counted: 0,
            limit,
        }
    }

    /// Counts the next bytes of the connection; true once the head is over
    /// the limit. Bytes after the head (the body) are not counted. A
    /// malformed head is left to hyper.
    fn over(&mut self, bytes: &[u8]) -> bool {
        use HeadPart::*;
        for &byte in bytes {
            let (part, counts) = match (self.part, byte) {
                (Done, _) => return false,
                (Method, b' ') => (Target, false),
                (Method, _) => (Method, false),
                (Target, b' ') => (Version, false),
                (Target, _) => (Target, true),
                (Version, b'\n') => (LineStart, false),
                (Version, _) => (Version, false),
                (LineStart, b'\r') => (LineStart, false),
                (LineStart, b'\n') => (Done, false),
                (LineStart | Name, b':') => (BeforeValue, false),
                (LineStart | Name, _) => (Name, true),
                (BeforeValue, b' ' | b'\t' | b'\r') => (BeforeValue, false),
                (BeforeValue | Value, b'\n') => (LineStart, false),
                (Value, b'\r') => (Value, false),
                (BeforeValue | Value, _) => (Value, true),
            };
            self.part = part;
            self.counted += usize::from(counts);
            if self.counted >= self.limit {
                return true;
            }
        }
        false
    }
}

/// The connection's socket as hyper reads it: notes when the request's first
/// byte arrived, and counts the head (`HeadCount`). A head over the limit is
/// answered with Node's 431 (`Late`) and hyper reads nothing more, so it
/// cannot answer on its own.
struct Noting<S> {
    stream: S,
    late: Arc<Late>,
    head: HeadCount,
    refused: bool,
}

impl<S: AsyncRead + Unpin> AsyncRead for Noting<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        if this.refused {
            // `serve_connection` ends the connection on the answer.
            return Poll::Pending;
        }
        let before = buffer.filled().len();
        let polled = std::task::ready!(Pin::new(&mut this.stream).poll_read(context, buffer));
        let arrived = &buffer.filled()[before..];
        if arrived.is_empty() {
            return Poll::Ready(polled);
        }
        if this.late.first_byte.borrow().is_none() {
            this.late.first_byte.send_replace(Some(Instant::now()));
        }
        if this.head.over(arrived) {
            buffer.set_filled(before);
            this.refused = true;
            this.late
                .answer
                .send_replace(Some(HEADER_FIELDS_TOO_LARGE_REPLY));
            return Poll::Pending;
        }
        Poll::Ready(polled)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Noting<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(context, bytes)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffers: &[std::io::IoSlice<'_>],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write_vectored(context, buffers)
    }

    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(context)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(context)
    }
}

// Node's `requestTimeoutResponse` and `requestHeaderFieldsTooLargeResponse`.
const REQUEST_TIMEOUT_REPLY: &[u8] = b"HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n";
const HEADER_FIELDS_TOO_LARGE_REPLY: &[u8] =
    b"HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n";

impl Request {
    pub fn method(&self) -> &Method {
        &self.parts.method
    }

    pub fn headers(&self) -> &hyper::HeaderMap {
        &self.parts.headers
    }

    /// `requestPath(request)`: the request target up to its first `?`.
    /// Node's `request.url` is the raw target; hyper's `Uri` prints the
    /// same text for the origin-form targets clients send.
    pub fn path(&self) -> String {
        let target = self.parts.uri.to_string();
        target.split('?').next().unwrap_or_default().to_owned()
    }

    /// `readJson(request)`: at most 4096 body bytes, then `JSON.parse` of
    /// their UTF-8 text, which must be an object.
    pub async fn read_json(&mut self) -> Result<Map<String, Value>> {
        let mut body = self
            .body
            .take()
            .ok_or_else(|| Error::new("Request body already read"))?;
        let mut bytes = Vec::new();
        loop {
            let frame = match tokio::time::timeout_at(self.deadline, body.frame()).await {
                // Node answered a request that outlived `requestTimeout` with a
                // bare 408 (`Late`); the handler's own answer is not written.
                Err(_) => {
                    if let Some(late) = &self.late {
                        late.answer.send_replace(Some(REQUEST_TIMEOUT_REPLY));
                    }
                    return Err(Error::http(408, "request timeout"));
                }
                Ok(None) => break,
                Ok(Some(frame)) => frame.map_err(|_| Error::http(400, "invalid JSON object"))?,
            };
            if let Ok(data) = frame.into_data() {
                if bytes.len() + data.len() > BODY_LIMIT {
                    return Err(Error::http(413, "beacon too large"));
                }
                bytes.extend_from_slice(&data);
            }
        }
        // Buffer.toString("utf8") replaces invalid sequences.
        parse_object(&String::from_utf8_lossy(&bytes))
            .ok_or_else(|| Error::http(400, "invalid JSON object"))
    }
}

/// `object(JSON.parse(text))`. serde_json refuses three things JSON.parse
/// accepts: a `\u` escape of a lone surrogate in a key or a string (a
/// JavaScript string can hold one), nesting past 128 levels, and a number
/// past f64 (JavaScript reads Infinity). The escape is read as U+FFFD, and a member serde cannot hold
/// becomes null. Neither changes an answer: a beacon reads only
/// `merchant_id` and `period`, which fail their patterns either way, and
/// ignores every other member, as Node does.
fn parse_object(text: &str) -> Option<Map<String, Value>> {
    let text = replace_lone_surrogate_escapes(text);
    serde_json::from_str::<Members>(&text)
        .ok()
        .map(|members| members.0)
}

/// A JSON object read member by member: each member is first skipped as raw
/// text (no depth limit, no number range), then read as a value if it can be.
struct Members(Map<String, Value>);

impl<'de> serde::Deserialize<'de> for Members {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = Members;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("a JSON object")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut access: A,
            ) -> std::result::Result<Members, A::Error> {
                let mut members = Map::new();
                // A repeated key keeps its first place and takes the last value,
                // as in JSON.parse.
                while let Some((key, raw)) =
                    access.next_entry::<String, Box<serde_json::value::RawValue>>()?
                {
                    let value = serde_json::from_str(raw.get()).unwrap_or(Value::Null);
                    members.insert(key, value);
                }
                Ok(Members(members))
            }
        }
        deserializer.deserialize_map(Visitor)
    }
}

/// Rewrites each `\u` escape of an unpaired surrogate as `\uFFFD`. A backslash
/// outside a string is invalid JSON either way.
fn replace_lone_surrogate_escapes(text: &str) -> std::borrow::Cow<'_, str> {
    let bytes = text.as_bytes();
    let escaped_unit = |at: usize| -> Option<u16> {
        let escape = bytes.get(at..at + 6)?;
        if !escape.starts_with(b"\\u") || !escape[2..].iter().all(u8::is_ascii_hexdigit) {
            return None;
        }
        u16::from_str_radix(std::str::from_utf8(&escape[2..]).ok()?, 16).ok()
    };
    let mut replaced = String::new();
    let (mut at, mut copied) = (0, 0);
    while at < bytes.len() {
        if bytes[at] != b'\\' {
            at += 1;
            continue;
        }
        match escaped_unit(at) {
            Some(0xD800..=0xDBFF) if matches!(escaped_unit(at + 6), Some(0xDC00..=0xDFFF)) => {
                at += 12;
            }
            Some(0xD800..=0xDFFF) => {
                replaced.push_str(&text[copied..at]);
                replaced.push_str("\\uFFFD");
                at += 6;
                copied = at;
            }
            Some(_) => at += 6,
            None => at += 2,
        }
    }
    if copied == 0 {
        return std::borrow::Cow::Borrowed(text);
    }
    replaced.push_str(&text[copied..]);
    std::borrow::Cow::Owned(replaced)
}

type Reply = hyper::Response<Full<Bytes>>;

struct ResponseState {
    sender: Mutex<Option<oneshot::Sender<Reply>>>,
    finished: watch::Receiver<Option<bool>>,
    late: Arc<Late>,
}

/// The response of one request (`ServerResponse`). Cloning shares it.
#[derive(Clone)]
pub struct Response {
    state: Arc<ResponseState>,
}

fn reply(status: u16, body: Bytes, content_type: &str, extra: &[(&str, &str)]) -> Result<Reply> {
    let mut response = hyper::Response::new(Full::new(body.clone()));
    *response.status_mut() =
        StatusCode::from_u16(status).map_err(|error| Error::new(error.to_string()))?;
    let headers = response.headers_mut();
    let value =
        |text: &str| HeaderValue::from_str(text).map_err(|error| Error::new(error.to_string()));
    // Node writes headers in the order given, then Date; hyper appends Date
    // last too and, with title-case headers on, spells names as Node did.
    headers.insert(CONTENT_TYPE, value(content_type)?);
    // Node: an explicit Content-Length (hyper drops it on 204, Node sent it).
    headers.insert(CONTENT_LENGTH, HeaderValue::from(body.len()));
    headers.insert(CONNECTION, HeaderValue::from_static("close"));
    for (name, text) in extra {
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|error| Error::new(error.to_string()))?;
        headers.insert(name, value(text)?);
    }
    Ok(response)
}

impl Response {
    /// Whether the response head has been handed over (`headersSent`).
    pub fn headers_sent(&self) -> bool {
        lock(&self.state.sender).is_none()
    }

    /// `writeResponse(response, status, body, contentType, extra)`: true once
    /// every byte went to the OS (Node's `finish`), false if the connection
    /// failed first or a response was already written.
    pub async fn write(
        &self,
        status: u16,
        body: impl Into<Bytes>,
        content_type: &str,
        extra: &[(&str, &str)],
    ) -> bool {
        let Some(sender) = lock(&self.state.sender).take() else {
            return false;
        };
        // The connection answers a timed-out request itself.
        if self.state.late.answer.borrow().is_some() {
            return false;
        }
        let Ok(response) = reply(status, body.into(), content_type, extra) else {
            return false;
        };
        if sender.send(response).is_err() {
            return false;
        }
        let mut finished = self.state.finished.clone();
        let written = finished
            .wait_for(Option::is_some)
            .await
            .map(|done| done.unwrap_or(false));
        written.unwrap_or(false)
    }
}

/// `json(response, value, status)`.
pub async fn json<T: Serialize + ?Sized>(response: &Response, value: &T, status: u16) -> bool {
    response
        .write(
            status,
            stringify(value) + "\n",
            "application/json; charset=utf-8",
            &[],
        )
        .await
}

/// `requireGet(request)`. Node does not treat HEAD as GET, so neither does this.
pub fn require_get(request: &Request) -> Result<()> {
    if request.method() != Method::GET {
        return Err(Error::http(405, "GET only"));
    }
    Ok(())
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub type Handler = Arc<dyn Fn(Request, Response) -> BoxFuture<Result<()>> + Send + Sync>;
pub type Ready = Arc<dyn Fn() -> BoxFuture<bool> + Send + Sync>;
pub type CheckMethod = Arc<dyn Fn(&Request) -> Result<()> + Send + Sync>;

pub fn handler<F, Fut>(function: F) -> Handler
where
    F: Fn(Request, Response) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<()>> + Send + 'static,
{
    Arc::new(move |request, response| Box::pin(function(request, response)))
}

/// A synchronous readiness check (`() => boolean`).
pub fn ready_now<F: Fn() -> bool + Send + Sync + 'static>(check: F) -> Ready {
    let check = Arc::new(check);
    Arc::new(move || {
        let check = Arc::clone(&check);
        Box::pin(async move { check() })
    })
}

pub fn require_get_method() -> CheckMethod {
    Arc::new(require_get)
}

/// `cachedReadiness(check, ttlMs)`: concurrent callers share one check, and
/// a result lasts `ttl`; a failed check counts as not ready.
pub fn cached_readiness<F, Fut>(check: F, ttl: Duration) -> Ready
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<bool>> + Send + 'static,
{
    let check = Arc::new(check);
    let cache = Arc::new(tokio::sync::Mutex::new((None::<Instant>, false)));
    Arc::new(move || {
        let (check, cache) = (Arc::clone(&check), Arc::clone(&cache));
        Box::pin(async move {
            // Waiting on the lock is waiting on the pending check.
            let mut cache = cache.lock().await;
            if cache.0.is_some_and(|expires| Instant::now() < expires) {
                return cache.1;
            }
            let ok = check().await.unwrap_or(false);
            *cache = (Some(Instant::now() + ttl), ok);
            ok
        })
    })
}

/// A count of running tasks that can be awaited to reach zero.
#[derive(Clone)]
struct Tracker {
    count: Arc<watch::Sender<usize>>,
}

struct Tracked {
    count: Arc<watch::Sender<usize>>,
}

impl Drop for Tracked {
    fn drop(&mut self) {
        self.count.send_modify(|count| *count -= 1);
    }
}

impl Tracker {
    fn new() -> Self {
        Self {
            count: Arc::new(watch::channel(0).0),
        }
    }

    fn enter(&self) -> Tracked {
        self.count.send_modify(|count| *count += 1);
        Tracked {
            count: Arc::clone(&self.count),
        }
    }

    async fn idle(&self) {
        let _ = self.count.subscribe().wait_for(|count| *count == 0).await;
    }
}

struct Application {
    handler: Handler,
    ready: Ready,
    check_method: CheckMethod,
    handlers: Tracker,
}

impl Application {
    async fn run(&self, request: Request, response: Response) {
        let result = async {
            (self.check_method)(&request)?;
            let path = request.path();
            if path == "/healthz" || path == "/readyz" {
                require_get(&request)?;
                return Err(Error::http(404, "not found"));
            }
            if !(self.ready)().await {
                return Err(Error::http(503, "replaying or unavailable"));
            }
            (self.handler)(request, response.clone()).await
        }
        .await;
        if let Err(error) = result {
            let status = error.status().unwrap_or(500);
            // Details go to the log; the body is generic.
            println!("{error}");
            if !response.headers_sent() {
                response
                    .write(
                        status,
                        format!("{}\n", error_body(status)),
                        "text/plain",
                        &[],
                    )
                    .await;
            }
        }
    }
}

/// Two differences from Node that hyper does not let us change, both outside
/// what the portal and the parity tool send: an HTTP/1.0 request gets an
/// `HTTP/1.0` status line (Node always wrote `HTTP/1.1`), and a raw `<`, `>`
/// or backtick in the request target gets hyper's bare 400 (Node routed it,
/// so an unknown path was 404 "not found").
fn builder(max_header_size: usize) -> hyper::server::conn::http1::Builder {
    let mut builder = hyper::server::conn::http1::Builder::new();
    builder
        // Node: every response says `Connection: close`, and only a
        // connection's first request may act (a pipeline after it is not
        // dispatched; Node dispatched it but the kernel ignored it).
        .keep_alive(false)
        .title_case_headers(true)
        // A backstop only: `HeadCount` applies Node's `maxHeaderSize` as the
        // head arrives. Node does not count ": " and line ends (4 bytes for
        // each of up to 2000 header lines) or a value's leading spaces, so
        // the raw head may be longer than the limit; twice the limit leaves
        // room for that. A head under the limit but over twice it in raw
        // bytes (more than 32 KiB of leading spaces) gets hyper's 431 with
        // `Date` and `Content-Length` where Node took the request.
        .max_buf_size(2 * max_header_size)
        // Node's `maxHeadersCount` (2000); Node dropped headers beyond it,
        // hyper refuses the request.
        .max_headers(2_000)
        // Node `headersTimeout` is `Late`'s: hyper would close without the
        // 408 Node writes.
        .header_read_timeout(None)
        .timer(TokioTimer::new());
    builder
}

/// The two listening servers of `httpServers(handler, ready, checkMethod)`.
pub struct HttpServers {
    pub application: SocketAddr,
    pub probes: SocketAddr,
    closing: watch::Sender<bool>,
    connections: Tracker,
    handlers: Tracker,
    accepting: Vec<JoinHandle<()>>,
}

async fn serve_connection<S>(
    stream: TcpStream,
    service: S,
    mut closing: watch::Receiver<bool>,
    late: Arc<Late>,
    headers_timeout: Duration,
    max_header_size: usize,
) -> bool
where
    S: hyper::service::Service<hyper::Request<Incoming>, Response = Reply> + Send,
    S::Future: Send + 'static,
    S::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    // A second descriptor of the socket, to write Node's 408 after hyper's
    // connection (and its descriptor) is gone.
    let (stream, spare) = match stream.into_std().and_then(|socket| {
        let spare = socket.try_clone()?;
        Ok((TcpStream::from_std(socket)?, spare))
    }) {
        Ok(pair) => pair,
        Err(error) => {
            println!("accept failed {error}");
            return false;
        }
    };
    let accepted = Instant::now();
    let stream = Noting {
        stream,
        late: Arc::clone(&late),
        head: HeadCount::new(max_header_size),
        refused: false,
    };
    let mut connection =
        Box::pin(builder(max_header_size).serve_connection(TokioIo::new(stream), service));
    let served = async {
        tokio::select! {
            result = connection.as_mut() => return result.is_ok(),
            _ = closing.wait_for(|closing| *closing) => {}
        }
        // Node `server.close()`: idle connections end now, a request in
        // progress finishes.
        connection.as_mut().graceful_shutdown();
        connection.as_mut().await.is_ok()
    };
    let (mut first_byte, mut received) = (late.first_byte.subscribe(), late.received.subscribe());
    let late_head = async {
        // `headersTimeout` from the accept until the first byte, then from it.
        let first = tokio::time::timeout_at(
            accepted + headers_timeout,
            first_byte.wait_for(Option::is_some),
        )
        .await
        .ok()
        .and_then(|first| first.ok().and_then(|first| *first));
        let Some(started) = first else {
            return;
        };
        let head = tokio::time::timeout_at(
            started + headers_timeout,
            received.wait_for(|received| *received),
        );
        if head.await.is_ok() {
            std::future::pending::<()>().await;
        }
    };
    let mut answer = late.answer.subscribe();
    let answered = async {
        if answer.wait_for(Option::is_some).await.is_err() {
            std::future::pending::<()>().await;
        }
    };
    let (written, head_late) = tokio::select! {
        written = served => (written, false),
        () = late_head => (false, true),
        () = answered => (false, false),
    };
    drop(connection);
    let answer = if head_late {
        Some(REQUEST_TIMEOUT_REPLY)
    } else {
        *late.answer.borrow()
    };
    let Some(answer) = answer else {
        return written;
    };
    if let Ok(mut spare) = TcpStream::from_std(spare) {
        let _ = spare.write_all(answer).await;
    }
    false
}

impl HttpServers {
    pub async fn bind(
        application: SocketAddr,
        probes: SocketAddr,
        handler: Handler,
        ready: Ready,
        check_method: CheckMethod,
    ) -> Result<Self> {
        let io = |error: std::io::Error| Error::new(error.to_string());
        let (application_listener, probe_listener) = (
            TcpListener::bind(application).await.map_err(io)?,
            TcpListener::bind(probes).await.map_err(io)?,
        );
        let (closing, _) = watch::channel(false);
        let (connections, handlers) = (Tracker::new(), Tracker::new());
        let app = Arc::new(Application {
            handler,
            ready: Arc::clone(&ready),
            check_method,
            handlers: handlers.clone(),
        });
        let mut servers = Self {
            application: application_listener.local_addr().map_err(io)?,
            probes: probe_listener.local_addr().map_err(io)?,
            closing,
            connections,
            handlers,
            accepting: Vec::new(),
        };
        let accept = servers.accept(application_listener, move |stream, closing| {
            let app = Arc::clone(&app);
            async move {
                let (finished, finished_receiver) = watch::channel(None);
                let late = Late::new();
                let connection_late = Arc::clone(&late);
                let service =
                    hyper::service::service_fn(move |request: hyper::Request<Incoming>| {
                        late.received.send_replace(true);
                        let (parts, body) = request.into_parts();
                        let (sender, receiver) = oneshot::channel();
                        let response = Response {
                            state: Arc::new(ResponseState {
                                sender: Mutex::new(Some(sender)),
                                finished: finished_receiver.clone(),
                                late: Arc::clone(&late),
                            }),
                        };
                        let request = Request {
                            parts,
                            body: Some(body),
                            deadline: late.started() + APPLICATION_TIMEOUT,
                            late: Some(Arc::clone(&late)),
                        };
                        let (app, tracked) = (Arc::clone(&app), app.handlers.enter());
                        tokio::spawn(async move {
                            let _tracked = tracked;
                            app.run(request, response).await;
                        });
                        async move {
                            receiver
                                .await
                                .map_err(|_| Error::new("Handler finished without a response"))
                        }
                    });
                let written = serve_connection(
                    stream,
                    service,
                    closing,
                    connection_late,
                    APPLICATION_TIMEOUT,
                    APPLICATION_MAX_HEADER_SIZE,
                )
                .await;
                finished.send_replace(Some(written));
            }
        });
        servers.accepting.push(accept);
        let accept = servers.accept(probe_listener, move |stream, closing| {
            let ready = Arc::clone(&ready);
            async move {
                let late = Late::new();
                let connection_late = Arc::clone(&late);
                let service =
                    hyper::service::service_fn(move |request: hyper::Request<Incoming>| {
                        let (ready, late) = (Arc::clone(&ready), Arc::clone(&late));
                        late.received.send_replace(true);
                        async move {
                            let parts = request.into_parts().0;
                            // Node's probe handler looked at the method first.
                            if parts.method != Method::GET {
                                return reply(
                                    405,
                                    Bytes::from_static(b"GET only\n"),
                                    "text/plain",
                                    &[],
                                );
                            }
                            let path = Request {
                                parts,
                                body: None,
                                deadline: Instant::now(),
                                late: None,
                            }
                            .path();
                            reply_probe(&path, ready).await
                        }
                    });
                serve_connection(
                    stream,
                    service,
                    closing,
                    connection_late,
                    PROBE_HEADERS_TIMEOUT,
                    PROBE_MAX_HEADER_SIZE,
                )
                .await;
            }
        });
        servers.accepting.push(accept);
        Ok(servers)
    }

    fn accept<F, Fut>(&self, listener: TcpListener, connection: F) -> JoinHandle<()>
    where
        F: Fn(TcpStream, watch::Receiver<bool>) -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        let (mut closing, connections) = (self.closing.subscribe(), self.connections.clone());
        tokio::spawn(async move {
            loop {
                let stream = tokio::select! {
                    _ = closing.wait_for(|closing| *closing) => return,
                    accepted = listener.accept() => match accepted {
                        Ok((stream, _)) => stream,
                        Err(error) => { println!("accept failed {error}"); continue; }
                    },
                };
                let tracked = connections.enter();
                let work = connection(stream, closing.clone());
                tokio::spawn(async move {
                    let _tracked = tracked;
                    work.await;
                });
            }
        })
    }

    /// `server.close()` on both servers: stop listening and wait for every
    /// connection to end.
    pub async fn close(&mut self) {
        self.closing.send_replace(true);
        for accepting in self.accepting.drain(..) {
            let _ = accepting.await;
        }
        self.connections.idle().await;
    }

    /// `drain()`: wait for every admitted handler, including work it does
    /// after answering.
    pub async fn drain(&self) {
        self.handlers.idle().await;
    }
}

async fn reply_probe(path: &str, ready: Ready) -> Result<Reply> {
    let (status, body) = if path != "/healthz" && path != "/readyz" {
        (404, "not found\n")
    } else if path == "/healthz" || ready().await {
        (200, "ok\n")
    } else {
        (503, "unavailable\n")
    };
    reply(
        status,
        Bytes::from_static(body.as_bytes()),
        "text/plain",
        &[],
    )
}

/// The shutdown sequence of `serve()`: cancel publications, close both
/// servers, drain handlers, then clean up.
pub async fn shutdown<C: Future<Output = ()>>(
    servers: &mut HttpServers,
    begin_shutdown: impl FnOnce(),
    cleanup: C,
) {
    begin_shutdown();
    servers.close().await;
    servers.drain().await;
    cleanup.await;
}

/// `process.once("SIGINT" | "SIGTERM", …)`. The handlers are installed when
/// this is called, not when the future is first polled.
///
/// Node's `once` restored the default action, so a second SIGTERM during
/// shutdown killed the process at once; tokio keeps its handler, so here a
/// second signal is ignored and the 20 s deadline still bounds shutdown.
/// The kubelet sends SIGTERM once, then SIGKILL after the grace period.
pub fn termination() -> impl Future<Output = std::io::Result<()>> {
    use tokio::signal::unix::{signal, SignalKind};
    let handlers = signal(SignalKind::interrupt())
        .and_then(|interrupt| Ok((interrupt, signal(SignalKind::terminate())?)));
    async move {
        let (mut interrupt, mut terminate) = handlers?;
        tokio::select! {
            _ = interrupt.recv() => {}
            _ = terminate.recv() => {}
        }
        Ok(())
    }
}

/// What `serve()` does once it listens: wait for `signalled`, then shut down
/// within `deadline`. Returns the exit code: 0, or 1 when the signal could
/// not be awaited or shutdown outlived the deadline.
pub async fn serve_until<C: Future<Output = ()>>(
    servers: &mut HttpServers,
    signalled: impl Future<Output = std::io::Result<()>>,
    deadline: Duration,
    begin_shutdown: impl FnOnce(),
    cleanup: C,
) -> i32 {
    if let Err(error) = signalled.await {
        println!("{error}");
        return 1;
    }
    match tokio::time::timeout(deadline, shutdown(servers, begin_shutdown, cleanup)).await {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

fn port(name: &str, default: u16) -> Result<u16> {
    match std::env::var(name) {
        Err(_) => Ok(default),
        Ok(text) => text
            .parse()
            .map_err(|_| Error::new(format!("Invalid {name}: {text}"))),
    }
}

/// `serve(handler, ready, cleanup, checkMethod, beginShutdown)`: listen on
/// `PORT` (8080) and `PROBE_PORT` (8081); on SIGINT or SIGTERM shut down
/// within 20 s and exit 0, or exit 1.
pub async fn serve<C>(
    handler: Handler,
    ready: Ready,
    cleanup: C,
    check_method: CheckMethod,
    begin_shutdown: impl FnOnce(),
) -> !
where
    C: Future<Output = ()>,
{
    let bound = async {
        let application = SocketAddr::from(([0, 0, 0, 0], port("PORT", 8080)?));
        let probes = SocketAddr::from(([0, 0, 0, 0], port("PROBE_PORT", 8081)?));
        HttpServers::bind(application, probes, handler, ready, check_method).await
    }
    .await;
    let mut servers = match bound {
        Ok(servers) => servers,
        Err(error) => {
            println!("{error}");
            std::process::exit(1);
        }
    };
    std::process::exit(
        serve_until(
            &mut servers,
            termination(),
            SHUTDOWN_DEADLINE,
            begin_shutdown,
            cleanup,
        )
        .await,
    )
}

fn client() -> &'static Client<HttpConnector, Empty<Bytes>> {
    static CLIENT: OnceLock<Client<HttpConnector, Empty<Bytes>>> = OnceLock::new();
    CLIENT.get_or_init(|| Client::builder(TokioExecutor::new()).build_http())
}

// `response.text()`: UTF-8 with replacement, a leading BOM removed.
fn text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.strip_prefix('\u{feff}').unwrap_or(&text).to_owned()
}

/// `upstream(base, path)`: a GET within 10 s, body included. A failed
/// connection is 502; a non-2xx answer maps through `upstreamStatus` with
/// the answer's trimmed text in the (logged) message.
pub async fn upstream(base: &str, path: &str) -> Result<Bytes> {
    let deadline = Instant::now() + UPSTREAM_TIMEOUT;
    let unavailable = || Error::http(502, format!("Unavailable upstream: {base}"));
    let uri: hyper::Uri = format!("{base}{path}").parse().map_err(|_| unavailable())?;
    // Node's fetch followed redirects; the internal services never send one.
    let response = match tokio::time::timeout_at(deadline, client().get(uri)).await {
        Ok(Ok(response)) => response,
        _ => return Err(unavailable()),
    };
    let status = response.status().as_u16();
    let body = match tokio::time::timeout_at(deadline, response.into_body().collect()).await {
        Err(_) => return Err(Error::new("The operation was aborted due to timeout")),
        Ok(Err(error)) => return Err(Error::new(error.to_string())),
        Ok(Ok(collected)) => collected.to_bytes(),
    };
    if !(200..=299).contains(&status) {
        let detail = text(&body);
        let detail = crate::validation::js_trim(&detail);
        return Err(Error::http(
            upstream_status(status),
            format!("Upstream {status}: {detail}"),
        ));
    }
    Ok(body)
}

/// `getJson(base, path)`: `parseJson` of the upstream text.
pub async fn get_json<T: DeserializeOwned>(base: &str, path: &str) -> Result<T> {
    parse_json_as(&text(&upstream(base, path).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use crate::events::{topics, ButtonPressed, Event};
    use crate::kafka::{EventPublications, EventSender, Log};

    const ANY: &str = "127.0.0.1:0";

    async fn servers(handler: Handler, ready: Ready) -> HttpServers {
        HttpServers::bind(
            ANY.parse().unwrap(),
            ANY.parse().unwrap(),
            handler,
            ready,
            require_get_method(),
        )
        .await
        .unwrap()
    }

    // A raw HTTP/1.1 exchange: the request bytes, then everything until the
    // server closes (a reset after a refused oversized head included).
    async fn exchange(address: SocketAddr, request: &str) -> String {
        let mut stream = TcpStream::connect(address).await.unwrap();
        let _ = stream.write_all(request.as_bytes()).await;
        let mut reply = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(2), stream.read_to_end(&mut reply))
            .await
            .expect("connection closes");
        String::from_utf8(reply).unwrap()
    }

    async fn status(address: SocketAddr, method: &str, path: &str) -> u16 {
        let reply = exchange(
            address,
            &format!("{method} {path} HTTP/1.1\r\nHost: test\r\n\r\n"),
        )
        .await;
        reply[9..12].parse().unwrap()
    }

    fn body(reply: &str) -> &str {
        reply
            .split_once("\r\n\r\n")
            .map(|(_, body)| body)
            .unwrap_or_default()
    }

    fn answering(body: &'static str) -> Handler {
        handler(move |_request, response| async move {
            response.write(200, body, "text/plain", &[]).await;
            Ok(())
        })
    }

    // http.test.ts "health probes use a separate port and never become public
    // routes, including during replay".
    #[tokio::test]
    async fn health_probes_use_a_separate_port() {
        let ready = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&ready);
        let mut servers = servers(
            answering("data"),
            ready_now(move || flag.load(Ordering::SeqCst)),
        )
        .await;
        for path in ["/healthz", "/readyz"] {
            assert_eq!(status(servers.application, "GET", path).await, 404);
        }
        assert_eq!(status(servers.probes, "GET", "/healthz").await, 200);
        assert_eq!(status(servers.probes, "GET", "/readyz").await, 503);
        ready.store(true, Ordering::SeqCst);
        assert_eq!(status(servers.probes, "GET", "/readyz").await, 200);
        assert_eq!(
            status(servers.probes, "GET", "/internal/counter").await,
            404
        );
        assert_eq!(status(servers.probes, "POST", "/healthz").await, 405);
        servers.close().await;
    }

    // http.test.ts "cached readiness coalesces concurrent checks and retains a
    // short result".
    #[tokio::test]
    async fn cached_readiness_coalesces_concurrent_checks() {
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&calls);
        let check = cached_readiness(
            move || {
                let counted = Arc::clone(&counted);
                async move {
                    counted.fetch_add(1, Ordering::SeqCst);
                    Ok(true)
                }
            },
            Duration::from_millis(2_000),
        );
        let (a, b, c) = tokio::join!(check(), check(), check());
        assert_eq!((a, b, c), (true, true, true));
        assert!(check().await);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    // http.test.ts "unready application routes reject non-GET before
    // consulting readiness".
    #[tokio::test]
    async fn unready_routes_reject_non_get_before_readiness() {
        let checks = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&checks);
        let mut servers = servers(
            answering("data"),
            ready_now(move || {
                counted.fetch_add(1, Ordering::SeqCst);
                false
            }),
        )
        .await;
        for path in [
            "/m/M001/2026-07.csv",
            "/unknown",
            "/healthz",
            "/i/button-hovered",
            "/i/unknown",
        ] {
            for method in ["POST", "HEAD", "PUT", "DELETE", "OPTIONS"] {
                assert_eq!(
                    status(servers.application, method, path).await,
                    405,
                    "{method} {path}"
                );
            }
        }
        assert_eq!(checks.load(Ordering::SeqCst), 0);
        assert_eq!(
            status(servers.application, "GET", "/m/M001/2026-07.csv").await,
            503
        );
        assert_eq!(checks.load(Ordering::SeqCst), 1);
        servers.close().await;
    }

    // http.test.ts "upstream 503 stays 503 and carries its plain-text error body".
    #[tokio::test]
    async fn upstream_503_stays_503() {
        let mut servers = servers(
            handler(|_request, response| async move {
                response
                    .write(503, "no healthy upstream", "text/plain", &[])
                    .await;
                Ok(())
            }),
            ready_now(|| true),
        )
        .await;
        let error = upstream(&format!("http://{}", servers.application), "/")
            .await
            .unwrap_err();
        assert_eq!(error.status(), Some(503));
        assert!(error.message().contains("no healthy upstream"), "{error}");
        let unavailable = upstream("http://127.0.0.1:1", "/").await.unwrap_err();
        assert_eq!(
            (unavailable.status(), unavailable.message()),
            (Some(502), "Unavailable upstream: http://127.0.0.1:1")
        );
        servers.close().await;
    }

    // http.test.ts "public errors use generic bodies while preserving internal
    // details in logs" (the log is stdout; the bodies are checked here).
    #[tokio::test]
    async fn public_errors_use_generic_bodies() {
        let errors = Arc::new(Mutex::new(vec![
            Error::new("Graph disagreement: private projection JSON"),
            Error::http(
                502,
                "Unavailable upstream: http://settlement.acme.svc.cluster.local:8080",
            ),
            Error::http(404, "Upstream 404: private graph contents"),
        ]));
        let mut servers = servers(
            handler(move |_request, _response| {
                let error = lock(&errors).pop().unwrap();
                async move { Err(error) }
            }),
            ready_now(|| true),
        )
        .await;
        for (expected, text) in [
            (404, "not found\n"),
            (502, "bad gateway\n"),
            (500, "internal error\n"),
        ] {
            let reply = exchange(servers.application, "GET / HTTP/1.1\r\nHost: test\r\n\r\n").await;
            assert!(
                reply.starts_with(&format!("HTTP/1.1 {expected} ")),
                "{reply}"
            );
            assert_eq!(body(&reply), text);
        }
        servers.close().await;
    }

    // http.test.ts "JSON HTTP round trips never round BigInt money through Number".
    #[tokio::test]
    async fn json_round_trips_keep_money_exact() {
        let mut servers = servers(
            handler(|_request, response| async move {
                json(
                    &response,
                    &serde_json::json!({"amount": 9_007_199_254_740_993_i64, "transactions": 1}),
                    200,
                )
                .await;
                Ok(())
            }),
            ready_now(|| true),
        )
        .await;
        let reply = exchange(servers.application, "GET / HTTP/1.1\r\nHost: test\r\n\r\n").await;
        assert_eq!(
            body(&reply),
            "{\"amount\":9007199254740993,\"transactions\":1}\n"
        );
        let value: Value = get_json(&format!("http://{}", servers.application), "/")
            .await
            .unwrap();
        assert_eq!(value["amount"].as_i64(), Some(9_007_199_254_740_993));
        servers.close().await;
    }

    // http.test.ts "a pipelined connection invokes only one handler and
    // forwarding overhead fits above 8192 bytes".
    #[tokio::test]
    async fn a_pipelined_connection_invokes_one_handler() {
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&calls);
        let ready: Ready = Arc::new(|| {
            Box::pin(async {
                tokio::time::sleep(Duration::from_millis(10)).await;
                true
            })
        });
        let mut servers = servers(
            handler(move |_request, response| {
                counted.fetch_add(1, Ordering::SeqCst);
                async move {
                    response.write(200, "CSV", "text/plain", &[]).await;
                    Ok(())
                }
            }),
            ready,
        )
        .await;
        let request = format!(
            "GET / HTTP/1.1\r\nHost: {}\r\nX-Pad: {}\r\n\r\n",
            servers.application,
            "x".repeat(8_500)
        );
        let reply = exchange(servers.application, &request.repeat(3)).await;
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(reply.matches("HTTP/1.1 200").count(), 1);
        assert!(reply.contains("Connection: close"), "{reply}");
        assert!(reply.ends_with("CSV"));
        servers.close().await;
    }

    #[tokio::test]
    async fn responses_keep_the_node_head_and_limits() {
        let mut servers = servers(answering("CSV"), ready_now(|| true)).await;
        let reply = exchange(
            servers.application,
            "GET /x?y=1 HTTP/1.1\r\nHost: test\r\n\r\n",
        )
        .await;
        let head = reply
            .split("\r\n")
            .map(|line| line.split(':').next().unwrap_or_default())
            .collect::<Vec<_>>();
        assert_eq!(
            head[..6],
            [
                "HTTP/1.1 200 OK",
                "Content-Type",
                "Content-Length",
                "Connection",
                "Date",
                ""
            ]
        );
        // Node 24.11.1 with `maxHeaderSize: 32_768`, measured: these heads
        // pass with the largest pad below and get 431 with one byte more.
        // Node counts the target, names and values only, so the raw heads
        // (32,792 and 32,832 bytes) exceed the limit.
        let one_pad = |pad: usize| {
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\nX-Pad: {}\r\n\r\n",
                "x".repeat(pad)
            )
        };
        let ten_headers = |pad: usize| {
            let headers: String = (0..10).map(|i| format!("X-H{i}: v\r\n")).collect();
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\n{headers}X-Pad: {}\r\n\r\n",
                "x".repeat(pad)
            )
        };
        for (head, largest) in [
            (&one_pad as &dyn Fn(usize) -> String, 32_753),
            (&ten_headers, 32_703),
        ] {
            let passing = head(largest);
            assert!(passing.len() > 32_768);
            assert!(exchange(servers.application, &passing)
                .await
                .starts_with("HTTP/1.1 200 "));
            // Node's bare 431, then the socket closes.
            let refused = exchange(servers.application, &head(largest + 1)).await;
            assert_eq!(
                refused,
                "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n"
            );
        }
        servers.close().await;
    }

    // Node 24.11.1 with `maxHeaderSize: 32_768`, measured: the head is
    // counted as it arrives, so a client that stalls once the count reaches
    // the limit gets the bare 431 at once (not a 408 after 5 s), and so does
    // a raw head over twice the limit (not hyper's own 431). A value's
    // trailing spaces and tabs count, its leading ones and a blank value do
    // not; the target counts.
    #[tokio::test]
    async fn heads_are_counted_as_they_arrive() {
        let mut servers = servers(answering("ok"), ready_now(|| true)).await;
        let pad = |n: usize| "x".repeat(n);
        for refused in [
            format!("GET / HTTP/1.1\r\nHost: test\r\nX-Pad: {}", pad(32_754)),
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\nX-Pad: {}\r\n\r\n",
                pad(70_000)
            ),
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\nX-Pad: {} \r\n\r\n",
                pad(32_753)
            ),
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\nX-Pad: {}\t\r\n\r\n",
                pad(32_753)
            ),
            format!("GET /{} HTTP/1.1\r\nHost: test\r\n\r\n", pad(32_759)),
        ] {
            assert_eq!(
                exchange(servers.application, &refused).await,
                "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n"
            );
        }
        for passing in [
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\nX-Pad:   {}\r\n\r\n",
                pad(32_753)
            ),
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\nX-E:   \r\nX-Pad: {}\r\n\r\n",
                pad(32_750)
            ),
            format!("GET /{} HTTP/1.1\r\nHost: test\r\n\r\n", pad(32_758)),
        ] {
            let reply = exchange(servers.application, &passing).await;
            assert!(reply.starts_with("HTTP/1.1 200 "), "{reply:.60}");
        }
        servers.close().await;
    }

    // Node 24.11.1 with the kernel's `headersTimeout`/`requestTimeout` of
    // 5 s, measured: an idle connection, a partial head and a partial body
    // each get exactly these bytes after 5 s, and the socket closes; the
    // handler's own answer is never written.
    #[tokio::test]
    async fn late_heads_and_bodies_get_node_bare_408() {
        let written = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&written);
        let mut servers = servers(
            handler(move |mut request, response| {
                let record = Arc::clone(&record);
                async move {
                    let result = request.read_json().await;
                    let status = if result.is_ok() { 200 } else { 408 };
                    let wrote = response.write(status, "answer", "text/plain", &[]).await;
                    lock(&record).push(wrote);
                    result.map(|_| ())
                }
            }),
            ready_now(|| true),
        )
        .await;
        let address = servers.application;
        let late = |request: &'static str| async move {
            let mut stream = TcpStream::connect(address).await.unwrap();
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut reply = Vec::new();
            let started = Instant::now();
            tokio::time::timeout(Duration::from_secs(8), stream.read_to_end(&mut reply))
                .await
                .expect("connection closes")
                .unwrap();
            (String::from_utf8(reply).unwrap(), started.elapsed())
        };
        let (idle, head, body) = tokio::join!(
            late(""),
            late("GET / HTTP/1.1\r\nHost: test\r\n"),
            late("GET / HTTP/1.1\r\nHost: test\r\nContent-Length: 10\r\n\r\n{}"),
        );
        for (reply, elapsed) in [idle, head, body] {
            assert_eq!(
                reply,
                "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n"
            );
            assert!(elapsed >= Duration::from_millis(4_900), "{elapsed:?}");
        }
        assert_eq!(*lock(&written), [false]);
        servers.close().await;
    }

    // Node 24.11.1 with the kernel's settings, measured: both timeouts count
    // from the request's first byte, not from the end of its head or from
    // the accept. A head sent over 3 s and a body over 2.5 s more is 408; a
    // connection idle for 3 s whose request then takes 3 s is 200.
    #[tokio::test]
    async fn request_timeouts_count_from_the_first_byte() {
        let servers = servers(
            handler(|mut request, response| async move {
                request.read_json().await?;
                response.write(200, "ok", "text/plain", &[]).await;
                Ok(())
            }),
            ready_now(|| true),
        )
        .await;
        let address = servers.application;
        let paced = |steps: &'static [(u64, &'static str)]| async move {
            let mut stream = TcpStream::connect(address).await.unwrap();
            for (wait, text) in steps {
                tokio::time::sleep(Duration::from_millis(*wait)).await;
                let _ = stream.write_all(text.as_bytes()).await;
            }
            let mut reply = Vec::new();
            let _ = tokio::time::timeout(Duration::from_secs(8), stream.read_to_end(&mut reply))
                .await
                .expect("connection closes");
            String::from_utf8(reply).unwrap()
        };
        let (slow_body, late_start) = tokio::join!(
            paced(&[
                (0, "GET / HTTP/1.1\r\nHost: test\r\n"),
                (3_000, "Content-Length: 7\r\n\r\n{"),
                (2_500, "\"a\":1}"),
            ]),
            paced(&[
                (3_000, "GET / HTTP/1.1\r\n"),
                (3_000, "Host: test\r\nContent-Length: 2\r\n\r\n{}"),
            ]),
        );
        assert_eq!(
            slow_body,
            "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n"
        );
        assert!(
            late_start.starts_with("HTTP/1.1 200 OK\r\n"),
            "{late_start}"
        );
    }

    // `Response::write` is true once the response reached the client (the
    // button counts a press only then) and false when the client is gone.
    #[tokio::test]
    async fn write_reports_whether_the_response_was_delivered() {
        let written = Arc::new(Mutex::new(Vec::new()));
        let gone = Arc::new(tokio::sync::Notify::new());
        let (record, wait) = (Arc::clone(&written), Arc::clone(&gone));
        let mut servers = servers(
            handler(move |request, response| {
                let (record, wait) = (Arc::clone(&record), Arc::clone(&wait));
                async move {
                    if request.path() == "/late" {
                        wait.notified().await;
                    }
                    // Larger than the socket buffers: the client must read it.
                    let size = if request.path() == "/big" {
                        16 << 20
                    } else {
                        64
                    };
                    let wrote = response
                        .write(200, "x".repeat(size), "text/plain", &[])
                        .await;
                    lock(&record).push(wrote);
                    Ok(())
                }
            }),
            ready_now(|| true),
        )
        .await;
        let reply = exchange(
            servers.application,
            "GET /now HTTP/1.1\r\nHost: test\r\n\r\n",
        )
        .await;
        assert!(reply.starts_with("HTTP/1.1 200 "));
        let mut socket = TcpStream::connect(servers.application).await.unwrap();
        socket
            .write_all(b"GET /late HTTP/1.1\r\nHost: test\r\n\r\n")
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        socket.set_zero_linger().unwrap();
        drop(socket);
        tokio::time::sleep(Duration::from_millis(50)).await;
        gone.notify_one();
        tokio::time::timeout(Duration::from_secs(5), async {
            while lock(&written).len() < 2 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("both handlers wrote");
        // A client that stops reading and resets while the response is sent.
        let mut socket = TcpStream::connect(servers.application).await.unwrap();
        socket
            .write_all(b"GET /big HTTP/1.1\r\nHost: test\r\n\r\n")
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            lock(&written).len(),
            2,
            "the large response is still being sent"
        );
        socket.set_zero_linger().unwrap();
        drop(socket);
        tokio::time::timeout(Duration::from_secs(5), async {
            while lock(&written).len() < 3 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the third handler wrote");
        assert_eq!(*lock(&written), [true, false, false]);
        servers.close().await;
    }

    #[test]
    fn objects_parse_as_json_parse_reads_them() {
        let parse = |text: &str| parse_object(text).map(|members| stringify(&members));
        let deep = format!("{}{}", "[".repeat(2_000), "]".repeat(2_000));
        assert_eq!(
            parse(&format!(
                r#"{{"a":{deep},"b":1e400,"c":"\ud800\ud83d\ude00\udc00","d":"\\ud800"}}"#
            )),
            Some(format!(
                r#"{{"a":null,"b":null,"c":"{}","d":"\\ud800"}}"#,
                "\u{fffd}\u{1f600}\u{fffd}"
            ))
        );
        assert_eq!(
            parse(r#"{"b":1,"a":2,"b":3}"#),
            Some(r#"{"b":3,"a":2}"#.to_owned())
        );
        for refused in ["[]", "null", "\"x\"", "{", "{\"a\":1}x", "{\"a\":\\u0041}"] {
            assert_eq!(parse(refused), None, "{refused}");
        }
    }

    #[tokio::test]
    async fn read_json_limits_and_validates_bodies() {
        let mut servers = servers(
            handler(|mut request, response| async move {
                let input = request.read_json().await?;
                response
                    .write(200, stringify(&input), "application/json", &[])
                    .await;
                Ok(())
            }),
            ready_now(|| true),
        )
        .await;
        let post = |payload: String| {
            format!(
                "GET / HTTP/1.1\r\nHost: test\r\nContent-Length: {}\r\n\r\n{payload}",
                payload.len()
            )
        };
        assert_eq!(
            body(&exchange(servers.application, &post("{\"b\":1,\"a\":2}".to_owned())).await),
            "{\"b\":1,\"a\":2}"
        );
        for (payload, expected) in [
            ("[]".to_owned(), "HTTP/1.1 400 "),
            ("{".to_owned(), "HTTP/1.1 400 "),
            (format!("\"{}\"", "x".repeat(4_095)), "HTTP/1.1 413 "),
        ] {
            assert!(exchange(servers.application, &post(payload))
                .await
                .starts_with(expected));
        }
        servers.close().await;
    }

    struct Hung;

    impl EventSender for Hung {
        async fn send(&self, _topic: &str, _key: &str, _value: &str) -> Result<()> {
            std::future::pending().await
        }
    }

    // http.test.ts "SIGTERM begins publication cancellation before draining a
    // handler that already answered 200": a real SIGTERM to this process, then
    // what `serve()` runs on it, without a child process.
    #[tokio::test]
    async fn shutdown_cancels_publications_before_draining_an_answered_handler() {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&lines);
        let log: Log = Arc::new(move |line| lock(&sink).push(line));
        let events = Arc::new(EventPublications::new(
            Hung,
            Box::new(|| Box::pin(async { Ok(()) })),
            Duration::from_millis(30),
            log,
        ));
        let publications = Arc::clone(&events);
        let mut servers = servers(
            handler(move |_request, response| {
                let events = Arc::clone(&publications);
                async move {
                    response.write(200, "CSV", "text/plain", &[]).await;
                    let event = Event::ButtonPressed(ButtonPressed::new(
                        "lost-after-200".to_owned(),
                        "M001".to_owned(),
                        "2026-07".to_owned(),
                        "2026-10-22T00:00:00.000Z".to_owned(),
                    ));
                    events.publish(topics::PRESSED, &event, None).await
                }
            }),
            ready_now(|| true),
        )
        .await;
        let reply = exchange(servers.application, "GET / HTTP/1.1\r\nHost: test\r\n\r\n").await;
        assert!(reply.starts_with("HTTP/1.1 200 "));
        assert_eq!(body(&reply), "CSV");
        let closing = Arc::clone(&events);
        // The handlers are installed before the signal is sent, as
        // `process.once` was before the test's `child.kill("SIGTERM")`.
        let signalled = termination();
        let killed = std::process::Command::new("kill")
            .args(["-TERM", &std::process::id().to_string()])
            .status()
            .expect("kill runs");
        assert!(killed.success());
        let code = tokio::time::timeout(
            Duration::from_secs(5),
            serve_until(
                &mut servers,
                signalled,
                SHUTDOWN_DEADLINE,
                || events.begin_shutdown(),
                async move { closing.close() },
            ),
        )
        .await
        .expect("shutdown finishes");
        assert_eq!(code, 0);
        let lines = lock(&lines);
        assert!(
            lines.iter().any(
                |line| line.starts_with("Lost event acknowledgement at shutdown")
                    && line.contains("lost-after-200")
            ),
            "{lines:?}"
        );
    }

    // `serve()` exited 1 when shutdown outlived its deadline or failed.
    #[tokio::test]
    async fn serve_exits_1_past_the_deadline_or_without_a_signal() {
        for (signalled, cleanup, expected) in [
            (Ok(()), false, 0),
            (Ok(()), true, 1),
            (Err(std::io::Error::other("no signal handler")), false, 1),
        ] {
            let mut servers = servers(
                handler(|_request, response| async move {
                    response.write(200, "", "text/plain", &[]).await;
                    Ok(())
                }),
                ready_now(|| true),
            )
            .await;
            let hung = cleanup;
            let code = serve_until(
                &mut servers,
                async { signalled },
                Duration::from_millis(100),
                || {},
                async move {
                    if hung {
                        std::future::pending::<()>().await;
                    }
                },
            )
            .await;
            assert_eq!(code, expected);
        }
    }

    #[test]
    fn error_bodies_and_upstream_statuses() {
        assert_eq!(error_body(413), "request too large");
        assert_eq!(error_body(418), "request failed");
        assert_eq!(
            [200, 404, 418, 503].map(upstream_status),
            [502, 404, 502, 503]
        );
        let stamp = utc_timestamp();
        assert_eq!(
            (stamp.len(), &stamp[10..11], &stamp[19..]),
            (23, " ", " UTC")
        );
    }
}
