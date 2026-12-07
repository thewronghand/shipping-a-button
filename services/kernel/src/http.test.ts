import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { test } from "node:test";
import { cachedReadiness, getJson, httpServers, HttpError, json, upstream, writeResponse } from "./http.ts";

const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

test("health probes use a separate port and never become public routes, including during replay", async () => {
  let ready = false;
  const { application, probes } = httpServers(async (_request, response) => { await writeResponse(response, 200, "data"); }, () => ready);
  const base = await listen(application);
  const probe = await listen(probes);
  try {
    for (const path of ["/healthz", "/readyz"]) assert.equal((await fetch(base + path)).status, 404);
    assert.equal((await fetch(probe + "/healthz")).status, 200);
    assert.equal((await fetch(probe + "/readyz")).status, 503);
    ready = true;
    assert.equal((await fetch(probe + "/readyz")).status, 200);
    assert.equal((await fetch(probe + "/internal/counter")).status, 404);
  } finally { await Promise.all([application, probes].map(close)); }
});

test("cached readiness coalesces concurrent checks and retains a short result", async () => {
  let calls = 0;
  const check = cachedReadiness(async () => { calls++; return true; });
  assert.deepEqual(await Promise.all([check(), check(), check()]), [true, true, true]);
  assert.equal(await check(), true);
  assert.equal(calls, 1);
});

test("unready application routes reject non-GET before consulting readiness", async () => {
  let checks = 0;
  const { application, probes } = httpServers(async (_request, response) => { await writeResponse(response, 200, "data"); }, () => { checks++; return false; });
  const base = await listen(application);
  try {
    for (const path of ["/m/M001/2026-07.csv", "/unknown", "/healthz", "/i/button-hovered", "/i/unknown"]) {
      for (const method of ["POST", "HEAD", "PUT", "DELETE", "OPTIONS"]) assert.equal((await fetch(base + path, { method })).status, 405, `${method} ${path}`);
    }
    assert.equal(checks, 0);
    assert.equal((await fetch(base + "/m/M001/2026-07.csv")).status, 503);
    assert.equal(checks, 1);
  } finally { await Promise.all([application, probes].map(close)); }
});

test("upstream 503 stays 503 and carries its plain-text error body", async () => {
  const server = createServer((_request, response) => { response.writeHead(503); response.end("no healthy upstream"); });
  const base = await listen(server);
  try { await assert.rejects(upstream(base, "/"), (error: unknown) => error instanceof HttpError && error.status === 503 && error.message.includes("no healthy upstream")); }
  finally { await close(server); }
});

test("public errors use generic bodies while preserving internal details in logs", async (context) => {
  const logs = context.mock.method(console, "log", () => {});
  const errors = [new HttpError(404, "Upstream 404: private graph contents"), new HttpError(502, "Unavailable upstream: http://settlement.acme.svc.cluster.local:8080"), new Error("Graph disagreement: private projection JSON")];
  const { application } = httpServers(async () => { throw errors.shift(); }, () => true);
  const base = await listen(application);
  try {
    for (const [status, body] of [[404, "not found\n"], [502, "bad gateway\n"], [500, "internal error\n"]] as const) {
      const response = await fetch(base + "/");
      assert.equal(response.status, status);
      assert.equal(await response.text(), body);
    }
    assert.equal(logs.mock.callCount(), 3);
    assert.match(String(logs.mock.calls[1].arguments[0]), /settlement\.acme/);
  } finally { await close(application); }
});

test("JSON HTTP round trips never round BigInt money through Number", async () => {
  const { application } = httpServers(async (_request, response) => { await json(response, { amount: 9_007_199_254_740_993n, transactions: 1 }); }, () => true);
  const base = await listen(application);
  try {
    assert.equal(await (await fetch(base + "/")).text(), '{"amount":9007199254740993,"transactions":1}\n');
    assert.deepEqual(await getJson(base, "/"), { amount: 9_007_199_254_740_993n, transactions: 1 });
  } finally { await close(application); }
});

test("a pipelined connection invokes only one handler and forwarding overhead fits above 8192 bytes", async () => {
  let calls = 0;
  const { application } = httpServers(async (_request, response) => { calls++; await writeResponse(response, 200, "CSV"); }, async () => { await new Promise<void>((resolve) => setTimeout(resolve, 10)); return true; });
  const base = await listen(application);
  try {
    const url = new URL(base);
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect({ host: url.hostname, port: Number(url.port) });
      const chunks: Buffer[] = [];
      socket.on("error", reject);
      socket.setTimeout(2_000, () => socket.destroy(new Error("pipeline did not close")));
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.once("end", () => resolve(Buffer.concat(chunks).toString()));
      socket.once("connect", () => {
        const request = `GET / HTTP/1.1\r\nHost: ${url.host}\r\nX-Pad: ${"x".repeat(8_500)}\r\n\r\n`;
        socket.write(request.repeat(3));
      });
    });
    assert.equal(calls, 1);
    assert.equal(reply.match(/HTTP\/1\.1 200/g)?.length, 1);
    assert.match(reply, /Connection: close/i);
    assert.ok(reply.endsWith("CSV"));
  } finally { await close(application); }
});

test("SIGTERM begins publication cancellation before draining a handler that already answered 200", { timeout: 5_000 }, async () => {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { serve, writeResponse } from ${JSON.stringify(new URL("./http.ts", import.meta.url).href)};
    import { eventPublications } from ${JSON.stringify(new URL("./kafka.ts", import.meta.url).href)};
    const events = eventPublications({ send: async () => new Promise(() => {}) }, async () => {}, 30);
    const server = serve(async (_request, response) => {
      await writeResponse(response, 200, "CSV");
      await events.publish("interaction.button-pressed.v1", { schema_version: 1, event_id: "lost-after-200", type: "ButtonPressed", merchant_id: "M001", period: "2026-07", occurred_at: "2026-10-22T00:00:00.000Z" });
    }, () => true, async () => events.close(), undefined, events.beginShutdown);
    server.once("listening", () => console.log(server.address().port));
  `], { env: { ...process.env, PORT: "0", PROBE_PORT: "0" }, stdio: ["ignore", "pipe", "pipe"] });
  let errors = "";
  child.stderr.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
  // The port is the first stdout line; S-03 sends the loss report there too.
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  const exited = once(child, "exit");
  try {
    await once(child.stdout, "data");
    const port = Number(output.split("\n")[0].trim());
    assert.ok(port > 0);
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "CSV");
    child.kill("SIGTERM");
    const [code, signal] = await exited;
    assert.equal(code, 0, errors);
    assert.equal(signal, null);
    assert.match(output, /Lost event acknowledgement at shutdown/);
    assert.match(output, /lost-after-200/);
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); }
});
