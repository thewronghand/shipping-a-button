import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { assertHeaderClass, expectedStatuses, parseResponses, rawCases, rawSocketCase } from "./raw-http.ts";
import type { Framing, HeaderClass, RawResponse } from "./raw-http.ts";

interface Counter { total: number; by_merchant: Record<string, number> }
interface Summary { transactions: number; amount: bigint; fee: bigint; payout: bigint }
const repository = new URL("../", import.meta.url);

function options(): { base: string; settlement: string; downloads: number; staticDir?: string } {
  if (process.argv.includes("--help")) {
    console.log("Usage: node tools/parity.ts --base-url http://127.0.0.1:8098 --settlement-url http://127.0.0.1:18080 [--downloads 3] [--static-dir ./static]\nRun perl baseline/button.pl build first. Historical presses are allowed; use no concurrent button traffic.\n--static-dir: the .next/static copied out of the DEPLOYED image (a local build has another build ID); see the docker cp recipe in docs/architecture/chapter-2.md (Parity). The fetched assets must then be exactly its files, each equal byte for byte.");
    process.exit(0);
  }
  const values = new Map<string, string>();
  for (let index = 2; index < process.argv.length; index += 2) {
    const key = process.argv[index];
    const value = process.argv[index + 1];
    if (!["--base-url", "--settlement-url", "--downloads", "--static-dir"].includes(key) || value === undefined) throw new Error(`Invalid option: ${key}`);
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
  return { base, settlement, downloads, staticDir: values.get("--static-dir") };
}

// CSV and JSON keep Chapter 1's Content-Length framing; only pages stream.
async function bytes(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "manual" });
  assert.equal(response.status, 200, url + ": " + await (response.status === 200 ? Promise.resolve("") : response.text()));
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get("content-length"), String(body.length), url + ": Content-Length framing");
  return body;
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

// fetch exposes every received header name (lowercased); it merges repeated
// names into one, so duplicates are only caught by the raw socket checks.
function fetchedHeaderClass(response: Response, headerClass: HeaderClass, label: string): void {
  assertHeaderClass([`HTTP/1.1 ${response.status}`, ...[...response.headers.keys()].map((name) => `${name}: `)].join("\r\n"), headerClass, label);
}
// A public JSON body: Content-Length framed, the JSON header set, parsed.
async function publicJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "manual" });
  assert.equal(response.status, 200, url);
  fetchedHeaderClass(response, "json", url);
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get("content-length"), String(body.length), url + ": Content-Length framing");
  return parseValue(body.toString("utf8"));
}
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

async function htmlPaths(directory = "baseline/out", prefix = ""): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(new URL(directory + "/", repository), { withFileTypes: true })) {
    if (entry.isDirectory() && !(prefix === "" && entry.name === "api")) paths.push(...await htmlPaths(directory + "/" + entry.name, prefix + "/" + entry.name));
    else if (entry.name.endsWith(".html")) paths.push(prefix + "/" + entry.name);
  }
  return paths.sort();
}

// React streams each Suspense boundary's content in a hidden segment
// (`<div hidden id="S:n">`) and moves it into its placeholder with $RC
// (boundary `B:n`) or $RS (segment placeholder `P:n`). Applying those moves
// gives the document order a browser shows. A segment that is never revealed
// stays hidden in a browser, and a placeholder that never receives content
// stays empty; both fail. Scripts are removed.
export function revealed(html: string): string {
  const moves = new Map<string, string>();
  for (const match of html.matchAll(/\$RC\("(B:\d+)","(S:\d+)"\)/g)) moves.set(match[1], match[2]);
  for (const match of html.matchAll(/\$RS\("(S:\d+)","(P:\d+)"\)/g)) moves.set(match[2], match[1]);
  let page = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const segments = new Map<string, string>();
  for (let open = /<div hidden id="(S:\d+)">/.exec(page); open; open = /<div hidden id="(S:\d+)">/.exec(page)) {
    const tags = /<div\b[^>]*>|<\/div>/g;
    tags.lastIndex = open.index + open[0].length;
    let depth = 1;
    let close: RegExpExecArray | null = null;
    while (depth > 0 && (close = tags.exec(page)) !== null) depth += close[0] === "</div>" ? -1 : 1;
    if (close === null) throw new Error(`Unterminated hidden segment ${open[1]}`);
    segments.set(open[1], page.slice(open.index + open[0].length, close.index));
    page = page.slice(0, open.index) + page.slice(close.index + close[0].length);
  }
  const targets = new Set(moves.values());
  for (const id of segments.keys()) if (!targets.has(id)) throw new Error(`Hidden segment ${id} is never revealed`);
  for (let slot = /<template id="([BP]:\d+)"><\/template>/.exec(page); slot; slot = /<template id="([BP]:\d+)"><\/template>/.exec(page)) {
    const segment = moves.get(slot[1]);
    const content = segment === undefined ? undefined : segments.get(segment);
    if (content === undefined) throw new Error(`Placeholder ${slot[1]} never received its content`);
    page = page.slice(0, slot.index) + content + page.slice(slot.index + slot[0].length);
  }
  return page;
}

// D1 (Chapter 2): streamed HTML resolves Suspense boundaries in a different
// order per request, so pages are compared by the figures and visible text
// they render after the reveals above, never by bytes. Headings, header rows
// and daily rows keep document order.
// The footer names the chapter and is excluded, as Chapter 1 already did.
export interface PageFigures {
  title?: string;
  h1?: string;
  crumb?: string;
  nav?: { text: string; links: string[] };
  headings: string[];
  headerRows: string[][];
  summary: string[][];
  daily: string[][];
  merchants: string[][];
  button?: Record<string, string>;
  counter?: string;
  refresh?: string;
  continueLink?: string;
  // Every visible word of the body in document order (see visibleWords).
  visible: string[];
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", middot: "\u00b7", rsaquo: "\u203a", nbsp: "\u00a0" };
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, name: string) => {
    if (name[0] === "#") return String.fromCodePoint(name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    return entities[name.toLowerCase()] ?? whole;
  });
}
// Visible text: comments (React's text separators) and tags removed,
// entities decoded, whitespace collapsed.
function text(html: string): string {
  return decode(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}
function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) found[match[1].toLowerCase()] = decode(match[2]);
  return found;
}
function first(html: string, pattern: RegExp): string | undefined { return pattern.exec(html)?.[1]; }

// True when a start tag carries the boolean `hidden` attribute itself, not
// `aria-hidden` or a class or other value that merely contains "hidden".
function hasHiddenAttribute(tag: string): boolean {
  const attributes = tag.replace(/^<[a-zA-Z][^\s/>]*/, "");
  for (const match of attributes.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/g)) {
    if (match[1].toLowerCase() === "hidden") return true;
  }
  return false;
}

// Removes every element carrying the `hidden` attribute, with its content.
function withoutHidden(html: string): string {
  let page = html;
  for (;;) {
    const open = [...page.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g)].find((tag) => hasHiddenAttribute(tag[0]));
    if (open?.index === undefined) return page;
    const name = open[1].toLowerCase();
    if (/^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/.test(name)) {
      page = page.slice(0, open.index) + page.slice(open.index + open[0].length);
      continue;
    }
    const tags = new RegExp(`<${name}\\b[^>]*>|</${name}\\s*>`, "gi");
    tags.lastIndex = open.index + open[0].length;
    let depth = 1;
    let close: RegExpExecArray | null = null;
    while (depth > 0 && (close = tags.exec(page)) !== null) depth += close[0].startsWith("</") ? -1 : 1;
    if (close === null) throw new Error(`Unterminated hidden <${name}>`);
    page = page.slice(0, open.index) + page.slice(close.index + close[0].length);
  }
}

// The full visible text of a revealed page body, word by word, so that any
// extra, missing or reordered text fails. Not rendered: <title> (React may
// place it in the body), <template>, elements with the `hidden` attribute
// and scripts. The agreed
// exclusions: the footer names the chapter, and the counter panel is compared
// by its normalized shape (`counter`). Tags separate words; React's comment
// separators do not.
function visibleWords(page: string, counter: string | undefined): string[] {
  // Everything from <body> to the end of the page: a parser moves content
  // after </body> or </html> into the body, so it is visible too.
  let body = /<body\b[^>]*>([\s\S]*)$/.exec(page)?.[1] ?? page;
  body = withoutHidden(body.replace(/<footer>[\s\S]*?<\/footer>/g, "").replace(/<title>[\s\S]*?<\/title>/g, "").replace(/<template\b[^>]*>[\s\S]*?<\/template>/g, ""));
  // The panel's words are compared through `counter`; keep only its position.
  if (counter !== undefined) body = body.replace(/<div class="counter">[\s\S]*?<\/div>/, " <counter-panel> ");
  return decode(body.replace(/<!--[\s\S]*?-->/g, "").replace(/<counter-panel>/g, "[counter]").replace(/<[^>]*>/g, " ")).split(/\s+/).filter(Boolean);
}

export function pageFigures(html: string): PageFigures {
  const page = revealed(html).replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  const figures: PageFigures = { headings: [], headerRows: [], summary: [], daily: [], merchants: [], visible: [] };
  const title = first(page, /<title>([\s\S]*?)<\/title>/);
  if (title !== undefined) figures.title = text(title);
  const h1 = first(page, /<h1>([\s\S]*?)<\/h1>/);
  if (h1 !== undefined) figures.h1 = text(h1);
  const crumb = first(page, /<p class="crumb">([\s\S]*?)<\/p>/);
  if (crumb !== undefined) figures.crumb = text(crumb);
  const nav = first(page, /<nav>([\s\S]*?)<\/nav>/);
  if (nav !== undefined) figures.nav = { text: text(nav), links: [...nav.matchAll(/<a\b[^>]*>/g)].map((tag) => attributes(tag[0]).href ?? "") };
  figures.headings = [...page.matchAll(/<h2>([\s\S]*?)<\/h2>/g)].map((match) => text(match[1]));
  for (const row of page.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/g)];
    const values = cells.map((cell) => text(cell[2]));
    if (cells.every((cell) => cell[1] === "th")) figures.headerRows.push(values);
    else if (cells.length === 4) figures.summary.push(values);
    else if (cells.length === 6) figures.daily.push(values);
    else if (cells.length === 3) figures.merchants.push([...values, ...[...row[1].matchAll(/<a\b[^>]*>/g)].map((tag) => attributes(tag[0]).href ?? "")]);
    else throw new Error(`Unexpected table row: ${text(row[1])}`);
  }
  const button = /(<a class="button"[^>]*>)([\s\S]*?)<\/a>/.exec(page);
  if (button) figures.button = { ...attributes(button[1]), text: text(button[2]) };
  // Counter panel shape: counts and the counted-at clock vary with history;
  // Chapter 1 renamed the caption's source ("access log" -> "event log").
  const counter = first(page, /<div class="counter">([\s\S]*?)<\/div>/);
  if (counter !== undefined) {
    const panel = text(counter);
    assert.match(panel, /^This button has been pressed [\d,]+ times for this merchant, [\d,]+ times in total\. \(Counted from the (?:access|event) log at \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\.\)$/, "counter panel");
    figures.counter = panel.replace(/[\d,]+ times/g, "N times").replace(/(?:access|event) log at .* UTC/, "log at <CLOCK>");
  }
  const refresh = /<meta\b[^>]*http-equiv="refresh"[^>]*>/i.exec(page);
  if (refresh) figures.refresh = attributes(refresh[0]).content;
  const continueLink = /(<a\b[^>]*>)Continue<\/a>/.exec(page);
  if (continueLink) figures.continueLink = attributes(continueLink[1]).href;
  figures.visible = visibleWords(page, figures.counter);
  return figures;
}

// Next client assets a page references: script src, preload href and the
// copies inside the inline RSC payload (where a backslash escape ends them).
export function assetReferences(html: string): string[] {
  return [...new Set([...html.matchAll(/\/_next\/static\/[\w.\-/~]+/g)].map((match) => match[0]))].sort();
}
// Next 16.5.0 writes three manifests under `/_next/static/<build id>/`. No
// page links them, so their path is built from the build ID that every page
// carries in its RSC payload (`"b":"<id>"`).
export const buildManifests = ["_buildManifest.js", "_clientMiddlewareManifest.js", "_ssgManifest.js"] as const;
export function buildIds(html: string): string[] {
  return [...new Set([...html.matchAll(/\\"b\\":\\"([\w-]{8,})\\"/g)].map((match) => match[1]))];
}
// The module IDs a Turbopack chunk registers:
// (globalThis.TURBOPACK ||= []).push([document.currentScript, id, factory, id, factory, ...]).
// A spurious match inside a factory can only add IDs, which makes
// globalErrorChunk below stricter, never looser.
export function turbopackModuleIds(source: string): string[] {
  return [...new Set([...source.matchAll(/(?:void 0|\}),(\d+),(?:\(|[A-Za-z_$][\w$]*=>)/g)].map((match) => match[1]))].sort();
}
// Next's layout router, one of the built-in client components the
// _global-error page's client reference manifest lists.
const layoutRouterMarker = "invariant expected layout router to be mounted";
// True for the client chunk of Next's built-in _global-error page, by content:
// a Turbopack chunk holding Next's built-in router client components and no
// module that a chunk the pages reference does not also register. That chunk
// carries no string of its own (the global-error component itself is in a
// root chunk every page loads), so it is recognised as a duplicate of code
// already served: an unreferenced chunk with any new module fails.
export function globalErrorChunk(source: string, referencedSources: string[]): boolean {
  if (!source.includes("globalThis.TURBOPACK") || !source.includes(layoutRouterMarker)) return false;
  const ids = turbopackModuleIds(source);
  const served = new Set(referencedSources.flatMap(turbopackModuleIds));
  return ids.length > 0 && ids.every((id) => served.has(id));
}
const assetTypes: Readonly<Record<string, string>> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
function headerValue(head: string, name: string): string | undefined {
  for (const line of head.split("\r\n").slice(1)) if (line.slice(0, line.indexOf(":")).toLowerCase() === name) return line.slice(line.indexOf(":") + 1).trim();
  return undefined;
}

// The HTTP request options preserve raw paths; fetch/URL would normalize dot segments.
// Every response here is a redirect or an error: Content-Length framed, with
// the exact header names of its class.
async function rawStatus(base: string, path: string, method = "GET", headerClass: HeaderClass = "error"): Promise<{ status: number; location?: string; body: string }> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)({
      hostname: url.hostname, port: url.port, method, path, headers: { Connection: "close" },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => { chunks.push(chunk); });
      response.on("end", () => {
        try {
          const body = Buffer.concat(chunks);
          const length = body.length;
          const label = `${method} ${path}`;
          const names = response.rawHeaders.filter((_, index) => index % 2 === 0);
          assertHeaderClass([`HTTP/${response.httpVersion} ${response.statusCode}`, ...names.map((name) => `${name}: `)].join("\r\n"), headerClass, label);
          // A HEAD response announces the GET length without a body.
          assert.equal(response.headers["content-length"], method === "HEAD" ? response.headers["content-length"] ?? "missing" : String(length), `${label}: Content-Length framing`);
          assert.equal(response.headers["transfer-encoding"], undefined, `${label}: Content-Length framing`);
          resolve({ status: response.statusCode ?? 0, location: response.headers.location, body: body.toString("latin1") });
        } catch (error: unknown) { reject(error); }
      });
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
async function rawExchange(base: string, requestLine: string, withHost: boolean, headerClass: HeaderClass): Promise<RawResponse> {
  const socket = await openSocket(base);
  try {
    return await new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.once("error", reject);
      socket.setTimeout(15_000, () => socket.destroy(new Error(`Raw socket timed out: ${requestLine}`)));
      socket.once("end", () => {
        try {
          const bytes = Buffer.concat(chunks);
          const responses = parseResponses(bytes, true, headerClass === "html" ? "streamed" : "length");
          if (responses.length !== 1 || responses[0].length !== bytes.length) throw new Error(`Expected exactly one complete response: ${requestLine}`);
          assertHeaderClass(responses[0].headers, headerClass, requestLine);
          resolve(responses[0]);
        } catch (error: unknown) { reject(error); }
      });
      socket.resume();
      socket.write(`${requestLine}\r\n${withHost ? `Host: ${new URL(base).host}\r\n` : ""}Connection: close\r\n\r\n`);
    });
  } finally { socket.destroy(); }
}

async function main(): Promise<void> {
  const { base, settlement, downloads, staticDir } = options();
  const goldenHashes = await readFile(new URL("golden/statements.sha256", repository), "utf8");
  const goldenSummary = await readFile(new URL("golden/summary.tsv", repository), "utf8");
  let hashes = "";
  let summary = "merchant_id\tperiod\ttransactions\tamount\tfee\tpayout\n";
  let statements = 0;
  // Every pressed download must be Content-Length framed with this length.
  let statementLength = -1;
  for (const line of goldenHashes.trimEnd().split("\n")) {
    const match = /^([a-f0-9]{64})  m\/(M\d{3})\/(\d{4}-\d{2})\.csv$/.exec(line);
    assert.ok(match, "Malformed golden statement hash");
    const [, hash, mid, period] = match;
    const path = `/internal/m/${mid}/${period}`;
    const csv = await bytes(settlement + path + "/statement.csv");
    const actual = createHash("sha256").update(csv).digest("hex");
    assert.equal(actual, hash, `${mid}/${period} CSV`);
    hashes += `${actual}  m/${mid}/${period}.csv\n`;
    if (mid === "M001" && period === "2026-07") statementLength = csv.length;
    const s = await jsonValue(settlement + path + "/summary") as Summary;
    summary += `${mid}\t${period}\t${s.transactions}\t${s.amount}\t${s.fee}\t${s.payout}\n`;
    statements++;
  }
  assert.equal(statements, 54);
  assert.ok(statementLength > 0);
  assert.equal(hashes, goldenHashes);
  assert.equal(summary, goldenSummary);
  console.log("PASS: 54 internal statements and summary.tsv are byte-exact; no button was pressed by these checks.");

  const paths = await apiPaths();
  assert.equal(paths.length, 111, "Build the full baseline API before parity");
  for (const path of paths) {
    if (path === "/api/counter.json") { counterShape(await publicJson(base + path)); continue; }
    const reference = parseValue(await readFile(new URL("baseline/out" + path, repository), "utf8"));
    assert.deepEqual(withoutCountedAt(await publicJson(base + path)), withoutCountedAt(reference), path);
  }
  console.log("PASS: 110 FR-5 JSON endpoints equal baseline/out/api with Content-Length framing and exactly the JSON header names; counter JSON matches shape and is checked by deltas below.");

  const pages = await htmlPaths();
  assert.equal(pages.length, 73, "Build the full baseline HTML before parity");
  const authority = new URL(base).host;
  // Pages are read from a raw socket: fetch accepts a chunked body without its
  // terminating chunk. A truncated page, a missing last chunk or any header
  // outside the HTML set fails.
  // Every client asset any page references (README C-15), checked below.
  const referenced = new Set<string>();
  const pageBuildIds = new Set<string>();
  const htmlPage = async (path: string): Promise<string> => {
    const { responses } = await rawSocketCase(base, { group: "contract", name: `GET ${path}`, request: Buffer.from(`GET ${path} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`, "latin1"), status: 200, delta: 0, baselineStatus: 200, baselineDelta: 0, framing: "streamed", headers: "html" });
    assert.deepEqual(responses.map((response) => response.status), [200], path);
    assertHeaderClass(responses[0].headers, "html", path);
    assert.match(responses[0].headers, /^content-type:\s*text\/html; charset=utf-8\s*$/im, path);
    const html = responses[0].body.toString("utf8");
    const assets = assetReferences(html);
    // Hydration needs the client runtime on every page.
    assert.ok(assets.length > 0, `${path}: no client assets referenced`);
    for (const asset of assets) referenced.add(asset);
    for (const id of buildIds(html)) pageBuildIds.add(id);
    return html;
  };
  const htmlFigures = async (path: string): Promise<PageFigures> => pageFigures(await htmlPage(path));
  for (const path of pages) {
    const reference = pageFigures(await readFile(new URL("baseline/out" + path, repository), "utf8"));
    assert.deepEqual(await htmlFigures(path), reference, path);
  }
  for (const [alias, path] of [["/", "/index.html"], ["/m/M001/", "/m/M001/index.html"], ["/m/M001/2026-07.html?q=x", "/m/M001/2026-07.html"]]) {
    assert.deepEqual(await htmlFigures(alias), pageFigures(await readFile(new URL("baseline/out" + path, repository), "utf8")), alias);
  }
  console.log(`PASS: ${pages.length} baseline HTML pages and 3 aliases return complete 200 pages (terminating chunk, </html>) with exactly the HTML header names, equal figures and equal visible text in document order (D1: extracted, not byte-compared; footer excluded, counter by shape).`);
  const redirect = await rawStatus(base, "/m/M001", "GET", "redirect");
  assert.deepEqual({ status: redirect.status, location: redirect.location }, { status: 301, location: "/m/M001/" });

  // Exact public header names per route class, read from the wire. A header
  // that a Next, workerd or Envoy default adds later fails here.
  const page = "/m/M001/2026-07.html";
  const pageReference = pageFigures(await readFile(new URL("baseline/out" + page, repository), "utf8"));
  const wire = async (name: string, request: string, status: number, headers: HeaderClass): Promise<RawResponse> => {
    const framing: Framing = headers === "html" ? "streamed" : "length";
    const { responses } = await rawSocketCase(base, { group: "contract", name, request: Buffer.from(request, "latin1"), status, delta: 0, baselineStatus: status, baselineDelta: 0, framing, headers });
    assert.deepEqual(responses.map((response) => response.status), [status], name);
    assertHeaderClass(responses[0].headers, headers, name);
    return responses[0];
  };
  for (const version of ["1.1", "1.0"]) {
    const response = await wire(`HTML page over HTTP/${version}`, `GET ${page} HTTP/${version}\r\nHost: ${authority}\r\n\r\n`, 200, "html");
    assert.deepEqual(pageFigures(response.body.toString("utf8")), pageReference, `HTTP/${version} ${page}`);
  }
  // Next's own request headers must not switch the page to another output.
  const control = await wire("HTML page with RSC, Next-Router-Prefetch and If-None-Match", `GET ${page} HTTP/1.1\r\nHost: ${authority}\r\nRSC: 1\r\nNext-Router-Prefetch: 1\r\nIf-None-Match: *\r\n\r\n`, 200, "html");
  assert.match(control.headers, /^content-type:\s*text\/html; charset=utf-8\s*$/im);
  assert.deepEqual(pageFigures(control.body.toString("utf8")), pageReference, "Next control request headers");
  // Chapter 1 never compressed; neither Next (`compress: false`) nor the
  // ingress may start to when a client offers it.
  const offered = await wire("HTML page with Accept-Encoding: gzip, br", `GET ${page} HTTP/1.1\r\nHost: ${authority}\r\nAccept-Encoding: gzip, br\r\n\r\n`, 200, "html");
  assert.doesNotMatch(offered.headers, /^content-encoding:/im, "uncompressed page");
  assert.deepEqual(pageFigures(offered.body.toString("utf8")), pageReference, "Accept-Encoding: gzip, br");
  await wire("JSON", `GET /api/periods.json HTTP/1.1\r\nHost: ${authority}\r\n\r\n`, 200, "json");
  await wire("301", `GET /m/M001 HTTP/1.1\r\nHost: ${authority}\r\n\r\n`, 301, "redirect");
  for (const path of ["/missing", "/m/M999/2026-07.html", "/m/M999/2026-07.csv", "/api/m/M999/2026-07/summary.json"]) await wire(`404 ${path}`, `GET ${path} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`, 404, "error");
  for (const path of [page, "/m/M001/2026-07.csv", "/api/periods.json"]) await wire(`405 ${path}`, `PUT ${path} HTTP/1.1\r\nHost: ${authority}\r\nContent-Length: 0\r\n\r\n`, 405, "error");
  await wire("400", `GET ${page} HTTP/1.2\r\nHost: ${authority}\r\n\r\n`, 400, "gateway");
  console.log("PASS: HTML 200 (HTTP/1.1 and 1.0), JSON 200, 301, 404, 405 and 400 carry exactly their class's header names; RSC/Next-Router-Prefetch/If-None-Match still return the HTML page; Accept-Encoding: gzip, br still returns it complete and uncompressed. Every CSV 200 below is checked for the CSV header names and its Content-Length.");

  // Next's client assets (README C-15): exactly the build's files, GET only,
  // immutable, Content-Length framed. Chapter 0 answers 404 for all of them.
  assert.equal(pageBuildIds.size, 1, `pages name one build ID, got [${[...pageBuildIds].join(", ")}]`);
  const [buildId] = pageBuildIds;
  const manifests = buildManifests.map((name) => `/_next/static/${buildId}/${name}`);
  const assetCounter = await jsonValue(base + "/api/counter.json") as Counter;
  const fetched = [...referenced].sort().concat(manifests);
  let unreferenced: string[] = [];
  if (staticDir !== undefined) {
    // The whole allow-list: nothing fetched may be missing from the build, and
    // every build file is fetched. Exactly one build file is named by no page
    // and no manifest: the JavaScript chunk of Next's built-in _global-error
    // page (Chapter 3; only .next/server/app/_global-error* references it, and
    // --static-dir carries no server directory to check that). It is
    // identified by content (globalErrorChunk), then fetched and checked like
    // the rest. Any other unreferenced output is a new, unregistered asset
    // and fails here.
    const files = (await readdir(staticDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
      .map((entry) => "/_next/static/" + relative(staticDir, join(entry.parentPath, entry.name)).split(sep).join("/"));
    assert.deepEqual(fetched.filter((asset) => !files.includes(asset)), [], "every referenced asset and manifest is a build file");
    unreferenced = files.filter((file) => !fetched.includes(file)).sort();
    assert.ok(unreferenced.length === 1 && /^\/_next\/static\/chunks\/[^/]+\.js$/.test(unreferenced[0]),
      `expected exactly one build file that no page or manifest references (the _global-error page chunk under /_next/static/chunks/), got [${unreferenced.join(", ")}]; register any new build output under README C-15 before allowing it`);
    const referencedChunks = await Promise.all(fetched.filter((asset) => asset.startsWith("/_next/static/chunks/") && asset.endsWith(".js"))
      .map((asset) => readFile(resolve(staticDir, asset.slice("/_next/static/".length)), "utf8")));
    assert.ok(globalErrorChunk(await readFile(resolve(staticDir, unreferenced[0].slice("/_next/static/".length)), "utf8"), referencedChunks),
      `${unreferenced[0]} is not the _global-error page chunk: it is not a Turbopack chunk of Next's router client components, or it registers a module no referenced chunk does; register any new build output under README C-15 before allowing it`);
    fetched.push(...unreferenced);
  }
  for (const asset of fetched) {
    const response = await wire(`asset ${asset}`, `GET ${asset} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`, 200, "asset");
    assert.match(response.headers, /^cache-control:\s*public, max-age=31536000, immutable\s*$/im, asset);
    const type = assetTypes[asset.slice(asset.lastIndexOf("."))];
    assert.ok(type !== undefined, `${asset}: no pinned Content-Type`);
    assert.equal(headerValue(response.headers, "content-type"), type, asset);
    assert.equal(headerValue(response.headers, "content-length"), String(response.body.length), `${asset}: Content-Length`);
    assert.ok(response.body.length > 0, asset);
    if (staticDir !== undefined) {
      const file = await readFile(resolve(staticDir, asset.slice("/_next/static/".length)));
      assert.deepEqual(response.body, file, `${asset}: equals the build file`);
    }
  }
  const [sample] = [...referenced].sort();
  assert.ok(sample !== undefined, "no client assets referenced by any page");
  const unlisted = [
    "/_next/static/chunks/0000000000000.js", sample.replace(/\.js$/, "0.js"), sample + "/", sample + ".map",
    // Case variants of the file name only, and of the prefix.
    sample.replace(/[^/]+\.js$/, (name) => name.slice(0, -3).toUpperCase() + ".js"), sample.replace(/\.js$/, ".JS"), sample.replace("/_next/", "/_NEXT/"),
    sample.replace("/_next/static/", "/_next/static/./"), sample.replace("/_next/static/chunks/", "/_next/static/chunks/../chunks/"),
    sample.replace("/_next/static/", "/_next/static%2F"), sample.replace("/_next/", "/%5Fnext/"), "/_next/static/", "/_next/static/chunks/",
    "/_next/data/build/index.json", "/_next/image?url=%2Ffavicon.ico&w=64&q=75",
  ];
  for (const path of unlisted) {
    assert.equal((await rawStatus(base, path)).status, 404, path);
  }
  for (const method of ["POST", "HEAD", "PUT"]) assert.equal((await rawStatus(base, sample, method)).status, 405, `${method} ${sample}`);
  const http10 = await wire(`asset ${sample} over HTTP/1.0`, `GET ${sample} HTTP/1.0\r\nHost: ${authority}\r\n\r\n`, 200, "asset");
  assert.equal(headerValue(http10.headers, "content-length"), String(http10.body.length), `${sample}: HTTP/1.0 Content-Length`);
  // Assets never reach button: the counter must not move across this block.
  await delay(1_000);
  const afterAssets = await jsonValue(base + "/api/counter.json") as Counter;
  assert.equal(afterAssets.total, assetCounter.total, "client asset block: press delta");
  assert.deepEqual(afterAssets.by_merchant, assetCounter.by_merchant, "client asset block: press delta per merchant");
  console.log(`PASS: ${referenced.size} client assets referenced by the ${pages.length + 3} pages and the build's ${manifests.length} manifests (build ID ${buildId}) return 200 with exactly the asset header names, Cache-Control: public, max-age=31536000, immutable, the pinned Content-Type and Content-Length equal to the bytes received${staticDir === undefined ? "" : " and to the build file"}; ${staticDir === undefined ? "" : `the fetched set equals the build's static file list (${unreferenced.length} build file(s) no page or manifest references, also served: [${unreferenced.join(", ")}]); `}${unlisted.length} unlisted /_next paths return 404, POST/HEAD/PUT on an asset return 405, one asset also over HTTP/1.0, and the counter did not move across the block (README C-15).`);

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
    fetchedHeaderClass(response, "csv", statement + suffix);
    assert.equal(response.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.equal(response.headers.get("content-disposition"), `attachment; filename="acme-statement-${mid}-2026-07.csv"`);
    assert.equal(response.headers.get("content-length"), String(statementLength), "statement Content-Length framing");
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
      const result = await rawExchange(base, requestLine, withHost, path === statement ? "csv" : path.endsWith(".html") ? "html" : "json");
      assert.equal(result.status, 200, `${requestLine}; Host=${withHost}`);
      const delta = path === statement ? 1 : 0;
      if (delta) {
        assert.equal(createHash("sha256").update(result.body).digest("hex"), goldenHashes.split(" ", 1)[0]);
        assert.match(result.headers, new RegExp(`^content-length:\\s*${statementLength}\\s*$`, "im"), requestLine);
      }
      expected += delta;
      console.log(`CASE ${requestLine}, ${withHost ? "with Host" : "without Host"}: 200, +${delta}; baseline HTTP/1.0 behavior.`);
      await waitForCounter();
    }
    const requestLine = `GET ${path} HTTP/1.1`;
    assert.equal((await rawExchange(base, requestLine, false, "gateway")).status, 400, `${requestLine}; no Host`);
    console.log(`CASE ${requestLine}, without Host: 400, +0; README C-13 records Chapter 0's 200, +${path === statement ? 1 : 0}.`);
  }
  for (const method of ["FOO", "get"]) {
    for (const version of ["1.0", "1.1"]) {
      for (const path of [statement, "/missing"]) {
        const requestLine = `${method} ${path} HTTP/${version}`;
        assert.equal((await rawExchange(base, requestLine, true, "gateway")).status, 400, requestLine);
        console.log(`CASE ${requestLine}, with Host: 400, +0; README C-13 records Chapter 0's 405, +0.`);
      }
    }
  }

  const additionalCases = rawCases(new URL(base).host);
  for (const scenario of additionalCases) {
    // API bytes must equal an ordinary GET. HTML is compared by its extracted
    // figures and visible text (D1); the prior press delta has settled.
    const reference = scenario.bodyPath === undefined || scenario.bodyPath.endsWith(".csv") ? undefined
      : scenario.bodyPath.endsWith(".html") ? Buffer.from(await htmlPage(scenario.bodyPath), "utf8")
      : await bytes(base + scenario.bodyPath);
    const result = await rawSocketCase(base, scenario);
    for (const response of result.responses) assertHeaderClass(response.headers, scenario.headers, scenario.name);
    assert.deepEqual(result.responses.map((response) => response.status), expectedStatuses(scenario.status), scenario.name + (scenario.status === "closed" ? ": connection closed without a response byte" : ": one response then connection close"));
    if (scenario.body !== undefined) assert.equal(result.responses[0].body.toString("latin1"), scenario.body, scenario.name + ": error body");
    if (scenario.delta > 0) {
      assert.equal(createHash("sha256").update(result.responses[0].body).digest("hex"), goldenHashes.split(" ", 1)[0], scenario.name);
      assert.match(result.responses[0].headers, /^connection:\s*close\s*$/im, scenario.name);
      assert.match(result.responses[0].headers, new RegExp(`^content-length:\\s*${statementLength}\\s*$`, "im"), scenario.name);
    }
    if (reference !== undefined) {
      if (scenario.bodyPath?.endsWith(".html")) assert.deepEqual(pageFigures(result.responses[0].body.toString("utf8")), pageFigures(reference.toString("utf8")), scenario.name + ": canonical page figures and visible text");
      else assert.deepEqual(result.responses[0].body, reference, scenario.name + ": canonical body bytes");
      assert.match(result.responses[0].headers, scenario.bodyPath?.endsWith(".html") ? /^content-type:\s*text\/html; charset=utf-8\s*$/im : /^content-type:\s*application\/json; charset=utf-8\s*$/im, scenario.name);
    }
    if (scenario.timeout) assert.ok(result.elapsed >= 4_500 && result.elapsed < 7_500, `${scenario.name}: elapsed ${result.elapsed}ms`);
    expected += scenario.delta;
    await waitForCounter();
    console.log(`CASE ${scenario.group} ${scenario.name}: ${scenario.status}, +${scenario.delta}; Chapter 0 ${scenario.baselineStatus}, +${scenario.baselineDelta}.`);
  }
  console.log(`PASS: ${additionalCases.length} raw contract/C-13/C-14 cases matched their expected statuses and press deltas.`);
  console.log("NOTE the C-13 half-close cases send their FIN immediately after the request, and only that is pinned. A FIN after the gateway has finished the response leaves a normal response; a FIN in between races the forward upstream, so the connection can close with zero bytes after the request was served (a CSV +1 with no response, inferred, not probed). That delayed-FIN race is not pinned.");

  for (const path of ["/M/M001/2026-07.csv", "/m/m001/2026-07.csv", "/m/M001/2026-07.CSV", "/m/M001/2026-07.csv/", "/m/M999/2026-07.csv", "/m/M001/2026-13.csv", "/m/M001/./2026-07.csv", "/m/M001/../M001/2026-07.csv", "/m//M001/2026-07.csv", "/m%2fM001/2026-07.csv", "/m%2FM001/2026-07.csv", "/m%5cM001/2026-07.csv", "/healthz", "/readyz"]) {
    assert.equal((await rawStatus(base, path)).status, 404, path);
    console.log(`CASE ${path}: +0; not an existing, exactly allow-listed statement path (404).`);
  }
  // The same variants of the two JSON routes (Chapter 3 moved /api/ behind the
  // Knative activator). Chapter 0 answers 404 "not found\n" to each, measured
  // on the frozen baseline; the press delta is checked by the final counter.
  const jsonVariants = [
    "/API/periods.json", "/api/PERIODS.json", "/api/periods.JSON", "/api/periods.json/", "/api/./periods.json", "/./api/periods.json", "/api/../api/periods.json",
    "//api/periods.json", "/api//periods.json", "/api%2fperiods.json", "/api%2Fperiods.json", "/api%5cperiods.json", "/api/periods%2ejson",
    "/API/m/M001/2026-07/summary.json", "/api/M/M001/2026-07/summary.json", "/api/m/m001/2026-07/summary.json", "/api/m/M001/2026-07/SUMMARY.json",
    "/api/m/M001/2026-07/summary.JSON", "/api/m/M001/2026-07/summary.json/", "/api/m/M001/2026-13/summary.json", "/api/m/M001/./2026-07/summary.json",
    "/api/m/M001/../M001/2026-07/summary.json", "/api/m//M001/2026-07/summary.json", "//api/m/M001/2026-07/summary.json", "/api/m%2fM001/2026-07/summary.json",
    "/api/m%2FM001/2026-07/summary.json", "/api/m%5cM001/2026-07/summary.json", "/api/m/M001/2026-07%2fsummary.json",
  ];
  for (const path of jsonVariants) {
    const { status, body } = await rawStatus(base, path);
    assert.deepEqual({ status, body }, { status: 404, body: "not found\n" }, path);
    console.log(`CASE ${path}: +0; not an exactly allow-listed JSON path (404, as Chapter 0).`);
  }
  for (const extension of ["html", "csv"]) {
    for (const authority of [new URL(base).host, "evil.example"]) {
      const target = `http://${authority}/m/M001/2026-07.${extension}`;
      assert.equal((await rawStatus(base, target, "GET", "gateway")).status, 404, target);
      console.log(`CASE absolute-form ${target}: 404, +0; ingress HTTP/1 codec leaves a non-relative target for rejection.`);
    }
    const target = `/m/M001/2026-07.${extension}#frag`;
    assert.equal((await rawStatus(base, target, "GET", "gateway")).status, 400, target);
    console.log(`CASE fragment ${target}: 400, +0; README C-12 records Chapter 0's 404 versus gateway rejection.`);
    const queryFragment = `/m/M001/2026-07.${extension}?q=x#frag`;
    assert.equal((await rawStatus(base, queryFragment, "GET", "gateway")).status, 400, queryFragment);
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

if (import.meta.main) {
  try { await main(); }
  catch (error: unknown) { console.log(error); process.exitCode = 1; }
}
