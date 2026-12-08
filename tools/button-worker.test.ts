// Chapter 5 (S-06): the Rust Worker (rust/button-worker) as its image ships
// it, its dist directory with the image's own config.capnp, run by workerd
// 1.20261202.1 (the darwin arm64 build of the version in the image). Only the
// two sockets and button's address are overridden on the command line. These
// are Chapter 2's handler tests (services/button-worker/src/handler.test.ts)
// on the wire, plus the probe Worker, which had none; src/lib.rs has the unit
// tests of the path check and the upstream URL. Responses are compared whole:
// status line, header lines in order, body (Date masked).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import type { Readable } from "node:stream";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../rust/button-worker/dist/", import.meta.url));
const workerd = fileURLToPath(new URL("../services/node_modules/.aspect_rules_js/@cloudflare+workerd-darwin-arm64@1.20261202.1/node_modules/@cloudflare/workerd-darwin-arm64/bin/workerd", import.meta.url));
// Both come from Bazel (//tools:button_worker_test). Under Bazel (TEST_SRCDIR
// set) a missing one fails every test, so a workerd upgrade that leaves the
// path above behind cannot pass as skips; elsewhere (plain `node --test`)
// every test skips.
const skip = process.env.TEST_SRCDIR === undefined && "not under Bazel";

const csv = "date,amount\n2026-07-01,100\n";
const disposition = 'attachment; filename="acme-statement-M001-2026-07.csv"';

// button's stand-in: what it was asked, and answers by merchant.
interface Seen { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: string }
let seen: Seen[] = [];
const button = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    seen.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() });
    const merchant = /^\/m\/(M\d+)\//.exec(request.url ?? "")?.[1];
    if (merchant === "M003") {
      const body = "GET only\n";
      response.writeHead(request.method === "GET" ? 200 : 405, { "Content-Type": "text/plain", "Content-Length": body.length });
      response.end(body);
    } else if (merchant === "M005") {
      // No length: the body streams through in pieces.
      response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" });
      response.write("a,b\n");
      setTimeout(() => response.end("1,2\n"), 50);
    } else {
      response.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": disposition, "Content-Length": csv.length,
        "X-Upstream": "dropped", "Set-Cookie": "a=b", "Cache-Control": "no-store",
      });
      response.end(request.method === "HEAD" ? undefined : csv);
    }
  });
});

let worker: ChildProcess | undefined;
const ports = { http: 0, probes: 0 };

before(async () => {
  if (skip) return;
  for (const path of [dist, workerd]) assert.ok(existsSync(path), `${path} is missing under Bazel`);
  await new Promise<void>((resolve) => button.listen(0, "127.0.0.1", resolve));
  const address = button.address();
  assert.ok(address !== null && typeof address === "object");
  worker = spawn(workerd, [
    "serve", "config.capnp",
    "--socket-addr", "http=127.0.0.1:0", "--socket-addr", "probes=127.0.0.1:0",
    "--external-addr", `button=127.0.0.1:${address.port}`,
    // workerd writes each socket's port here as it listens.
    "--control-fd", "3",
  ], { cwd: dist, stdio: ["ignore", "inherit", "inherit", "pipe"] });
  const control = worker.stdio[3] as Readable;
  let text = "";
  await new Promise<void>((resolve, reject) => {
    worker?.on("error", reject);
    worker?.on("exit", (code) => reject(new Error(`workerd exited with ${code}`)));
    control.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      for (const line of text.split("\n").filter((l) => l.trim() !== "")) {
        const event = JSON.parse(line) as { event: string; socket: "http" | "probes"; port: number };
        if (event.event === "listen") ports[event.socket] = event.port;
      }
      if (ports.http !== 0 && ports.probes !== 0) resolve();
    });
  });
});

after(() => {
  if (skip) return;
  worker?.removeAllListeners("exit");
  worker?.kill("SIGKILL");
  button.closeAllConnections();
  button.close();
});

// One request over its own connection; the whole response until the close.
function exchange(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("latin1").replace(/^Date: .*$/m, "Date: <date>")));
    socket.end(request);
  });
}

const request = (method: string, path: string, headers: string[] = [], body = "", host = "127.0.0.1:8098"): string =>
  [`${method} ${path} HTTP/1.1`, `Host: ${host}`, "Connection: close", ...headers, ...(body ? [`Content-Length: ${body.length}`] : []), "", body].join("\r\n");
const response = (status: string, headers: string[], body: string): string => [`HTTP/1.1 ${status}`, ...headers, "Connection: close", "", body].join("\r\n");
const plain = (status: string, body: string): string => response(status, [`Content-Length: ${body.length}`, "Content-Type: text/plain"], body);

test("the worker forwards only method, path and query to button and passes the CSV envelope through", { skip }, async () => {
  seen = [];
  const raw = await exchange(ports.http, request("GET", "/m/M001/2026-07.csv?q=xyz", ["Accept-Encoding: gzip", "X-Client: 1", "Cookie: s=1"]));
  assert.equal(raw, response("200 OK", [`Content-Length: ${csv.length}`, "Date: <date>", "Content-Type: text/csv; charset=utf-8", `Content-Disposition: ${disposition}`], csv));
  // No client header reaches button; the Host is button's own.
  assert.deepEqual(seen, [{ method: "GET", url: "/m/M001/2026-07.csv?q=xyz", headers: { host: "button.acme.svc.cluster.local:8080" }, body: "" }]);
});

test("the worker leaves method and error decisions to button and rejects non-statement paths itself", { skip }, async () => {
  seen = [];
  assert.equal(await exchange(ports.http, request("PUT", "/m/M003/2026-07.csv")), response("405 Method Not Allowed", ["Content-Length: 9", "Date: <date>", "Content-Type: text/plain"], "GET only\n"));
  for (const path of ["/healthz", "/m/M001/2026-07.html", "/m/m001/2026-07.csv", "/api/periods.json"]) {
    assert.equal(await exchange(ports.http, request("GET", path)), plain("404 Not Found", "not found\n"), path);
  }
  assert.deepEqual(seen.map(({ method, url }) => `${method} ${url}`), ["PUT /m/M003/2026-07.csv"]);
  seen = [];
  const head = await exchange(ports.http, request("HEAD", "/m/M018/2026-09.csv"));
  assert.equal(head, response("200 OK", [`Content-Length: ${csv.length}`, "Date: <date>", "Content-Type: text/csv; charset=utf-8", `Content-Disposition: ${disposition}`], ""));
  // A request body stays with the Worker; only the method goes on.
  await exchange(ports.http, request("POST", "/m/M001/2026-07.csv", ["Content-Type: text/plain"], "a=1"));
  assert.deepEqual(seen, [
    { method: "HEAD", url: "/m/M018/2026-09.csv", headers: { host: "button.acme.svc.cluster.local:8080" }, body: "" },
    { method: "POST", url: "/m/M001/2026-07.csv", headers: { host: "button.acme.svc.cluster.local:8080", "content-length": "0" }, body: "" },
  ]);
});

// The path and query are read with workerd's own URL parser, as the
// TypeScript read them: these Hosts are not valid IDNA labels, which the url
// crate's parser refused (a 500 without a press).
test("the worker forwards a statement under any Host workerd accepts", { skip }, async () => {
  seen = [];
  const hosts = ["xn--a", "XN--A", "xn--a.com", "xn--zz", "xn--abc-", "xn--ab-1a", "a.xn--b", "xn--"];
  for (const host of hosts) {
    const raw = await exchange(ports.http, request("GET", "/m/M001/2026-07.csv?q=1", [], "", host));
    assert.equal(raw, response("200 OK", [`Content-Length: ${csv.length}`, "Date: <date>", "Content-Type: text/csv; charset=utf-8", `Content-Disposition: ${disposition}`], csv), host);
  }
  assert.deepEqual(seen.map(({ url }) => url), hosts.map(() => "/m/M001/2026-07.csv?q=1"));
});

// What threw in the TypeScript rejects here too, and workerd answers its own
// 500: here `new URL(request.url)` for a Host workerd passed on but cannot
// parse back.
test("an exception is workerd's own 500 and reaches nothing", { skip }, async () => {
  seen = [];
  for (const host of ["999.1.1.1", "x:99999", "%zz"]) {
    const raw = await exchange(ports.http, request("GET", "/m/M001/2026-07.csv", [], "", host));
    assert.equal(raw, ["HTTP/1.1 500 Internal Server Error", "Connection: close", "Content-Length: 21", "", "Internal Server Error"].join("\r\n"), host);
  }
  assert.deepEqual(seen, []);
});

test("the worker streams a body of unknown length through as it comes", { skip }, async () => {
  const raw = await exchange(ports.http, request("GET", "/m/M005/2026-07.csv"));
  assert.equal(raw, response("200 OK", ["Transfer-Encoding: chunked", "Date: <date>", "Content-Type: text/csv; charset=utf-8"], "4\r\na,b\n\r\n4\r\n1,2\n\r\n0\r\n\r\n"));
});

test("the probe worker answers GET /healthz and /readyz only", { skip }, async () => {
  const text = (status: string, body: string): string => response(status, [`Content-Length: ${body.length}`, "Content-Type: text/plain"], body);
  for (const path of ["/healthz", "/readyz", "/healthz?x=1"]) {
    assert.equal(await exchange(ports.probes, request("GET", path)), text("200 OK", "ok\n"), path);
  }
  assert.equal(await exchange(ports.probes, request("POST", "/healthz", [], "x")), text("405 Method Not Allowed", "GET only\n"));
  assert.equal(await exchange(ports.probes, request("HEAD", "/readyz")), text("405 Method Not Allowed", "GET only\n").replace("GET only\n", ""));
  assert.equal(await exchange(ports.probes, request("GET", "/m/M001/2026-07.csv")), text("404 Not Found", "not found\n"));
});

// Last: it takes button away.
test("the worker answers 502 when button cannot be reached", { skip }, async () => {
  button.closeAllConnections();
  await new Promise<void>((resolve) => button.close(() => resolve()));
  assert.equal(await exchange(ports.http, request("GET", "/m/M001/2026-07.csv")), plain("502 Bad Gateway", "bad gateway\n"));
});
