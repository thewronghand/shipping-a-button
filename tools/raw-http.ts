import { connect } from "node:net";

// A status code, or "closed": the peer closes the connection without
// sending a single response byte (README C-13, client FIN sent immediately
// after the request).
export type Outcome = number | "closed";
// The statuses one connection must yield for an outcome, in order.
export function expectedStatuses(outcome: Outcome): number[] {
  return outcome === "closed" ? [] : [outcome];
}
// Bound for the close a "closed" outcome expects. rawSocketCase uses it as the
// socket's idle timeout, so a peer that neither answers nor closes within it
// fails the case as a timeout, never as a close.
export const closeWithinMs = 3_000;

export interface RawCase {
  name: string;
  group: "contract" | "C-13" | "C-14";
  request: Buffer;
  status: Outcome;
  delta: number;
  baselineStatus: Outcome;
  baselineDelta: number;
  followups?: Buffer[];
  timeout?: boolean;
  // Half-close the write side (FIN) immediately after writing the request,
  // still reading. The pinned outcome holds for this immediate FIN only.
  halfClose?: boolean;
  bodyPath?: string;
  // Exact expected body of a non-200 reply, where it identifies the responder.
  body?: string;
  // "streamed" only for a 200 HTML page (D1). Everything else must keep
  // Chapter 1's Content-Length framing. "activator" only for the registered
  // C-14 400 that Knative's activator writes chunked (Chapter 3).
  framing: Framing;
  headers: HeaderClass;
}

export type Framing = "length" | "streamed" | "activator";

// Exact public response header names per route class, as the ingress emits
// them (measured through Envoy on 2026-12-04). Any header a future Next,
// workerd or Envoy default adds fails parity.
export type HeaderClass = "html" | "json" | "csv" | "redirect" | "error" | "gateway" | "asset" | "activator";
const upstream = ["connection", "date", "server", "x-envoy-upstream-service-time"];
export function expectedHeaderNames(headerClass: HeaderClass, head: string): string[] {
  const names = {
    // Streamed pages: chunked to HTTP/1.1, close-delimited to HTTP/1.0.
    html: [...upstream, "content-type", ...(head.startsWith("HTTP/1.1 ") ? ["transfer-encoding"] : [])],
    json: [...upstream, "content-type", "content-length"],
    csv: [...upstream, "content-type", "content-length", "content-disposition"],
    redirect: [...upstream, "content-type", "content-length", "location"],
    // Application error bodies (404, 405, 413, 503).
    error: [...upstream, "content-type", "content-length"],
    // Replies Envoy generates itself (400, 408, 404 without a route).
    gateway: ["connection", "content-length", "content-type", "date", "server"],
    // Next's build assets (README C-15): immutable, Content-Length framed.
    asset: [...upstream, "content-type", "content-length", "cache-control"],
    // Knative's activator rejecting a malformed /api/ target (README C-14).
    activator: [...upstream, "content-type", "transfer-encoding"],
  }[headerClass];
  return names.sort();
}
export function headerNames(head: string): string[] {
  return head.split("\r\n").slice(1).map((line) => line.slice(0, line.indexOf(":")).toLowerCase()).sort();
}
export function assertHeaderClass(head: string, headerClass: HeaderClass, label: string): void {
  const actual = headerNames(head);
  const expected = expectedHeaderNames(headerClass, head);
  if (actual.join(",") !== expected.join(",")) throw new Error(`${label}: ${headerClass} response headers [${actual.join(", ")}] differ from [${expected.join(", ")}]`);
}

// `length` is the number of wire bytes the response occupied (head + framing).
export interface RawResponse { status: number; headers: string; body: Buffer; length: number }

// Decodes a chunked body starting at `start`. Returns undefined until the
// terminating chunk and its trailer section have arrived.
function chunked(bytes: Buffer, start: number): { body: Buffer; end: number } | undefined {
  const parts: Buffer[] = [];
  let position = start;
  for (;;) {
    const line = bytes.indexOf("\r\n", position);
    if (line < 0) return undefined;
    const size = /^([0-9a-f]+)(?:;[^\r\n]*)?$/i.exec(bytes.toString("latin1", position, line));
    if (!size) throw new Error("Invalid chunk size line");
    const length = parseInt(size[1], 16);
    position = line + 2;
    if (length === 0) {
      // Trailer fields (none expected) end with an empty line.
      const trailer = bytes.indexOf("\r\n", position);
      if (trailer < 0) return undefined;
      if (trailer !== position) throw new Error("Unexpected chunked trailer fields");
      return { body: Buffer.concat(parts), end: trailer + 2 };
    }
    if (position + length + 2 > bytes.length) return undefined;
    if (bytes.toString("latin1", position + length, position + length + 2) !== "\r\n") throw new Error("Invalid chunk terminator");
    parts.push(bytes.subarray(position, position + length));
    position += length + 2;
  }
}

// Chapter 2 streams HTML (D1): a page arrives chunked to HTTP/1.1 clients and
// close-delimited to HTTP/1.0 clients. Only a `streamed` caller accepts that,
// and only for a 200 text/html response; CSV, JSON, redirects and every error
// still require Content-Length. Interim (1xx) responses are never acceptable.
export function parseResponses(bytes: Buffer, atEof = false, framing: Framing = "length"): RawResponse[] {
  const responses: RawResponse[] = [];
  let position = 0;
  while (position < bytes.length) {
    const boundary = bytes.indexOf("\r\n\r\n", position);
    if (boundary < 0) break;
    const headers = bytes.toString("latin1", position, boundary);
    const status = /^HTTP\/1\.[01] (\d{3}) /.exec(headers);
    const length = /^content-length:\s*(\d+)\s*$/im.exec(headers);
    const isChunked = /^transfer-encoding:\s*chunked\s*$/im.test(headers);
    if (!status || status[1].startsWith("1") || (length && isChunked)) throw new Error("Raw parity requires a framed HTTP/1.x response with Content-Length");
    const streamedPage = framing === "streamed" && status[1] === "200" && /^content-type:\s*text\/html; charset=utf-8\s*$/im.test(headers);
    const activatorError = framing === "activator" && status[1] === "400" && isChunked && /^content-type:\s*text\/plain; charset=utf-8\s*$/im.test(headers);
    if (!length && !streamedPage && !activatorError) throw new Error(`Raw parity requires Content-Length for this response (${headers.split("\r\n", 1)[0]})`);
    let body: Buffer;
    let end: number;
    if (length) {
      end = boundary + 4 + Number(length[1]);
      if (end > bytes.length) break;
      body = bytes.subarray(boundary + 4, end);
    } else if (isChunked) {
      const decoded = chunked(bytes, boundary + 4);
      if (!decoded) break;
      ({ body, end } = decoded);
    } else {
      // Close-delimited: complete only once the peer has closed.
      if (!atEof) break;
      end = bytes.length;
      body = bytes.subarray(boundary + 4, end);
    }
    // A streamed page that stops early still has a complete-looking frame when
    // it is close-delimited (HTTP/1.0); only its end shows the truncation.
    // React always closes the document. Content-Length framed pages are left
    // alone: their length already proves completeness, and Chapter 0's
    // redirect page has no </html>.
    if (streamedPage && !length && !body.toString("latin1").trimEnd().endsWith("</html>")) throw new Error(`Truncated page: the body does not end with </html> (${headers.split("\r\n", 1)[0]})`);
    responses.push({ status: Number(status[1]), headers, body, length: end - position });
    position = end;
  }
  return responses;
}

export async function rawSocketCase(base: string, scenario: RawCase): Promise<{ responses: RawResponse[]; elapsed: number }> {
  const url = new URL(base);
  if (url.protocol !== "http:") throw new Error("Raw parity requires a direct HTTP ingress URL");
  return new Promise((resolve, reject) => {
    // allowHalfOpen keeps reading after our FIN; the socket closes once the
    // peer has ended too.
    const socket = connect({ host: url.hostname, port: Number(url.port || 80), allowHalfOpen: scenario.halfClose === true });
    const chunks: Buffer[] = [];
    let sent = 0;
    let started = 0;
    let failure: Error | undefined;
    const mayClose = scenario.status === "closed" || scenario.baselineStatus === "closed";
    socket.setTimeout(scenario.timeout ? 8_000 : mayClose ? closeWithinMs : 15_000, () => {
      failure = new Error(`Raw socket timed out: ${scenario.name}`);
      socket.destroy();
    });
    socket.once("connect", () => {
      started = Date.now();
      socket.write(scenario.request);
      if (scenario.halfClose) socket.end();
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      try {
        // A sequential keep-alive client attempts its next request only after
        // reading the complete preceding response. Closing must stop the chain.
        const completed = parseResponses(Buffer.concat(chunks), false, scenario.framing).length;
        if (scenario.followups && completed > sent && sent < scenario.followups.length && !socket.destroyed) {
          socket.write(scenario.followups[sent++]);
        }
      } catch (error: unknown) { failure = error instanceof Error ? error : new Error(String(error)); socket.destroy(); }
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      // A peer may reset after delivering its first response while discarding
      // the next keep-alive write. Its completed response is still observable.
      if (error.code !== "ECONNRESET" && error.code !== "EPIPE") failure = error;
    });
    socket.once("close", () => {
      if (failure) { reject(failure); return; }
      try {
        const bytes = Buffer.concat(chunks);
        // Zero bytes is a result only where an expectation is "closed"; then
        // any byte at all must still parse as whole responses or fail here.
        if (bytes.length === 0 && mayClose) { resolve({ responses: [], elapsed: Date.now() - started }); return; }
        const responses = parseResponses(bytes, true, scenario.framing);
        const framedLength = responses.reduce((total, response) => total + response.length, 0);
        if (responses.length === 0 || framedLength !== bytes.length) throw new Error(`Incomplete raw response: ${scenario.name}`);
        resolve({ responses, elapsed: Date.now() - started });
      } catch (error: unknown) { reject(error); }
    });
  });
}

export function rawCases(authority: string): RawCase[] {
  const cases: RawCase[] = [];
  const paths = ["/api/periods.json", "/m/M001/2026-07.html", "/m/M001/2026-07.csv"];
  const csv = paths[2];
  const bytes = (text: string): Buffer => Buffer.from(text, "latin1");
  const request = (target: string, headers = "", method = "GET"): string => `${method} ${target} HTTP/1.1\r\nHost: ${authority}\r\n${headers}\r\n`;
  const sized = (target: string, size: number): Buffer => {
    const head = request(target, "X-Pad: \r\n");
    if (head.length > size) throw new Error("Authority exceeds raw header fixture size");
    return bytes(request(target, `X-Pad: ${"x".repeat(size - head.length)}\r\n`));
  };
  const add = (group: RawCase["group"], name: string, wire: Buffer, status: Outcome, delta: number, baselineStatus = status, baselineDelta = delta): RawCase => {
    // Every 200 here targets one of `paths`; every error is Envoy's own reply.
    // A "closed" case has no response, so it keeps its route's class.
    const target = paths.find((path) => wire.includes(path)) ?? "";
    const headers: HeaderClass = status !== 200 && status !== "closed" ? "gateway" : target.endsWith(".html") ? "html" : target.endsWith(".csv") ? "csv" : "json";
    const scenario: RawCase = { group, name, request: wire, status, delta, baselineStatus, baselineDelta, framing: headers === "html" ? "streamed" : "length", headers };
    cases.push(scenario);
    return scenario;
  };
  for (const version of ["1.0", "1.1"]) {
    const wire = bytes(`GET ${csv} HTTP/${version}\r\nHost: ${authority}\r\nConnection: keep-alive\r\n\r\n`);
    add("contract", `HTTP/${version} three pipelined CSV requests`, Buffer.concat([wire, wire, wire]), 200, 1);
    add("contract", `HTTP/${version} three sequential keep-alive CSV attempts`, wire, 200, 1).followups = [wire, wire];
  }
  for (const target of paths) {
    const delta = target === csv ? 1 : 0;
    for (const size of [7_851, 7_852, 8_191, 8_192]) add("contract", `${target}: ${size} client header bytes`, sized(target, size), 200, delta);
    for (const size of [8_193, 8_194, 12_000, 32_768]) add("contract", `${target}: ${size} client header bytes`, sized(target, size), 400, 0);
    for (const version of ["1.2", "1.9", "2.0", "0.9"]) add("contract", `${target}: unsupported HTTP/${version}`, bytes(`GET ${target} HTTP/${version}\r\nHost: ${authority}\r\n\r\n`), 400, 0);
    add("contract", `${target}: unsupported HTTP/1.2 without Host`, bytes(`GET ${target} HTTP/1.2\r\n\r\n`), 400, 0);
    for (const token of ["websocket", "foo"]) add("contract", `${target}: Upgrade ${token}`, bytes(request(target, `Connection: Upgrade\r\nUpgrade: ${token}\r\n`)), 200, delta).bodyPath = target;
    add("contract", `${target}: Expect 100-continue`, bytes(request(target, "Expect: 100-continue\r\n")), 200, delta).bodyPath = target;
    add("contract", `${target}: 150 small headers below 8192 bytes`, bytes(request(target, Array.from({ length: 150 }, (_, index) => `X-${index}: x\r\n`).join(""))), 200, delta);
    add("C-14", `${target}: version-less request line`, bytes(`GET ${target}\r\n\r\n`), 200, delta, 400, 0);
    add("C-14", `${target}: leading empty line before HTTP/2.0`, bytes(`\r\nGET ${target} HTTP/2.0\r\nHost: ${authority}\r\n\r\n`), 400, 0);
    // Same outcome as Chapter 0 (400/+0) for supported versions too; guards against a regression to Envoy's skip-leading-CRLF behaviour.
    for (const version of ["1.0", "1.1"]) for (const [label, eol] of [["CRLF", "\r\n"], ["LF", "\n"]]) add("C-14", `${target}: leading ${label} before HTTP/${version}`, bytes(`${eol}GET ${target} HTTP/${version}\r\nHost: ${authority}\r\n\r\n`), 400, 0);
    for (const byte of [0x80, 0xff, 0x7f]) {
      const label = `0x${byte.toString(16)}`;
      add("C-14", `${target}: ${label} in query`, bytes(request(`${target}?q=${String.fromCharCode(byte)}`)), 400, 0, 200, delta);
      add("C-14", `${target}: ${label} in path`, bytes(request(`${target}${String.fromCharCode(byte)}`)), 400, 0, 404, 0);
    }
    add("C-14", `${target}: header without colon`, bytes(request(target, "X-Broken\r\n")), 400, 0, 200, delta);
    for (const byte of [0x00, 0x01, 0x7f]) add("C-14", `${target}: control 0x${byte.toString(16).padStart(2, "0")} in header`, bytes(request(target, `X-Control: a${String.fromCharCode(byte)}b\r\n`)), 400, 0, 200, delta);
    add("C-14", `${target}: Content-Length with Transfer-Encoding`, bytes(request(target, "Content-Length: 0\r\nTransfer-Encoding: chunked\r\n") + "0\r\n\r\n"), 400, 0, 200, delta);
    add("C-14", `${target}: target without leading slash`, bytes(request(target.slice(1))), 400, 0, 404, 0);
  }
  const queryHead = request(csv + "?q=");
  add("contract", "CSV query: exactly 8192 client header bytes", bytes(request(csv + "?q=" + "x".repeat(8_192 - queryHead.length))), 200, 1);
  add("contract", "incomplete CSV headers: 408 after 5s", bytes(`GET ${csv} HTTP/1.1\r\nHost: ${authority}\r\nX-Incomplete: value`), 408, 0).timeout = true;
  // Chapter 3: invalid percent-encoding in the path. Chapter 0 never decodes
  // and answers 404. On /api/ Knative's activator (Go's URL parser) rejects it
  // with a chunked 400 before api-edge; pages and statements keep the 404.
  const apiEscape = (scenario: RawCase): void => { scenario.headers = "activator"; scenario.framing = "activator"; scenario.body = "400 Bad Request"; };
  for (const target of paths) {
    for (const escape of ["%zz", "%", "%ZZ", "%4"]) {
      const scenario = add("C-14", `${target}: invalid percent-encoding ${escape} in path`, bytes(request(target + escape)), target.startsWith("/api/") ? 400 : 404, 0, 404, 0);
      if (target.startsWith("/api/")) apiEscape(scenario);
      else { scenario.headers = "error"; scenario.body = "not found\n"; }
    }
  }
  for (const target of ["/api/%", "/api/%ZZ"]) apiEscape(add("C-14", `${target}: invalid percent-encoding`, bytes(request(target)), 400, 0, 404, 0));
  // Gateway replies since Chapter 1: Envoy rejects a Host with characters
  // outside RFC 3986 reg-name (400) and a transfer coding other than chunked
  // (501). Chapter 0 never parses headers and serves the target.
  for (const target of paths) {
    const delta = target === csv ? 1 : 0;
    for (const character of ["{", "^", "\"", "\\"]) add("C-14", `${target}: invalid Host character ${character}`, bytes(`GET ${target} HTTP/1.1\r\nHost: acme${character}example\r\n\r\n`), 400, 0, 200, delta);
    for (const version of ["1.0", "1.1"]) add("C-14", `${target}: HTTP/${version} Transfer-Encoding identity`, bytes(`GET ${target} HTTP/${version}\r\nHost: ${authority}\r\nTransfer-Encoding: identity\r\n\r\n`), 501, 0, 200, delta);
  }
  for (const target of ["/missing", csv, "host.example:443"]) add("C-14", `CONNECT ${target}`, bytes(request(target, "", "CONNECT")), target.startsWith("/") ? 400 : 404, 0, 405, 0);
  add("C-14", "OPTIONS * HTTP/1.1", bytes(request("*", "", "OPTIONS")), 404, 0, 405, 0);
  // README C-13: a complete request followed immediately by the client's FIN.
  // Chapter 0 answers it (a statement still counts); since Chapter 1 the
  // ingress Envoy has no half-close support and closes without a response.
  // The pinned "closed", +0 is the expectation for an immediate FIN only. The
  // outcome depends on when the FIN arrives relative to the response: a FIN
  // after the gateway has finished the response leaves a normal response,
  // and in between the request may already have been forwarded upstream when
  // the gateway closes (a CSV could then count +1 with zero bytes received;
  // inferred, not probed). parity prints a NOTE for that race; it is not pinned.
  for (const target of paths) {
    const delta = target === csv ? 1 : 0;
    for (const version of ["1.0", "1.1"]) {
      const wire = bytes(`GET ${target} HTTP/${version}\r\n${version === "1.1" ? `Host: ${authority}\r\n` : ""}\r\n`);
      add("C-13", `${target}: HTTP/${version} request then half-close`, wire, "closed", 0, 200, delta).halfClose = true;
    }
  }
  return cases;
}
