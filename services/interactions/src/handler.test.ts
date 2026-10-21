import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { beaconTypes, topics } from "@acme/kernel";
import { HttpError, writeResponse } from "@acme/kernel/http";
import { interactionHandler } from "./handler.ts";

test("beacons each own a topic, and presses cannot be submitted by the browser", async () => {
  const sent: { topic: string; key?: string }[] = [];
  const handler = interactionHandler(async (topic, _event, key) => { sent.push({ topic, key }); });
  const server = createServer((request, response) => {
    void handler(request, response).catch(async (error: unknown) => { await writeResponse(response, error instanceof HttpError ? error.status : 500, "error\n"); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const type of beaconTypes) assert.equal((await fetch(base + "/i/" + type, { method: "POST", body: JSON.stringify({ merchant_id: "M001", period: "2026-07" }) })).status, 204);
    for (const path of ["/i/page-viewed", "/i/unknown", "/i/button-pressed", "/i/", "/i/unknown/nested"]) {
      assert.equal((await fetch(base + path)).status, 404, `GET ${path}`);
      for (const method of ["HEAD", "PUT", "DELETE"]) assert.equal((await fetch(base + path, { method })).status, 405, `${method} ${path}`);
    }
    for (const type of ["button-pressed", "unknown", "Page-Viewed", "", "unknown/nested"]) assert.equal((await fetch(base + "/i/" + type, { method: "POST", body: "{}" })).status, 405);
    assert.equal((await fetch(base + "/i/page-viewed", { method: "POST", body: "invalid" })).status, 400);
    assert.equal((await fetch(base + "/i/page-viewed", { method: "POST", body: '{"merchant_id":"m001"}' })).status, 400);
    assert.equal((await fetch(base + "/i/page-viewed", { method: "POST", body: "x".repeat(4_097) })).status, 413);
    assert.deepEqual(sent, beaconTypes.map((type) => ({ topic: topics[type], key: "M001" })));
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});
