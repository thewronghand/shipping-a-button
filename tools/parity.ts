import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { rawCases, rawSocketCase } from "./raw-http.ts";

interface Counter { total: number; by_merchant: Record<string, number> }
interface Summary { transactions: number; amount: bigint; fee: bigint; payout: bigint }
const repository = new URL("../", import.meta.url);

function options(): { base: string; settlement: string; downloads: number } {
  if (process.argv.includes("--help")) {
    console.log("Usage: node tools/parity.ts --base-url http://127.0.0.1:8098 --settlement-url http://127.0.0.1:18080 [--downloads 3]\nRun perl baseline/button.pl build first. Historical presses are allowed; use no concurrent button traffic.");
    process.exit(0);
  }
  const values = new Map<string, string>();
  for (let index = 2; index < process.argv.length; index += 2) {
    const key = process.argv[index];
    const value = process.argv[index + 1];
    if (!["--base-url", "--settlement-url", "--downloads"].includes(key) || value === undefined) throw new Error(`Invalid option: ${key}`);
    values.set(key, value);
  }
  const base = (values.get("--base-url") ?? "http://127.0.0.1:8098").replace(/\/$/, "");
  const settlement = values.get("--settlement-url")?.replace(/\/$/, "");
  if (!settlement) throw new Error("--settlement-url is required (see docs/architecture/chapter-1.md)");
  for (const url of [base, settlement]) {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.pathname !== "/" || parsed.search) throw new Error("Use an HTTP(S) origin URL without a path or query");
  }
  const downloads = Number(values.get("--downloads") ?? "3");
  if (!Number.isSafeInteger(downloads) || downloads < 1) throw new Error("--downloads must be a positive integer");
  return { base, settlement, downloads };
}

async function bytes(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "manual" });
  assert.equal(response.status, 200, url + ": " + await (response.status === 200 ? Promise.resolve("") : response.text()));
  return Buffer.from(await response.arrayBuffer());
}

function parseValue(text: string): unknown {
  // Compare original money tokens so a >2^53 wire mismatch cannot be rounded
  // away by the parity client. This standalone tool has no package imports.
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }): unknown => {
    if (!["amount", "fee", "payout"].includes(key)) return value;
    assert.ok(context?.source !== undefined && /^-?(?:0|[1-9]\d*)$/.test(context.source), `Invalid money token: ${key}`);
    return BigInt(context.source);
  }) as unknown;
}
async function jsonValue(url: string): Promise<unknown> { return parseValue((await bytes(url)).toString("utf8")); }
function withoutCountedAt(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCountedAt);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "counted_at").map(([key, entry]) => [key, withoutCountedAt(entry)]));
  return value;
}

function counterShape(value: unknown): void {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  const row = value as Record<string, unknown>;
  assert.deepEqual(Object.keys(row).sort(), ["by_merchant", "counted_at", "total"]);
  assert.ok(typeof row.total === "number" && Number.isSafeInteger(row.total) && row.total >= 0);
  assert.equal(typeof row.counted_at, "string");
  assert.ok(row.by_merchant !== null && typeof row.by_merchant === "object" && !Array.isArray(row.by_merchant));
  for (const [mid, count] of Object.entries(row.by_merchant)) {
    assert.match(mid, /^M\d{3}$/);
    assert.ok(typeof count === "number" && Number.isSafeInteger(count) && count >= 0);
  }
}

async function apiPaths(directory = "baseline/out/api", prefix = "/api"): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(new URL(directory + "/", repository), { withFileTypes: true })) {
    if (entry.isDirectory()) paths.push(...await apiPaths(directory + "/" + entry.name, prefix + "/" + entry.name));
    else if (entry.name.endsWith(".json")) paths.push(prefix + "/" + entry.name);
  }
  return paths.sort();
}

// The HTTP request options preserve raw paths; fetch/URL would normalize dot segments.
async function rawStatus(base: string, path: string, method = "GET"): Promise<{ status: number; location?: string }> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)({
      hostname: url.hostname, port: url.port, method, path, headers: { Connection: "close" },
    }, (response) => {
      response.resume();
      response.on("end", () => resolve({ status: response.statusCode ?? 0, location: response.headers.location }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.setTimeout(15_000, () => request.destroy(new Error("Raw request timed out")));
    request.end();
  });
}

async function openSocket(base: string): Promise<Socket> {
  const url = new URL(base);
  // TCP reset cases deliberately target the task's local HTTP ingress.
  if (url.protocol !== "http:") throw new Error("Counter reset scenarios require a direct HTTP ingress URL");
  return new Promise((resolve, reject) => {
    const socket = connect({ host: url.hostname, port: Number(url.port || 80) });
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.removeListener("error", reject);
      socket.on("error", () => {});
      socket.pause();
      resolve(socket);
    });
  });
}

async function reset(socket: Socket): Promise<void> {
  if (socket.destroyed) return;
  await new Promise<void>((resolve) => { socket.once("close", () => resolve()); socket.resetAndDestroy(); });
}

// A socket preserves HTTP versions, absent Host and method case. Node's HTTP
// client would synthesize Host and cannot send a raw HTTP/1.0 request line.
async function rawExchange(base: string, requestLine: string, withHost: boolean): Promise<{ status: number; body: Buffer }> {
  const socket = await openSocket(base);
  try {
    return await new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.once("error", reject);
      socket.setTimeout(15_000, () => socket.destroy(new Error(`Raw socket timed out: ${requestLine}`)));
      socket.once("end", () => {
        const bytes = Buffer.concat(chunks);
        const boundary = bytes.indexOf("\r\n\r\n");
        const match = /^HTTP\/1\.[01] (\d{3}) /.exec(bytes.toString("latin1", 0, boundary < 0 ? bytes.length : boundary));
        if (boundary < 0 || !match) { reject(new Error(`Invalid raw response: ${requestLine}`)); return; }
        resolve({ status: Number(match[1]), body: bytes.subarray(boundary + 4) });
      });
      socket.resume();
      socket.write(`${requestLine}\r\n${withHost ? `Host: ${new URL(base).host}\r\n` : ""}Connection: close\r\n\r\n`);
    });
  } finally { socket.destroy(); }
}

async function main(): Promise<void> {
  const { base, settlement, downloads } = options();
  const goldenHashes = await readFile(new URL("golden/statements.sha256", repository), "utf8");
  const goldenSummary = await readFile(new URL("golden/summary.tsv", repository), "utf8");
  let hashes = "";
  let summary = "merchant_id\tperiod\ttransactions\tamount\tfee\tpayout\n";
  let statements = 0;
  for (const line of goldenHashes.trimEnd().split("\n")) {
    const match = /^([a-f0-9]{64})  m\/(M\d{3})\/(\d{4}-\d{2})\.csv$/.exec(line);
    assert.ok(match, "Malformed golden statement hash");
    const [, hash, mid, period] = match;
    const path = `/internal/m/${mid}/${period}`;
    const csv = await bytes(settlement + path + "/statement.csv");
    const actual = createHash("sha256").update(csv).digest("hex");
    assert.equal(actual, hash, `${mid}/${period} CSV`);
    hashes += `${actual}  m/${mid}/${period}.csv\n`;
    const s = await jsonValue(settlement + path + "/summary") as Summary;
    summary += `${mid}\t${period}\t${s.transactions}\t${s.amount}\t${s.fee}\t${s.payout}\n`;
    statements++;
  }
  assert.equal(statements, 54);
  assert.equal(hashes, goldenHashes);
  assert.equal(summary, goldenSummary);
  console.log("PASS: 54 internal statements and summary.tsv are byte-exact; no button was pressed by these checks.");

  const paths = await apiPaths();
  assert.equal(paths.length, 111, "Build the full baseline API before parity");
  for (const path of paths) {
    if (path === "/api/counter.json") { counterShape(await jsonValue(base + path)); continue; }
    const reference = parseValue(await readFile(new URL("baseline/out" + path, repository), "utf8"));
    assert.deepEqual(withoutCountedAt(await jsonValue(base + path)), withoutCountedAt(reference), path);
  }
  console.log("PASS: 110 FR-5 JSON endpoints equal baseline/out/api; counter JSON matches shape and is checked by deltas below.");
  assert.deepEqual(await rawStatus(base, "/m/M001"), { status: 301, location: "/m/M001/" });

  const counter = async (): Promise<Counter> => await jsonValue(base + "/api/counter.json") as Counter;
  const before = await counter();
  const mid = "M001";
  const statement = `/m/${mid}/2026-07.csv`;
  let expected = 0;
  const waitForCounter = async (): Promise<Counter> => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const current = await counter();
      assert.ok(current.total <= before.total + expected, `Extra presses: expected ${before.total + expected}, got ${current.total}`);
      if (current.total === before.total + expected) return current;
      await delay(100);
    }
    throw new Error(`Counter did not reach expected delta ${expected}`);
  };
  const download = async (suffix: string): Promise<void> => {
    const response = await fetch(base + statement + suffix, { signal: AbortSignal.timeout(15_000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.equal(response.headers.get("content-disposition"), `attachment; filename="acme-statement-${mid}-2026-07.csv"`);
    assert.equal(createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex"), goldenHashes.split(" ", 1)[0]);
    expected++;
  };
  for (let index = 0; index < downloads; index++) await download("");
  console.log(`CASE normal downloads: +${downloads}; canonical GETs completed with 200 and a complete CSV.`);
  for (const length of [3_000, 6_000]) {
    await download("?q=" + "x".repeat(length));
    console.log(`CASE query length ${length}: +1; query is allowed and never truncated before route matching.`);
  }
  await waitForCounter();

  const protocolPaths = ["/api/periods.json", "/m/M001/2026-07.html", statement];
  for (const path of protocolPaths) {
    for (const withHost of [true, false]) {
      const requestLine = `GET ${path} HTTP/1.0`;
      const result = await rawExchange(base, requestLine, withHost);
      assert.equal(result.status, 200, `${requestLine}; Host=${withHost}`);
      const delta = path === statement ? 1 : 0;
      if (delta) assert.equal(createHash("sha256").update(result.body).digest("hex"), goldenHashes.split(" ", 1)[0]);
      expected += delta;
      console.log(`CASE ${requestLine}, ${withHost ? "with Host" : "without Host"}: 200, +${delta}; baseline HTTP/1.0 behavior.`);
      await waitForCounter();
    }
    const requestLine = `GET ${path} HTTP/1.1`;
    assert.equal((await rawExchange(base, requestLine, false)).status, 400, `${requestLine}; no Host`);
    console.log(`CASE ${requestLine}, without Host: 400, +0; README C-13 records Chapter 0's 200, +${path === statement ? 1 : 0}.`);
  }
  for (const method of ["FOO", "get"]) {
    for (const version of ["1.0", "1.1"]) {
      for (const path of [statement, "/missing"]) {
        const requestLine = `${method} ${path} HTTP/${version}`;
        assert.equal((await rawExchange(base, requestLine, true)).status, 400, requestLine);
        console.log(`CASE ${requestLine}, with Host: 400, +0; README C-13 records Chapter 0's 405, +0.`);
      }
    }
  }

  const additionalCases = rawCases(new URL(base).host);
  for (const scenario of additionalCases) {
    // API bytes must equal an ordinary GET. HTML's only volatile field here is
    // the counted-at clock: the prior case's press delta has already settled.
    const reference = scenario.bodyPath && !scenario.bodyPath.endsWith(".csv") ? await bytes(base + scenario.bodyPath) : undefined;
    const result = await rawSocketCase(base, scenario);
    assert.deepEqual(result.responses.map((response) => response.status), [scenario.status], scenario.name + ": one response then connection close");
    if (scenario.delta > 0) {
      assert.equal(createHash("sha256").update(result.responses[0].body).digest("hex"), goldenHashes.split(" ", 1)[0], scenario.name);
      assert.match(result.responses[0].headers, /^connection:\s*close\s*$/im, scenario.name);
    }
    if (reference !== undefined) {
      const normalizeClock = (body: Buffer): Buffer => scenario.bodyPath?.endsWith(".html")
        ? Buffer.from(body.toString("utf8").replace(/(Counted from the event log at )\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC(?=\.\))/, "$1<CLOCK>")) : body;
      assert.deepEqual(normalizeClock(result.responses[0].body), normalizeClock(reference), scenario.name + ": canonical body bytes (HTML counted-at clock excluded)");
      assert.match(result.responses[0].headers, scenario.bodyPath?.endsWith(".html") ? /^content-type:\s*text\/html; charset=utf-8\s*$/im : /^content-type:\s*application\/json; charset=utf-8\s*$/im, scenario.name);
    }
    if (scenario.timeout) assert.ok(result.elapsed >= 4_500 && result.elapsed < 7_500, `${scenario.name}: elapsed ${result.elapsed}ms`);
    expected += scenario.delta;
    await waitForCounter();
    console.log(`CASE ${scenario.group} ${scenario.name}: ${scenario.status}, +${scenario.delta}; Chapter 0 ${scenario.baselineStatus}, +${scenario.baselineDelta}.`);
  }
  console.log(`PASS: ${additionalCases.length} raw contract/C-14 cases matched their expected statuses and press deltas.`);

  for (const path of ["/M/M001/2026-07.csv", "/m/m001/2026-07.csv", "/m/M001/2026-07.CSV", "/m/M001/2026-07.csv/", "/m/M999/2026-07.csv", "/m/M001/2026-13.csv", "/m/M001/./2026-07.csv", "/m/M001/../M001/2026-07.csv", "/m//M001/2026-07.csv", "/m%2fM001/2026-07.csv", "/m%2FM001/2026-07.csv", "/m%5cM001/2026-07.csv", "/healthz", "/readyz"]) {
    assert.equal((await rawStatus(base, path)).status, 404, path);
    console.log(`CASE ${path}: +0; not an existing, exactly allow-listed statement path (404).`);
  }
  for (const extension of ["html", "csv"]) {
    for (const authority of [new URL(base).host, "evil.example"]) {
      const target = `http://${authority}/m/M001/2026-07.${extension}`;
      assert.equal((await rawStatus(base, target)).status, 404, target);
      console.log(`CASE absolute-form ${target}: 404, +0; ingress HTTP/1 codec leaves a non-relative target for rejection.`);
    }
    const target = `/m/M001/2026-07.${extension}#frag`;
    assert.equal((await rawStatus(base, target)).status, 400, target);
    console.log(`CASE fragment ${target}: 400, +0; README C-12 records Chapter 0's 404 versus gateway rejection.`);
    const queryFragment = `/m/M001/2026-07.${extension}?q=x#frag`;
    assert.equal((await rawStatus(base, queryFragment)).status, 400, queryFragment);
    console.log(`CASE fragment in query ${queryFragment}: 400, +0; README C-12 records Chapter 0's 200 (${extension === "csv" ? "+1 press" : "+0 presses"}).`);
  }
  for (const path of ["/i/page-viewed", "/i/period-selected", "/i/button-hovered", "/i/unknown", "/i/button-pressed", "/i/", "/i/unknown/nested"]) {
    for (const method of ["GET", "HEAD", "PUT"]) {
      const status = method === "GET" ? 404 : 405;
      assert.equal((await rawStatus(base, path, method)).status, status, `${method} ${path}`);
      console.log(`CASE ${method} ${path}: ${status}, +0; baseline method check precedes route lookup.`);
    }
    const known = path === "/i/button-hovered";
    assert.equal((await fetch(base + path, { method: "POST", body: "{}" })).status, known ? 204 : 405, `POST ${path}`);
    console.log(`CASE POST ${path}: ${known ? 204 : 405}, +0; ${known ? "deliberate beacon addition (README C-11)" : "baseline rejects non-GET before routing"}.`);
  }
  for (const [body, status] of [["invalid", 400], ['{"merchant_id":"m001"}', 400], ["x".repeat(4_097), 413]] as const) {
    assert.equal((await fetch(base + "/i/button-hovered", { method: "POST", body })).status, status);
    console.log(`CASE POST /i/button-hovered ${status === 413 ? "oversized payload" : body === "invalid" ? "malformed JSON" : "invalid context"}: ${status}, +0; README C-11.`);
  }

  const incomplete = await openSocket(base);
  try {
    incomplete.write(`GET ${statement} HTTP/1.1\r\nHost: ${new URL(base).host}\r\nX-Incomplete: value`);
    await delay(50);
  } finally { await reset(incomplete); }
  console.log("CASE RST before completing headers, no reads: +0; Chapter 0 never answers an incomplete header block.");

  // Leave a complete request open without reading. Wait for the write-derived event,
  // then reset: this ordering makes the no-read RST scenario deterministic in a mesh.
  const unread = await openSocket(base);
  try {
    unread.write(`GET ${statement} HTTP/1.1\r\nHost: ${new URL(base).host}\r\nConnection: close\r\n\r\n`);
    expected++;
    await waitForCounter();
    assert.equal(unread.readableFlowing, false);
  } finally { await reset(unread); }
  console.log("CASE complete headers, no response reads, RST after confirmed server write: +1; client reads are irrelevant to Chapter 0's rule.");
  console.log("NOTE an immediate RST after complete headers races the application/Envoy write. Its 0/1 result cannot be predicted from client timing; the two ordered RST cases above have definite expectations.");

  await delay(1_000);
  const after = await waitForCounter();
  assert.equal(after.total - before.total, expected);
  const merchants = new Set([...Object.keys(before.by_merchant), ...Object.keys(after.by_merchant)]);
  for (const merchant of merchants) assert.equal((after.by_merchant[merchant] ?? 0) - (before.by_merchant[merchant] ?? 0), merchant === mid ? expected : 0, merchant);
  console.log(`PASS: counter delta ${after.total - before.total} = ${downloads} normal + 2 long queries + 2 HTTP/1.0 downloads + ${additionalCases.reduce((total, scenario) => total + scenario.delta, 0)} raw presses + 1 successful no-read write; each raw case asserts its contract/registered status and press delta.`);
}

try { await main(); }
catch (error: unknown) { console.error(error); process.exitCode = 1; }
