import { connect } from "node:net";

// Observes how one page response ends, over raw HTTP/1.0 and HTTP/1.1. Use it
// through the ingress while a hole's downstream (settlement or counter) is
// failing, to see what a client gets when a hole fails after the 200 head.
// It only sends GET requests; inducing the failure is up to the operator.
//
//   node tools/fault-probe.ts --base-url http://127.0.0.1:8098 --path /m/M001/2026-07.html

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

function option(name: string, fallback?: string): string {
  const index = process.argv.indexOf(name);
  const value = index < 0 ? fallback : process.argv[index + 1];
  if (value === undefined) throw new Error(`Usage: node tools/fault-probe.ts --base-url http://127.0.0.1:8098 --path /m/M001/2026-07.html`);
  return value;
}

if (import.meta.main) {
  const base = option("--base-url", "http://127.0.0.1:8098");
  const path = option("--path", "/m/M001/2026-07.html");
  if (new URL(base).protocol !== "http:") throw new Error("A direct HTTP ingress URL is required");
  for (const version of ["1.0", "1.1"] as const) {
    const result = await probe(base, path, version);
    console.log(`HTTP/${version} ${path}`);
    for (const [key, value] of Object.entries(result)) if (key !== "version") console.log(`  ${key}: ${String(value)}`);
  }
}
