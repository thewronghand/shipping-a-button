import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { completion, pinResponseHeaders, stripNextControlHeaders } from "./front.ts";

const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

// Mimics how Next 16.5.0 writes a response (send-payload.js, pipe-readable.js).
async function nextLike(response: ServerResponse): Promise<void> {
  response.setHeader("Vary", "rsc, next-router-state-tree");
  response.setHeader("x-nextjs-cache", "MISS");
  response.setHeader("Cache-Control", "private, no-cache, no-store, max-age=0, must-revalidate");
  response.setHeader("ETag", '"abc"');
  response.appendHeader("Link", "</x>; rel=preload");
  response.setHeader("content-type", "application/json");
  response.statusCode = 200;
  response.flushHeaders();
  response.write("{\"a\":");
  response.write(Buffer.from("1}\n"));
  await new Promise<void>((resolve) => { response.once("finish", () => resolve()); response.end(); });
}

test("pinned Next responses carry only the Chapter 1 envelope; api buffering restores Content-Length", async () => {
  let buffer = false;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const done = completion(response);
      const restore = pinResponseHeaders(response, { Connection: "close" }, ["Content-Type"], buffer);
      try { await nextLike(response); } finally { restore(); }
      assert.equal(await done, true);
    })();
  });
  const base = await listen(server);
  try {
    for (const mode of [false, true]) {
      buffer = mode;
      const response = await fetch(base + "/");
      assert.equal(await response.text(), "{\"a\":1}\n");
      const names = [...response.headers.keys()].sort();
      assert.deepEqual(names, mode ? ["connection", "content-length", "content-type", "date"] : ["connection", "content-type", "date", "transfer-encoding"]);
      assert.equal(response.headers.get("content-type"), "application/json");
      if (mode) assert.equal(response.headers.get("content-length"), "8");
    }
  } finally { await close(server); }
});

test("Next control request headers are removed before Next sees the request", () => {
  const request = { headers: { host: "x", rsc: "1", "next-router-state-tree": "%5B%5D", "next-router-prefetch": "1", "if-none-match": "\"e\"", "x-nextjs-data": "1", "x-prerender-revalidate": "id", accept: "*/*" } } as unknown as IncomingMessage;
  stripNextControlHeaders(request);
  assert.deepEqual(Object.keys(request.headers).sort(), ["accept", "host"]);
});

test("edge-imported kernel modules use no Node built-ins", () => {
  for (const file of ["errors.ts", "json.ts", "routes.ts", "presentation.ts", "figures.ts", "validation.ts", "events.ts", "index.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /from "node:/, file);
  }
});
