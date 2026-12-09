import { connect } from "node:net";

// Observes how one page response ends, over raw HTTP/1.0 and HTTP/1.1. Use it
// through the ingress while a hole's downstream (settlement or counter) is
// failing, to see what a client gets when a hole fails. It only sends GET
// requests; inducing the failure is up to the operator.
//
//   node tools/fault-probe.ts --base-url http://127.0.0.1:8098 --path /m/M001/2026-07.html
//
// With `--repeat N` it sends N requests per version and prints how many ended
// each way (`outcome`): a failure before the head is Chapter 1's 502, after the
// head a truncated 200 (README C-15). With `--expect` it exits 1 unless every
// response ended that way (`meets`).
//
// Since Chapter 5 (D1) a period page's holes cross one more hop: portal-next
// reads each hole's markup from portal-leptos, which reads settlement and
// counter. Each failure ends as before:
//   - settlement or counter failing for portal-leptos (Istio abort on their
//     data port for source app portal-leptos): portal-leptos answers the
//     kernel's mapped status (an abort's 503 stays 503, 404 stays 404, any
//     other failure is 502) and the hole fails after the head:
//     `--expect truncated`;
//   - portal-leptos failing, or answering after getJson's 10 s (Istio abort or
//     delay on its port 8080): `--expect truncated`;
//   - portal-leptos not ready (scaled to zero): the route's readiness gate
//     answers before Next renders: `--expect 503`.

export interface ProbeResult {
  version: "1.0" | "1.1";
  statusLine: string;
  framing: string;
  bytes: number;
  // Wire bytes after the head (chunk-size lines included when chunked).
  bodyBytes: number;
  // The page itself: chunked framing removed.
  payloadBytes: number;
  terminatingChunk?: boolean;
  htmlEnd: boolean;
  ending: string;
  elapsed: number;
}

// Decodes as much of a chunked body as arrived (a partial last chunk counts)
// and says whether its `0\r\n\r\n` terminating chunk arrived.
export function dechunk(body: Buffer): { payload: Buffer; terminated: boolean } {
  const parts: Buffer[] = [];
  let position = 0;
  for (;;) {
    const line = body.indexOf("\r\n", position);
    if (line < 0) return { payload: Buffer.concat(parts), terminated: false };
    const size = parseInt(body.toString("latin1", position, line).split(";")[0], 16);
    if (Number.isNaN(size)) return { payload: Buffer.concat(parts), terminated: false };
    if (size === 0) return { payload: Buffer.concat(parts), terminated: body.indexOf("\r\n", line + 2) === line + 2 };
    parts.push(body.subarray(line + 2, Math.min(line + 2 + size, body.length)));
    position = line + 2 + size + 2;
    if (position > body.length) return { payload: Buffer.concat(parts), terminated: false };
  }
}

export function probe(base: string, path: string, version: "1.0" | "1.1", timeout = 30_000): Promise<ProbeResult> {
  const url = new URL(base);
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks: Buffer[] = [];
    let ending = "timeout (client closed)";
    const socket = connect({ host: url.hostname, port: Number(url.port || 80) }, () => {
      socket.write(`GET ${path} HTTP/${version}\r\nHost: ${url.host}\r\n\r\n`);
    });
    socket.setTimeout(timeout, () => socket.destroy());
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    // FIN from the peer arrives as 'end'; a reset arrives as ECONNRESET.
    socket.on("end", () => { ending = "FIN"; });
    socket.on("error", (error: NodeJS.ErrnoException) => { ending = error.code === "ECONNRESET" ? "RST (ECONNRESET)" : `error ${error.code ?? error.message}`; });
    socket.on("close", () => {
      const bytes = Buffer.concat(chunks);
      const boundary = bytes.indexOf("\r\n\r\n");
      const head = bytes.toString("latin1", 0, boundary < 0 ? bytes.length : boundary);
      const body = boundary < 0 ? Buffer.alloc(0) : bytes.subarray(boundary + 4);
      const length = /^content-length:\s*(\d+)\s*$/im.exec(head);
      const chunked = /^transfer-encoding:\s*chunked\s*$/im.test(head);
      const decoded = chunked ? dechunk(body) : { payload: body, terminated: false };
      resolve({
        version,
        statusLine: head.split("\r\n", 1)[0],
        framing: length ? `Content-Length ${length[1]}` : chunked ? "chunked" : "close-delimited",
        bytes: bytes.length,
        bodyBytes: body.length,
        payloadBytes: decoded.payload.length,
        ...(chunked ? { terminatingChunk: decoded.terminated } : {}),
        // The document must end the page; `</html>` inside a script would not.
        htmlEnd: decoded.payload.toString("latin1").trimEnd().endsWith("</html>"),
        ending,
        elapsed: Date.now() - started,
      });
    });
  });
}

// One line per way a response can end; the tally counts these.
export function outcome(result: ProbeResult): string {
  const status = result.statusLine.split(" ")[1] ?? "none";
  if (status !== "200") return `${status} ${result.framing}`;
  const complete = result.htmlEnd && result.terminatingChunk !== false;
  return `200 ${result.framing} ${complete ? "complete" : "truncated"} ${result.ending}`;
}

// `--expect`: `truncated` or `complete` (a 200, and how its page ended) or a
// status code. `truncated` is the failure README C-15 describes and nothing
// else: the server closed the connection (FIN) after part of the page, in the
// framing that lets a client tell, HTTP/1.1 chunked without the terminating
// chunk or HTTP/1.0 close-delimited without `</html>`. A hang the probe gave up
// on, a reset or a short Content-Length body is not that.
export function meets(result: ProbeResult, expect: string): boolean {
  const line = outcome(result);
  if (expect === "truncated") {
    const framed = result.version === "1.1"
      ? result.framing === "chunked" && result.terminatingChunk === false
      : result.framing === "close-delimited" && !result.htmlEnd;
    return line.startsWith("200 ") && result.ending === "FIN" && framed;
  }
  if (expect === "complete") return line.startsWith("200 ") && line.includes(" complete ");
  return /^\d{3}$/.test(expect) && line.startsWith(`${expect} `);
}

export function tally(results: readonly ProbeResult[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const result of results) counts.set(outcome(result), (counts.get(outcome(result)) ?? 0) + 1);
  return counts;
}

function option(name: string, fallback?: string): string {
  const index = process.argv.indexOf(name);
  const value = index < 0 ? fallback : process.argv[index + 1];
  if (value === undefined) throw new Error(`Usage: node tools/fault-probe.ts --base-url http://127.0.0.1:8098 --path /m/M001/2026-07.html [--repeat N] [--expect truncated|complete|<status>]`);
  return value;
}

if (import.meta.main) {
  const base = option("--base-url", "http://127.0.0.1:8098");
  const path = option("--path", "/m/M001/2026-07.html");
  const repeat = Number(option("--repeat", "1"));
  const expect = process.argv.includes("--expect") ? option("--expect") : undefined;
  if (new URL(base).protocol !== "http:") throw new Error("A direct HTTP ingress URL is required");
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat must be a positive integer");
  if (expect !== undefined && !/^(truncated|complete|\d{3})$/.test(expect)) throw new Error("--expect must be truncated, complete or a status code");
  const all: ProbeResult[] = [];
  for (const version of ["1.0", "1.1"] as const) {
    if (repeat === 1) {
      const result = await probe(base, path, version);
      all.push(result);
      console.log(`HTTP/${version} ${path}`);
      for (const [key, value] of Object.entries(result)) if (key !== "version") console.log(`  ${key}: ${String(value)}`);
      console.log(`  outcome: ${outcome(result)}`);
      continue;
    }
    const results: ProbeResult[] = [];
    // Sequential, one connection at a time, like every other probe.
    for (let index = 0; index < repeat; index++) results.push(await probe(base, path, version));
    all.push(...results);
    console.log(`HTTP/${version} ${path} x${repeat}`);
    for (const [line, count] of tally(results)) console.log(`  ${count} x ${line}`);
  }
  if (expect !== undefined) {
    const missed = all.filter((result) => !meets(result, expect)).length;
    console.log(missed === 0 ? `PASS: all ${all.length} responses ${expect}` : `FAIL: ${missed} of ${all.length} responses not ${expect}`);
    if (missed !== 0) process.exitCode = 1;
  }
}
