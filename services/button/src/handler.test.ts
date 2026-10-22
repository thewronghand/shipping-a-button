import assert from "node:assert/strict";
import { createServer, request as rawRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { ButtonPressed } from "@acme/kernel";
import { HttpError, writeResponse } from "@acme/kernel/http";
import { buttonHandler } from "./handler.ts";

test("only a successfully written, canonical GET publishes a press; long queries count", async () => {
  const events: ButtonPressed[] = [];
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const handler = buttonHandler(async (mid) => {
    if (mid === "M999") throw new HttpError(404, "not found");
    if (mid === "M002") {
      started?.();
      await new Promise<void>((resolve) => { release = resolve; });
    }
    return Buffer.from("statement\n");
  }, async (event) => { events.push(event); });
  const server = createServer((request, response) => {
    void handler(request, response).catch(async (error: unknown) => {
      await writeResponse(response, error instanceof HttpError ? error.status : 500, "error\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    for (const suffix of ["", "?q=" + "x".repeat(6_000)]) {
      const response = await fetch(base + "/m/M001/2026-07.csv" + suffix);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/csv; charset=utf-8");
      assert.equal(response.headers.get("content-disposition"), 'attachment; filename="acme-statement-M001-2026-07.csv"');
      assert.equal(await response.text(), "statement\n");
    }
    for (const path of ["/M/M001/2026-07.csv", "/m/m001/2026-07.csv", "/m/M001/2026-07.CSV", "/m/M001/2026-07.csv/", "/m/M999/2026-07.csv", "/m/M001/./2026-07.csv"]) {
      const status = await new Promise<number>((resolve, reject) => {
        const request = rawRequest({ hostname: "127.0.0.1", port, path }, (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        });
        request.on("error", reject);
        request.end();
      });
      assert.equal(status, 404, path);
    }
    assert.equal((await fetch(base + "/m/M001/2026-07.csv", { method: "POST" })).status, 405);
    const socket = connect(port, "127.0.0.1");
    socket.on("error", () => {});
    await once(socket, "connect");
    const reached = new Promise<void>((resolve) => { started = resolve; });
    socket.write("GET /m/M002/2026-07.csv HTTP/1.1\r\nHost: localhost\r\n\r\n");
    await reached;
    socket.resetAndDestroy();
    await once(socket, "close");
    await delay(20);
    release?.();
    await delay(20);
    assert.equal(events.length, 2);
    assert.equal(events.every((event) => event.merchant_id === "M001"), true);
    assert.equal(new Set(events.map((event) => event.event_id)).size, 2);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});
