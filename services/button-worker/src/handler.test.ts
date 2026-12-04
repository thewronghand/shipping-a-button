import assert from "node:assert/strict";
import { test } from "node:test";
import { handle, statementPath, upstreamRequest } from "./handler.ts";
import type { Env } from "./handler.ts";

test("the worker forwards only method, path and query to button and passes the CSV envelope through", async () => {
  const seen: Request[] = [];
  const csv = "date,x\n";
  const env: Env = { BUTTON: { fetch: async (request) => {
    seen.push(request);
    return new Response(csv, { status: 200, headers: {
      "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="acme-statement-M001-2026-07.csv"',
      "Content-Length": String(csv.length), "X-Upstream": "dropped",
    } });
  } } };
  const client = new Request("http://127.0.0.1:8098/m/M001/2026-07.csv?q=xyz", { headers: { "Accept-Encoding": "gzip", "X-Client": "1" } });
  const response = await handle(client, env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), csv);
  assert.equal(response.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="acme-statement-M001-2026-07.csv"');
  assert.equal(response.headers.get("content-length"), String(csv.length));
  assert.equal(response.headers.get("x-upstream"), null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "http://button.acme.svc.cluster.local:8080/m/M001/2026-07.csv?q=xyz");
  assert.equal(seen[0].method, "GET");
  assert.deepEqual([...seen[0].headers.keys()], [], "no client header reaches button");
});

test("the worker leaves method and error decisions to button and rejects non-statement paths itself", async () => {
  const env: Env = { BUTTON: { fetch: async (request) => new Response("GET only\n", { status: request.method === "GET" ? 200 : 405 }) } };
  assert.equal((await handle(new Request("http://x/m/M001/2026-07.csv", { method: "PUT" }), env)).status, 405);
  for (const path of ["/healthz", "/m/M001/2026-07.html", "/m/m001/2026-07.csv", "/api/periods.json"]) {
    assert.equal((await handle(new Request("http://x" + path), env)).status, 404, path);
  }
  const failing: Env = { BUTTON: { fetch: async () => { throw new Error("connect refused"); } } };
  assert.equal((await handle(new Request("http://x/m/M001/2026-07.csv"), failing)).status, 502);
  assert.ok(statementPath.test("/m/M018/2026-09.csv"));
  assert.equal(upstreamRequest(new Request("http://x/m/M001/2026-07.csv", { method: "HEAD" })).method, "HEAD");
});
