import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { topics } from "@acme/kernel";
import { httpServers } from "@acme/kernel/http";
import { interactionHandler, requireInteractionMethod } from "./handler.ts";

test("only the hover beacon is public; other POSTs retain baseline method ordering, even unready", async () => {
  const sent: { topic: string; key?: string }[] = [];
  const handler = interactionHandler(async (topic, _event, key) => { sent.push({ topic, key }); });
  let ready = true;
  const { application: server } = httpServers(handler, () => ready, requireInteractionMethod);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(base + "/i/button-hovered", { method: "POST", body: JSON.stringify({ merchant_id: "M001", period: "2026-07" }) })).status, 204);
    for (const path of ["/i/page-viewed", "/i/period-selected", "/i/button-hovered", "/i/unknown", "/i/button-pressed", "/i/", "/i/unknown/nested"]) {
      assert.equal((await fetch(base + path)).status, 404, `GET ${path}`);
      for (const method of ["HEAD", "PUT", "DELETE"]) assert.equal((await fetch(base + path, { method })).status, 405, `${method} ${path}`);
    }
    assert.equal((await fetch(base + "/i/button-hovered", { method: "POST", body: "invalid" })).status, 400);
    assert.equal((await fetch(base + "/i/button-hovered", { method: "POST", body: '{"merchant_id":"m001"}' })).status, 400);
    assert.equal((await fetch(base + "/i/button-hovered", { method: "POST", body: "x".repeat(4_097) })).status, 413);
    for (const state of [true, false]) {
      ready = state;
      for (const type of ["page-viewed", "period-selected", "button-pressed", "unknown", "Page-Viewed", "", "unknown/nested"]) assert.equal((await fetch(base + "/i/" + type, { method: "POST", body: "{}" })).status, 405);
      for (const method of ["HEAD", "PUT", "DELETE"]) assert.equal((await fetch(base + "/i/button-hovered", { method })).status, 405);
    }
    assert.equal((await fetch(base + "/i/button-hovered", { method: "POST", body: "{}" })).status, 503);
    assert.deepEqual(sent, [{ topic: topics["button-hovered"], key: "M001" }]);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});
