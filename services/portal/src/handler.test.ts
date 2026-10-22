import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { BeaconEvent, Merchant, Topic } from "@acme/kernel";
import { topics } from "@acme/kernel";
import { httpServers, json, writeResponse } from "@acme/kernel/http";
import { portalHandler } from "./handler.ts";

const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

test("HTML GETs publish view/period events server-side, without browser POSTs or press events", async () => {
  const merchant: Merchant = {
    merchant_id: "M001", merchant_name: "Shop", agency_id: "A01", agency_name: "Agency",
    distributor_id: "D01", distributor_name: "Distributor", fee_bp: 150,
  };
  const downstream = createServer((request, response) => {
    void (async () => {
      if (request.url === "/internal/merchants") await json(response, [merchant]);
      else if (request.url === "/internal/m/M001") await json(response, merchant);
      else if (request.url === "/internal/periods") await json(response, { periods: ["2026-07"] });
      else if (request.url === "/internal/counter") await json(response, { total: 0, by_merchant: {} });
      else if (request.url === "/internal/m/M001/2026-07/summary") await json(response, { transactions: 0, amount: 0, fee: 0, payout: 0 });
      else if (request.url === "/internal/m/M001/2026-07/daily") await json(response, []);
      else await writeResponse(response, 404, "not found");
    })();
  });
  const backend = await listen(downstream);
  const sent: { topic: Topic; event: BeaconEvent; key?: string }[] = [];
  let available = true;
  const handler = portalHandler({ hierarchy: backend, settlement: backend, counter: backend }, async () => available,
    async (topic, event, key) => { sent.push({ topic, event, key }); });
  const { application, drain } = httpServers(handler, () => true);
  const base = await listen(application);
  try {
    for (const path of ["/", "/index.html", "/m/M001/", "/m/M001/index.html", "/m/M001/2026-07.html", "/m/M001/2026-07.html?q=x"]) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200, path);
      await response.arrayBuffer();
      await drain();
    }
    assert.deepEqual(sent.map(({ topic, event, key }) => [topic, event.type, event.merchant_id, event.period, key]), [
      [topics["page-viewed"], "PageViewed", undefined, undefined, undefined],
      [topics["page-viewed"], "PageViewed", undefined, undefined, undefined],
      [topics["page-viewed"], "PageViewed", "M001", undefined, "M001"],
      [topics["page-viewed"], "PageViewed", "M001", undefined, "M001"],
      ...Array.from({ length: 2 }, () => [
        [topics["page-viewed"], "PageViewed", "M001", "2026-07", "M001"],
        [topics["period-selected"], "PeriodSelected", "M001", "2026-07", "M001"],
      ]).flat(),
    ]);
    assert.equal(new Set(sent.map(({ event }) => event.event_id)).size, sent.length);
    for (const { event } of sent) assert.ok(Number.isFinite(Date.parse(event.occurred_at)));
    const count = sent.length;
    for (const [path, method, status] of [
      ["/api/periods.json", "GET", 200], ["/m/M001", "GET", 301],
      ["/m/M999/2026-07.html", "GET", 404], ["/m/M001/2026-13.html", "GET", 404],
      ["/m/M001/2026-07.html", "HEAD", 405], ["/i/page-viewed", "POST", 405],
    ] as const) {
      const response = await fetch(base + path, { method, redirect: "manual" });
      assert.equal(response.status, status, `${method} ${path}`);
      await response.arrayBuffer();
    }
    available = false;
    assert.equal((await fetch(base + "/m/M001/2026-07.html")).status, 503);
    await drain();
    assert.equal(sent.length, count, "JSON, redirects, failures and non-GETs publish no view or selection");
  } finally { await Promise.all([application, downstream].map(close)); }
});
