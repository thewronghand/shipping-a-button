import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { parseResponses, rawCases, rawSocketCase } from "./raw-http.ts";

test("raw fixtures measure client bytes, preserve forbidden bytes and partition contract from C-14", () => {
  const cases = rawCases("127.0.0.1:8098");
  assert.equal(new Set(cases.map((scenario) => scenario.name)).size, cases.length);
  for (const scenario of cases) {
    if (scenario.group === "contract") {
      assert.equal(scenario.status, scenario.baselineStatus);
      assert.equal(scenario.delta, scenario.baselineDelta);
    }
    const size = /: (?:oversized )?(\d+) client header bytes/.exec(scenario.name);
    if (size) assert.equal(scenario.request.length, Number(size[1]), scenario.name);
    const byte = /: (0x[\da-f]+) in (?:path|query)/.exec(scenario.name);
    if (byte) assert.ok(scenario.request.includes(Number(byte[1])), scenario.name);
  }
  assert.equal(cases.filter((scenario) => scenario.group === "contract").length, 57);
  assert.equal(cases.filter((scenario) => scenario.group === "C-14").length, 58);
  assert.equal(cases.reduce((total, scenario) => total + scenario.delta, 0), 14);
  assert.equal(cases.filter((scenario) => scenario.bodyPath !== undefined).length, 9);
  assert.ok(cases.filter((scenario) => scenario.group === "C-14").every((scenario) => !/client header bytes/.test(scenario.name)));
});

test("raw response framing detects extra complete responses and waits for an incomplete body", () => {
  const first = Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nCSV");
  const second = Buffer.from("HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\n\r\n");
  assert.equal(parseResponses(first.subarray(0, first.length - 1)).length, 0);
  assert.deepEqual(parseResponses(Buffer.concat([first, second])).map((response) => response.status), [200, 503]);
  assert.throws(() => parseResponses(Buffer.concat([Buffer.from("HTTP/1.1 100 Continue\r\n\r\n"), first])), /framed HTTP/);
  // Chapter 2 streams HTML: chunked to HTTP/1.1, close-delimited to HTTP/1.0.
  const streamed = Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n<html\r\n2;x=y\r\n/>\r\n0\r\n\r\n");
  assert.equal(parseResponses(streamed.subarray(0, streamed.length - 2)).length, 0, "waits for the terminating chunk");
  assert.deepEqual(parseResponses(streamed).map((response) => [response.body.toString(), response.length]), [["<html/>", streamed.length]]);
  const closed = Buffer.from("HTTP/1.0 200 OK\r\nConnection: close\r\n\r\n<html/>");
  assert.equal(parseResponses(closed).length, 0, "a close-delimited body is incomplete until EOF");
  assert.deepEqual(parseResponses(closed, true).map((response) => response.body.toString()), ["<html/>"]);
  assert.throws(() => parseResponses(Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n")), /chunk size/);
});

test("raw keep-alive client sends a followup after reading a whole response and observes closure", async () => {
  let requests = 0;
  const server = createServer((socket) => {
    socket.on("data", () => {
      requests++;
      if (requests > 1) return;
      socket.end("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 3\r\n\r\nCSV");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const scenario = rawCases(new URL(base).host).find((entry) => entry.followups !== undefined);
    assert.ok(scenario);
    const result = await rawSocketCase(base, scenario);
    assert.deepEqual(result.responses.map((response) => [response.status, response.body.toString()]), [[200, "CSV"]]);
    assert.ok(requests >= 1);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});
