import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { topics } from "@acme/kernel";
import type { BeaconEvent, Merchant, Topic } from "@acme/kernel";
import { httpServers, json, writeResponse } from "@acme/kernel/http";
import { staticAssets } from "./assets.ts";
import type { Assets } from "./assets.ts";
import { contextHeader, lookup } from "./context.ts";
import { portalFront } from "./front.ts";

const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));
const merchant: Merchant = {
  merchant_id: "M001", merchant_name: "Shop", agency_id: "A01", agency_name: "Agency",
  distributor_id: "D01", distributor_name: "Distributor", fee_bp: 150,
};

async function fixture(render: (request: IncomingMessage, response: ServerResponse) => Promise<void>, assets: Assets = new Map()) {
  const downstream = createServer((request, response) => {
    void (async () => {
      if (request.url === "/internal/merchants") await json(response, [merchant]);
      else if (request.url === "/internal/m/M001") await json(response, merchant);
      else if (request.url === "/internal/periods") await json(response, { periods: ["2026-07"] });
      else await writeResponse(response, 404, "not found\n");
    })();
  });
  const backend = await listen(downstream);
  const sent: { topic: Topic; event: BeaconEvent; key?: string }[] = [];
  const state = { available: true, down: new Set<string>() };
  const handler = portalFront({ hierarchy: backend, settlement: backend, leptos: backend }, async (name) => state.available && !state.down.has(name),
    async (topic, event, key) => { sent.push({ topic, event, key }); }, render, assets);
  const { application, drain } = httpServers(handler, () => true);
  const base = await listen(application);
  return { base, sent, state, drain, close: () => Promise.all([application, downstream].map(close)) };
}

// Streams like Next: headers it should not leak, chunked body in two parts.
const streamingNext = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
  const context = lookup(String(request.headers[contextHeader]));
  assert.ok(context);
  response.setHeader("Vary", "rsc");
  response.setHeader("x-nextjs-stale-time", "300");
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.flushHeaders();
  response.write(`<!DOCTYPE html><p>${request.url} ${context.data.type} ${request.headers.rsc ?? "-"}</p>`);
  await new Promise((resolve) => setTimeout(resolve, 20));
  response.end("</html>");
};

test("admitted HTML streams through Next with Chapter 1 headers and publishes only after finish", async () => {
  const f = await fixture(streamingNext);
  try {
    for (const [path, internal, type] of [["/", "/", "index"], ["/index.html", "/", "index"], ["/m/M001/", "/m/M001", "merchant"],
      ["/m/M001/index.html", "/m/M001", "merchant"], ["/m/M001/2026-07.html", "/m/M001/2026-07", "period"], ["/m/M001/2026-07.html?q=x", "/m/M001/2026-07", "period"]]) {
      const response = await fetch(f.base + path, { headers: { RSC: "1" } });
      assert.equal(response.status, 200, path);
      assert.deepEqual([...response.headers.keys()].sort(), ["connection", "content-type", "date", "transfer-encoding"], path);
      assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(response.headers.get("connection"), "close");
      assert.equal(await response.text(), `<!DOCTYPE html><p>${internal} ${type} -</p></html>`, path);
      await f.drain();
    }
    assert.deepEqual(f.sent.map(({ topic, event, key }) => [topic, event.type, event.merchant_id, event.period, key]), [
      [topics["page-viewed"], "PageViewed", undefined, undefined, undefined],
      [topics["page-viewed"], "PageViewed", undefined, undefined, undefined],
      [topics["page-viewed"], "PageViewed", "M001", undefined, "M001"],
      [topics["page-viewed"], "PageViewed", "M001", undefined, "M001"],
      ...Array.from({ length: 2 }, () => [
        [topics["page-viewed"], "PageViewed", "M001", "2026-07", "M001"],
        [topics["period-selected"], "PeriodSelected", "M001", "2026-07", "M001"],
      ]).flat(),
    ]);
  } finally { await f.close(); }
});

test("405, 404, 301 and 503 are decided before Next renders anything", async () => {
  let renders = 0;
  const f = await fixture(async (request, response) => { renders++; await streamingNext(request, response); });
  try {
    for (const [path, method, status] of [
      ["/m/M001", "GET", 301], ["/m/M999/2026-07.html", "GET", 404], ["/m/M001/2026-13.html", "GET", 404],
      ["/m/M001/2026-07.html", "HEAD", 405], ["/m/M001/2026-07.html", "POST", 405], ["/missing", "PUT", 405],
      ["/api/periods.json", "GET", 404], ["/_next/static/chunks/x.js", "GET", 404], ["/m/M001/2026-07.HTML", "GET", 404],
    ] as const) {
      const response = await fetch(f.base + path, { method, redirect: "manual" });
      assert.equal(response.status, status, `${method} ${path}`);
      if (status === 301) assert.equal(response.headers.get("location"), "/m/M001/");
      await response.arrayBuffer();
    }
    // Raw targets that Next would normalize into a match never reach it.
    for (const target of ["/m/M001/./2026-07.html", "/m/X/../M001/2026-07.html", "//m/M001/2026-07.html", "/m/M001%2f2026-07.html", "/m/M001/2026-07.html/"]) {
      const status = await new Promise<string>((resolve, reject) => {
        const socket = connect(Number(new URL(f.base).port), "127.0.0.1", () => socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
        let text = "";
        socket.on("data", (chunk: Buffer) => { text += chunk.toString("latin1"); });
        socket.on("end", () => resolve(text.slice(9, 12)));
        socket.on("error", reject);
      });
      assert.equal(status, "404", target);
    }
    f.state.available = false;
    assert.equal((await fetch(f.base + "/m/M001/2026-07.html")).status, 503);
    await f.drain();
    assert.equal(renders, 0);
    assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

test("a period page also waits for portal-leptos, which renders its holes; other pages do not", async () => {
  let renders = 0;
  const f = await fixture(async (request, response) => { renders++; await streamingNext(request, response); });
  try {
    f.state.down.add("portal-leptos");
    assert.equal((await fetch(f.base + "/m/M001/2026-07.html")).status, 503);
    await f.drain();
    assert.equal(renders, 0);
    for (const path of ["/", "/m/M001/"]) {
      const response = await fetch(f.base + path);
      assert.equal(response.status, 200, path);
      await response.arrayBuffer();
    }
    // counter stays a dependency of the period page: portal-leptos reads it.
    f.state.down.clear();
    f.state.down.add("counter");
    assert.equal((await fetch(f.base + "/m/M001/2026-07.html")).status, 503);
    await f.drain();
    assert.equal(renders, 2);
  } finally { await f.close(); }
});

test("headers Next sets after render() resolved are still pinned", async () => {
  // Next's pipe can keep writing after its handler promise settles.
  const f = await fixture(async (_request, response) => {
    setTimeout(() => {
      response.setHeader("Vary", "rsc");
      response.setHeader("x-nextjs-cache", "HIT");
      response.appendHeader("Link", "</x>; rel=preload");
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.flushHeaders();
      response.write("<!DOCTYPE html><p>late</p>");
      response.end("</html>");
    }, 20);
  });
  try {
    const response = await fetch(f.base + "/m/M001/2026-07.html");
    assert.equal(response.status, 200);
    assert.deepEqual([...response.headers.keys()].sort(), ["connection", "content-type", "date", "transfer-encoding"]);
    assert.equal(await response.text(), "<!DOCTYPE html><p>late</p></html>");
    await f.drain();
    assert.equal(f.sent.length, 2);
  } finally { await f.close(); }
});

// What the application socket emits when a hole fails. The ingress may
// reframe it; tools/fault-probe.ts measures that path.
async function rawExchange(base: string, version: "1.0" | "1.1"): Promise<{ text: string; ending: string }> {
  return new Promise((resolve) => {
    const socket = connect(Number(new URL(base).port), "127.0.0.1", () => socket.write(`GET /m/M001/2026-07.html HTTP/${version}\r\nHost: x\r\n\r\n`));
    let text = "";
    let ending = "close without FIN";
    socket.on("data", (chunk: Buffer) => { text += chunk.toString("latin1"); });
    socket.on("end", () => { ending = "FIN"; });
    socket.on("error", (error: NodeJS.ErrnoException) => { ending = error.code ?? "error"; });
    socket.on("close", () => resolve({ text, ending }));
  });
}

const headerNames = (head: string): string[] => head.split("\r\n").slice(1).map((line) => line.split(":")[0].toLowerCase()).sort();

test("a hole failure after the shell was flushed sends a 200 head, then FIN with an incomplete body, and publishes nothing", async () => {
  const shell = "<!DOCTYPE html><p>shell</p>";
  const f = await fixture(async (request, response) => {
    const context = lookup(String(request.headers[contextHeader]));
    assert.ok(context);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.flushHeaders();
    response.write(shell);
    await new Promise((resolve) => setTimeout(resolve, 20));
    context.abort(new Error("settlement down"));
  });
  try {
    const http11 = await rawExchange(f.base, "1.1");
    assert.equal(http11.ending, "FIN");
    const [head11, body11] = http11.text.split("\r\n\r\n", 2);
    assert.match(head11, /^HTTP\/1\.1 200 OK\r\n/);
    assert.deepEqual(headerNames(head11), ["connection", "content-type", "date", "transfer-encoding"]);
    assert.match(head11, /\r\ntransfer-encoding: chunked(\r\n|$)/i);
    // Chunks that were written, never the terminating `0\r\n\r\n`.
    assert.equal(body11, `${shell.length.toString(16)}\r\n${shell}\r\n`);

    const http10 = await rawExchange(f.base, "1.0");
    assert.equal(http10.ending, "FIN");
    const [head10, body10] = http10.text.split("\r\n\r\n", 2);
    assert.match(head10, /^HTTP\/1\.1 200 OK\r\n/);
    // Close-delimited: no Content-Length, no Transfer-Encoding. The only sign
    // of failure is a body that stops short of `</html>`.
    assert.deepEqual(headerNames(head10), ["connection", "content-type", "date"]);
    assert.equal(body10, shell);
    await f.drain();
    assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

test("a hole failure before the head was committed answers Chapter 1's 502, and Next's later writes are swallowed", async () => {
  const later: string[] = [];
  const f = await fixture(async (request, response) => {
    const context = lookup(String(request.headers[contextHeader]));
    assert.ok(context);
    response.statusCode = 200;
    response.setHeader("Vary", "rsc");
    context.abort(new Error("settlement down"));
    // What Next does next: flush its head and stream the shell. None of it
    // may throw or reach the socket.
    await new Promise((resolve) => setTimeout(resolve, 10));
    try {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.writeHead(200);
      response.flushHeaders();
      response.write("<!DOCTYPE html><p>shell</p>");
      response.end("</html>");
      // Next's handler assigns the status property directly.
      response.statusCode = 200;
      context.abort(new Error("counter down"));
      later.push("swallowed");
    } catch (error: unknown) { later.push(String(error)); }
  });
  try {
    for (const version of ["1.1", "1.0"] as const) {
      const exchange = await rawExchange(f.base, version);
      assert.equal(exchange.ending, "FIN", version);
      const [head, body] = exchange.text.split("\r\n\r\n", 2);
      assert.match(head, /^HTTP\/1\.1 502 Bad Gateway\r\n/, version);
      // Exactly the kernel's error reply.
      assert.deepEqual(headerNames(head), ["connection", "content-length", "content-type", "date"], version);
      assert.match(head, /\r\nContent-Type: text\/plain\r\n/);
      assert.match(head, /\r\nContent-Length: 12\r\n/);
      assert.match(head, /\r\nConnection: close(\r\n|$)/);
      assert.equal(body, "bad gateway\n", version);
    }
    await f.drain();
    assert.deepEqual(later, ["swallowed", "swallowed"]);
    assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

// A build output directory with a nested chunk and a build-id manifest.
function buildOutput(): { dir: string; files: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), "portal-static-"));
  const files: Record<string, string> = {
    "chunks/0abc_x-1.js": "self.chunk=1;\n",
    "chunks/style-9.css": "p{color:red}\n",
    "BUILDID/_buildManifest.js": "self.__BUILD_MANIFEST={};\n",
  };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return { dir, files };
}

test("the build's exact static assets are served with the pinned header set; nothing else under /_next is", async () => {
  const output = buildOutput();
  let renders = 0;
  const f = await fixture(async (request, response) => { renders++; await streamingNext(request, response); }, staticAssets(output.dir));
  try {
    for (const [name, body] of Object.entries(output.files)) {
      for (const suffix of ["", "?v=1"]) {
        const response = await fetch(`${f.base}/_next/static/${name}${suffix}`);
        assert.equal(response.status, 200, name);
        assert.deepEqual([...response.headers.keys()].sort(), ["cache-control", "connection", "content-length", "content-type", "date"], name);
        assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
        assert.equal(response.headers.get("content-type"), name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8");
        assert.equal(response.headers.get("content-length"), String(Buffer.byteLength(body)));
        assert.equal(response.headers.get("connection"), "close");
        assert.equal(await response.text(), body);
      }
    }
    // Method first, as on every route.
    for (const method of ["HEAD", "POST", "PUT", "DELETE"]) {
      const response = await fetch(`${f.base}/_next/static/chunks/0abc_x-1.js`, { method });
      assert.equal(response.status, 405, method);
      await response.arrayBuffer();
    }
    // Exact raw paths only: no prefix, normalization, decoding or case folding.
    for (const target of [
      "/_next/static/chunks/unknown.js", "/_next/static/chunks/", "/_next/static/", "/_next/static", "/_next/",
      "/_next/data/BUILDID/index.json", "/_next/image?url=%2Fx.png&w=64&q=75",
      "/_next/static/chunks/0abc_x-1.js/", "/_next/static/chunks/0ABC_X-1.js", "/_next/static/chunks/0abc_x-1.JS",
      "/_next/static/./chunks/0abc_x-1.js", "/_next/static/chunks/../chunks/0abc_x-1.js", "/_next/static//chunks/0abc_x-1.js",
      "//_next/static/chunks/0abc_x-1.js", "/_next/static%2Fchunks%2F0abc_x-1.js", "/_next/static/chunks/0abc_x-1%2Ejs",
      "/%5Fnext/static/chunks/0abc_x-1.js", "/_next/static/chunks/0abc_x-1.js.map", "/static/chunks/0abc_x-1.js",
    ]) {
      const status = await new Promise<string>((resolve, reject) => {
        const socket = connect(Number(new URL(f.base).port), "127.0.0.1", () => socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
        let text = "";
        socket.on("data", (chunk: Buffer) => { text += chunk.toString("latin1"); });
        socket.on("end", () => resolve(text.slice(9, 12)));
        socket.on("error", reject);
      });
      assert.equal(status, "404", target);
    }
    await f.drain();
    assert.equal(renders, 0);
    assert.equal(f.sent.length, 0);
  } finally {
    await f.close();
    rmSync(output.dir, { recursive: true, force: true });
  }
});

test("a build file without a pinned Content-Type, or an empty build, fails the start", () => {
  const output = buildOutput();
  try {
    assert.equal(staticAssets(output.dir).size, 3);
    writeFileSync(join(output.dir, "chunks", "0abc_x-1.js.map"), "{}");
    assert.throws(() => staticAssets(output.dir), /No pinned Content-Type/);
  } finally { rmSync(output.dir, { recursive: true, force: true }); }
  const empty = mkdtempSync(join(tmpdir(), "portal-static-"));
  try { assert.throws(() => staticAssets(empty), /No build assets/); }
  finally { rmSync(empty, { recursive: true, force: true }); }
});
