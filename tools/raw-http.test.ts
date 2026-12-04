import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { test } from "node:test";
import { assertHeaderClass, closeWithinMs, expectedStatuses, parseResponses, rawCases, rawSocketCase } from "./raw-http.ts";

test("raw fixtures measure client bytes, preserve forbidden bytes and partition contract from C-13 and C-14", () => {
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
  assert.equal(cases.filter((scenario) => scenario.group === "C-14").length, 90);
  const halfClosed = cases.filter((scenario) => scenario.group === "C-13");
  assert.equal(halfClosed.length, 6);
  assert.ok(halfClosed.every((scenario) => scenario.halfClose === true && scenario.status === "closed" && scenario.delta === 0 && scenario.baselineStatus === 200));
  assert.deepEqual(halfClosed.map((scenario) => scenario.baselineDelta), [0, 0, 0, 0, 1, 1]);
  assert.ok(cases.every((scenario) => (scenario.group === "C-13") === (scenario.halfClose === true)));
  assert.equal(cases.reduce((total, scenario) => total + scenario.delta, 0), 14);
  assert.equal(cases.reduce((total, scenario) => total + scenario.baselineDelta, 0), 29);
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
  // Only for a streamed 200 HTML page, and only when the case expects it.
  const html = "Content-Type: text/html; charset=utf-8\r\n";
  const streamed = Buffer.from(`HTTP/1.1 200 OK\r\n${html}Transfer-Encoding: chunked\r\n\r\n6\r\n<html>\r\n7;x=y\r\n</html>\r\n0\r\n\r\n`);
  assert.equal(parseResponses(streamed.subarray(0, streamed.length - 2), false, "streamed").length, 0, "waits for the terminating chunk");
  assert.deepEqual(parseResponses(streamed, false, "streamed").map((response) => [response.body.toString(), response.length]), [["<html></html>", streamed.length]]);
  assert.throws(() => parseResponses(streamed), /requires Content-Length/);
  const closed = Buffer.from(`HTTP/1.0 200 OK\r\n${html}Connection: close\r\n\r\n<html></html>\n`);
  assert.equal(parseResponses(closed, false, "streamed").length, 0, "a close-delimited body is incomplete until EOF");
  assert.deepEqual(parseResponses(closed, true, "streamed").map((response) => response.body.toString()), ["<html></html>\n"]);
  assert.throws(() => parseResponses(closed, true), /requires Content-Length/);
  // A streamed page must be whole: a close-delimited body that stops short of
  // </html> fails, and so does a chunked one at EOF without its last chunk.
  const truncated = Buffer.from(`HTTP/1.0 200 OK\r\n${html}Connection: close\r\n\r\n<html><h1>M001</h1>`);
  assert.throws(() => parseResponses(truncated, true, "streamed"), /Truncated page/);
  assert.equal(parseResponses(streamed.subarray(0, streamed.indexOf("0\r\n\r\n")), true, "streamed").length, 0, "no response without the terminating chunk");
  const unclosed = Buffer.from(`HTTP/1.1 200 OK\r\n${html}Transfer-Encoding: chunked\r\n\r\n6\r\n<html>\r\n0\r\n\r\n`);
  assert.throws(() => parseResponses(unclosed, true, "streamed"), /Truncated page/);
  assert.throws(() => parseResponses(Buffer.from(`HTTP/1.1 200 OK\r\n${html}Transfer-Encoding: chunked\r\n\r\nzz\r\n`), false, "streamed"), /chunk size/);
  // A streamed case still requires Content-Length on anything but a 200 page.
  for (const head of ["HTTP/1.1 200 OK\r\nContent-Type: text/csv; charset=utf-8", "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8", `HTTP/1.1 404 Not Found\r\n${html.trimEnd()}`, "HTTP/1.1 301 Moved Permanently\r\nContent-Type: text/plain"]) {
    assert.throws(() => parseResponses(Buffer.from(`${head}\r\nTransfer-Encoding: chunked\r\n\r\n1\r\nx\r\n0\r\n\r\n`), true, "streamed"), /requires Content-Length/, head);
  }
});

test("raw keep-alive client sends a followup after reading a whole response and observes closure", async () => {
  let requests = 0;
  const server = createServer((socket) => {
    socket.on("data", () => {
      requests++;
      if (requests > 1) return;
      socket.end(`HTTP/1.1 200 OK\r\nContent-Type: text/csv; charset=utf-8\r\nContent-Disposition: attachment\r\n${envoy}Content-Length: 3\r\n\r\nCSV`);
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

// A fake ingress that answers every request with the given bytes, then closes.
async function answering(reply: string, run: (base: string) => Promise<void>): Promise<void> {
  const server = createServer((socket) => { socket.once("data", () => socket.end(reply)); socket.on("error", () => {}); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}
const envoy = "Date: x\r\nx-envoy-upstream-service-time: 1\r\nServer: istio-envoy\r\nConnection: close\r\n";

test("parity fails a CSV or JSON response without Content-Length and accepts a streamed page", async () => {
  const cases = rawCases("127.0.0.1:8098");
  const csv = cases.find((scenario) => scenario.name === "HTTP/1.1 three pipelined CSV requests");
  const json = cases.find((scenario) => scenario.name === "/api/periods.json: Expect 100-continue");
  const page = cases.find((scenario) => scenario.name === "/m/M001/2026-07.html: Expect 100-continue");
  assert.ok(csv && json && page);
  assert.deepEqual([csv.framing, json.framing, page.framing], ["length", "length", "streamed"]);
  const chunked = (type: string, extra = ""): string => `HTTP/1.1 200 OK\r\nContent-Type: ${type}\r\n${extra}${envoy}Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n`;
  await answering(chunked("text/csv; charset=utf-8", "Content-Disposition: attachment\r\n"), async (base) => {
    await assert.rejects(rawSocketCase(base, csv), /requires Content-Length/);
  });
  await answering(chunked("application/json; charset=utf-8"), async (base) => {
    await assert.rejects(rawSocketCase(base, json), /requires Content-Length/);
  });
  await answering(`HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n${envoy}\r\nabc`, async (base) => {
    await assert.rejects(rawSocketCase(base, json), /requires Content-Length/, "close-delimited JSON");
  });
  const page200 = (body: string): string => `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n${envoy}Transfer-Encoding: chunked\r\n\r\n${body}`;
  await answering(page200("7\r\n</html>\r\n0\r\n\r\n"), async (base) => {
    assert.deepEqual((await rawSocketCase(base, page)).responses.map((response) => response.body.toString()), ["</html>"]);
  });
  // Through a socket: the last chunk missing, or the document cut short.
  await answering(page200("7\r\n</html>\r\n"), async (base) => {
    await assert.rejects(rawSocketCase(base, page), /Incomplete raw response/);
  });
  await answering(`HTTP/1.0 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n${envoy}\r\n<html><table>`, async (base) => {
    await assert.rejects(rawSocketCase(base, page), /Truncated page/);
  });
  // The same page with one extra header (a Next default leaking) fails the
  // header check parity applies to every raw response.
  await answering(page200("7\r\n</html>\r\n0\r\n\r\n").replace("Content-Type: text/html; charset=utf-8\r\n", "Content-Type: text/html; charset=utf-8\r\nVary: rsc\r\n"), async (base) => {
    const [response] = (await rawSocketCase(base, page)).responses;
    assert.throws(() => assertHeaderClass(response.headers, page.headers, page.name), /html response headers/);
  });
});

test("header classes pin the exact public header names per route class", () => {
  const head = (line: string, names: string[]): string => [line, ...names.map((name) => `${name}: x`)].join("\r\n");
  const base = ["Date", "Server", "Connection", "x-envoy-upstream-service-time"];
  assertHeaderClass(head("HTTP/1.1 200 OK", [...base, "Content-Type", "Transfer-Encoding"]), "html", "html 1.1");
  assertHeaderClass(head("HTTP/1.0 200 OK", [...base, "Content-Type"]), "html", "html 1.0");
  assert.throws(() => assertHeaderClass(head("HTTP/1.0 200 OK", [...base, "Content-Type", "Transfer-Encoding"]), "html", "x"), /differ/);
  assertHeaderClass(head("HTTP/1.1 200 OK", [...base, "Content-Type", "Content-Length", "Content-Disposition"]), "csv", "csv");
  assertHeaderClass(head("HTTP/1.1 301 Moved Permanently", [...base, "Content-Type", "Content-Length", "Location"]), "redirect", "301");
  assertHeaderClass(head("HTTP/1.1 400 Bad Request", ["Content-Length", "Content-Type", "Date", "Server", "Connection"]), "gateway", "400");
  assertHeaderClass(head("HTTP/1.1 200 OK", [...base, "Content-Type", "Content-Length", "Cache-Control"]), "asset", "asset");
  assert.throws(() => assertHeaderClass(head("HTTP/1.1 200 OK", [...base, "Content-Type", "Content-Length"]), "asset", "x"), /differ/, "asset without Cache-Control");
  assert.throws(() => assertHeaderClass(head("HTTP/1.1 404 Not Found", [...base, "Content-Type", "Content-Length", "Cache-Control"]), "error", "x"), /differ/);
  assert.throws(() => assertHeaderClass(head("HTTP/1.1 200 OK", [...base, "Content-Type", "Content-Length", "Content-Length"]), "json", "x"), /differ/, "duplicate header");
});

test("only the registered activator 400 may be chunked outside a streamed page", () => {
  const reply = (status: string, type: string): Buffer => Buffer.from(`HTTP/1.1 ${status}\r\nContent-Type: ${type}\r\n${envoy}Transfer-Encoding: chunked\r\n\r\nf\r\n400 Bad Request\r\n0\r\n\r\n`, "latin1");
  const scenario = rawCases("127.0.0.1:8098").find((entry) => entry.name === "/api/periods.json: invalid percent-encoding %zz in path");
  assert.ok(scenario);
  assert.deepEqual([scenario.status, scenario.baselineStatus, scenario.framing, scenario.headers, scenario.body], [400, 404, "activator", "activator", "400 Bad Request"]);
  const [response] = parseResponses(reply("400 Bad Request", "text/plain; charset=utf-8"), true, "activator");
  assert.equal(response.body.toString(), "400 Bad Request");
  assertHeaderClass(response.headers, "activator", "activator");
  assert.throws(() => parseResponses(reply("400 Bad Request", "text/plain; charset=utf-8"), true, "length"), /requires Content-Length/);
  assert.throws(() => parseResponses(reply("404 Not Found", "text/plain; charset=utf-8"), true, "activator"), /requires Content-Length/);
  assert.throws(() => parseResponses(reply("400 Bad Request", "text/plain"), true, "activator"), /requires Content-Length/);
  const page = rawCases("127.0.0.1:8098").find((entry) => entry.name === "/m/M001/2026-07.csv: invalid percent-encoding %4 in path");
  assert.deepEqual([page?.status, page?.framing, page?.headers, page?.body], [404, "length", "error", "not found\n"]);
});

// A fake ingress for the half-close cases: `reply` runs once the client's
// request and FIN have both arrived.
async function halfClosing(reply: (socket: Socket) => void, run: (base: string) => Promise<void>): Promise<{ sawFin: boolean }> {
  const seen = { sawFin: false };
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("data", () => {});
    socket.once("end", () => { seen.sawFin = true; reply(socket); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally {
    // A half-open server socket that never ends would keep close() waiting.
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return seen;
}

test("a C-13 half-close case passes only on a prompt close with zero response bytes", async () => {
  const scenario = rawCases("127.0.0.1:8098").find((entry) => entry.name === "/m/M001/2026-07.csv: HTTP/1.1 request then half-close");
  assert.ok(scenario);
  // The client really half-closes: the server sees its FIN, then closes.
  const closed = await halfClosing((socket) => socket.end(), async (base) => {
    assert.deepEqual((await rawSocketCase(base, scenario)).responses, []);
  });
  assert.ok(closed.sawFin, "client sent FIN after the request");
  // A reset with no bytes is the same observable result.
  await halfClosing((socket) => socket.resetAndDestroy(), async (base) => {
    assert.deepEqual((await rawSocketCase(base, scenario)).responses, []);
  });
  // Any response byte fails: one stray byte, a partial head, a whole response.
  for (const bytes of ["H", "HTTP/1.1 400 Bad Request\r\n", `HTTP/1.1 200 OK\r\n${envoy}Content-Length: 0\r\n\r\n`]) {
    await halfClosing((socket) => socket.end(bytes), async (base) => {
      const result = rawSocketCase(base, scenario).then((value) => value.responses.map((response) => response.status));
      // A whole response parses; parity then rejects it against the expectation.
      if (bytes.endsWith("\r\n\r\n")) assert.notDeepEqual(await result, expectedStatuses(scenario.status), "a whole response is not a close");
      else await assert.rejects(result, /Incomplete raw response/, JSON.stringify(bytes));
    });
  }
  // A peer that never closes is a timeout, not a close.
  await halfClosing(() => {}, async (base) => {
    const started = Date.now();
    await assert.rejects(rawSocketCase(base, scenario), /timed out/);
    assert.ok(Date.now() - started >= closeWithinMs - 100);
  });
});
