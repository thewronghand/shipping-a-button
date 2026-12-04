import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { test } from "node:test";
import { probe } from "./fault-probe.ts";

async function serving(answer: (socket: Socket, request: string) => void, run: (base: string) => Promise<void>): Promise<void> {
  const server = createServer((socket) => { socket.on("error", () => {}); socket.once("data", (chunk: Buffer) => answer(socket, chunk.toString("latin1"))); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test("fault probe reports framing, truncation and how the connection ended", async () => {
  // Like portal-next after a hole failure: a 200 head, part of the body, FIN.
  await serving((socket, request) => {
    const chunked = request.includes("HTTP/1.1");
    socket.end(`HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n${chunked ? "Transfer-Encoding: chunked\r\n" : ""}\r\n${chunked ? "5\r\n<html\r\n" : "<html"}`);
  }, async (base) => {
    const http11 = await probe(base, "/m/M001/2026-07.html", "1.1");
    assert.deepEqual([http11.statusLine, http11.framing, http11.bodyBytes, http11.payloadBytes, http11.terminatingChunk, http11.htmlEnd, http11.ending], ["HTTP/1.1 200 OK", "chunked", 10, 5, false, false, "FIN"]);
    const http10 = await probe(base, "/m/M001/2026-07.html", "1.0");
    assert.deepEqual([http10.framing, http10.terminatingChunk, http10.bodyBytes, http10.payloadBytes, http10.htmlEnd, http10.ending], ["close-delimited", undefined, 5, 5, false, "FIN"]);
  });
  await serving((socket) => {
    socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7\r\n</html>\r\n0\r\n\r\n");
    // (a complete page whose connection is then reset)
    socket.resetAndDestroy();
  }, async (base) => {
    const result = await probe(base, "/", "1.1");
    assert.equal(result.terminatingChunk, true);
    assert.equal(result.payloadBytes, 7);
    assert.equal(result.htmlEnd, true);
    assert.equal(result.ending, "RST (ECONNRESET)");
  });
});

test("htmlEnd needs </html> at the end of the decoded page, not anywhere in it", async () => {
  await serving((socket) => {
    socket.end("HTTP/1.0 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<script>\"</html>\"</script><table>");
  }, async (base) => {
    assert.equal((await probe(base, "/", "1.0")).htmlEnd, false);
  });
  await serving((socket) => {
    socket.end("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n</ht\r\n4\r\nml>\n\r\n0\r\n\r\n");
  }, async (base) => {
    const result = await probe(base, "/", "1.1");
    assert.deepEqual([result.payloadBytes, result.htmlEnd, result.terminatingChunk], [8, true, true]);
  });
});
