import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { cachedReadiness, httpServers, HttpError, upstream, writeResponse } from "./http.ts";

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
