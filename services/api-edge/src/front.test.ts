import assert from "node:assert/strict";
import { once } from "node:events";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { httpServers } from "@acme/kernel/http";
import { apiFront } from "./front.ts";

const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

test("only FR-5 JSON routes reach the edge handlers, with a Content-Length framed Chapter 1 envelope", async () => {
  const rendered: string[] = [];
  let available = true;
  // Next's edge adapter drops the handler's Content-Length and streams.
  const render = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    rendered.push(`${request.url} ${request.headers.rsc ?? "-"}`);
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("Vary", "rsc");
    response.setHeader("x-nextjs-cache", "MISS");
    response.statusCode = 200;
    response.flushHeaders();
    response.write("{\"periods\":");
    response.write("[\"2026-07\"]}\n");
    await new Promise<void>((resolve) => { response.once("finish", () => resolve()); response.end(); });
  };
  const { application } = httpServers(apiFront(async () => available, render), () => true);
  const base = await listen(application);
  try {
    const response = await fetch(base + "/api/periods.json?x=1", { headers: { RSC: "1" } });
    assert.equal(response.status, 200);
    assert.deepEqual([...response.headers.keys()].sort(), ["connection", "content-length", "content-type", "date"]);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("content-length"), "24");
    assert.equal(await response.text(), "{\"periods\":[\"2026-07\"]}\n");
    for (const [path, method, status] of [
      ["/api/periods.json", "HEAD", 405], ["/api/periods.json", "POST", 405], ["/api/PERIODS.json", "GET", 404],
      ["/api/m/M001/2026-07/summary.JSON", "GET", 404], ["/m/M001/2026-07.html", "GET", 404], ["/", "GET", 404],
      ["/api/m/M001/2026-07/weekly.json", "GET", 404],
    ] as const) assert.equal((await fetch(base + path, { method })).status, status, `${method} ${path}`);
    available = false;
    assert.equal((await fetch(base + "/api/m/M001/2026-07/daily.json")).status, 503);
    assert.deepEqual(rendered, ["/api/periods.json -"]);
  } finally { await close(application); }
});

test("a body Next ends after render() resolved is still buffered and framed with Content-Length", async () => {
  const render = async (_request: IncomingMessage, response: ServerResponse): Promise<void> => {
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.write("{\"periods\":");
    // Next's pipe can finish after the handler promise settles.
    setTimeout(() => { response.write("[]}\n"); response.end(); }, 20);
  };
  const { application } = httpServers(apiFront(async () => true, render), () => true);
  const base = await listen(application);
  try {
    const response = await fetch(base + "/api/periods.json");
    assert.equal(response.status, 200);
    assert.deepEqual([...response.headers.keys()].sort(), ["connection", "content-length", "content-type", "date"]);
    assert.equal(response.headers.get("content-length"), "15");
    assert.equal(await response.text(), "{\"periods\":[]}\n");
  } finally { await close(application); }
});
