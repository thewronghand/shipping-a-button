import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { NextConfig } from "next";
import type { Day, Merchant } from "@acme/kernel";
import { httpServers, json, writeResponse } from "@acme/kernel/http";
import { staticAssets } from "./assets.ts";
import { contextHeader, lookup } from "./context.ts";
import { portalFront } from "./front.ts";
import { pageFigures } from "../../../tools/parity.ts";

// portal-leptos is played by the markup contract's golden fragments
// (testdata/contract/markup.json, from the design system's components) for
// the data below.
const markup = JSON.parse(readFileSync(new URL("../../../testdata/contract/markup.json", import.meta.url), "utf8")) as Record<string, { name: string; html: string }[]>;
const golden = (group: string, name: string): string => {
  const found = markup[group].find((fixture) => fixture.name === name);
  assert.ok(found, `${group} ${name}`);
  return found.html;
};

// The pre-head 502 against the real portal-next build, not a fake render. No
// downstream fault reaches that branch (the shell is flushed before any hole
// read), so the hole failure is injected by calling abort() before Next runs.
// It needs `next build`; without a build the test is skipped and says so.
const built = new URL("../.next/required-server-files.json", import.meta.url);

const merchant: Merchant = {
  merchant_id: "M001", merchant_name: "Shop", agency_id: "A01", agency_name: "Agency",
  distributor_id: "D01", distributor_name: "Distributor", fee_bp: 150,
};
// Three days, one of them past 2^53, so the rendered figures exercise BigInt.
const daily: Day[] = [
  { date: "2026-07-01", settlement_date: "2026-07-03", transactions: 2, amount: 3_000n, fee: 45n, payout: 2_955n },
  { date: "2026-07-02", settlement_date: "2026-07-06", transactions: 1, amount: 9_007_199_254_740_993n, fee: 135_107_988_821_114n, payout: 8_872_091_265_919_879n },
  { date: "2026-07-03", settlement_date: "2026-07-07", transactions: 1, amount: 1_000n, fee: 15n, payout: 985n },
];

// Parity's figures for the healthy render, captured from the Chapter 2 build
// (bc7224c, before the design system and the chart) with the data above.
// The Chapter 3 render must extract to exactly the same figures.
const expectedFigures = {
  title: "Shop — Settlement 2026-07",
  h1: "Shop",
  crumb: "Distributor › Agency › M001 · fee rate 1.50%",
  nav: { text: "Period: 2026-062026-07 · all merchants", links: ["2026-06.html", "../../"] },
  headings: ["Settlement summary — 2026-07", "Daily breakdown"],
  headerRows: [["Transactions", "Amount (KRW)", "Fees (KRW)", "Expected payout (KRW)"], ["Date", "Settles on", "Transactions", "Amount", "Fees", "Payout"]],
  summary: [["4", "9,007,199,254,744,993", "135,107,988,821,174", "8,872,091,265,923,819"]],
  daily: [
    ["2026-07-01", "2026-07-03", "2", "3,000", "45", "2,955"],
    ["2026-07-02", "2026-07-06", "1", "9,007,199,254,740,993", "135,107,988,821,114", "8,872,091,265,919,879"],
    ["2026-07-03", "2026-07-07", "1", "1,000", "15", "985"],
  ],
  merchants: [],
  button: { class: "button", href: "2026-07.csv", download: "acme-statement-M001-2026-07.csv", text: "Download settlement statement (CSV)" },
  counter: "This button has been pressed N times for this merchant, N times in total. (Counted from the log at <CLOCK>.)",
  visible: [
    "Shop", "Distributor", "›", "Agency", "›", "M001", "·", "fee", "rate", "1.50%", "Period:", "2026-06", "2026-07", "·", "all", "merchants",
    "Settlement", "summary", "—", "2026-07", "Transactions", "Amount", "(KRW)", "Fees", "(KRW)", "Expected", "payout", "(KRW)",
    "4", "9,007,199,254,744,993", "135,107,988,821,174", "8,872,091,265,923,819", "Download", "settlement", "statement", "(CSV)", "[counter]",
    "Daily", "breakdown", "Date", "Settles", "on", "Transactions", "Amount", "Fees", "Payout",
    "2026-07-01", "2026-07-03", "2", "3,000", "45", "2,955",
    "2026-07-02", "2026-07-06", "1", "9,007,199,254,740,993", "135,107,988,821,114", "8,872,091,265,919,879",
    "2026-07-03", "2026-07-07", "1", "1,000", "15", "985",
  ],
};

// The daily chart (S-03): server-rendered SVG of integer bars beside the
// table, no text inside, and a canvas with the same role and label that stays
// hidden until a WebGPU frame succeeds in the browser. Heights are BigInt
// shares of the largest payout (2^53 + 1 dominates, so the other two days
// truncate to 0).
function assertChartContract(html: string): void {
  const chart = /<div class="chart">([\s\S]*?)<\/div>/.exec(html)?.[1];
  assert.ok(chart !== undefined, "chart rendered");
  const label = /^<svg role="img" aria-label="([^"]+)" viewBox="0 0 30 160" preserveAspectRatio="none" fill="currentColor">/.exec(chart)?.[1];
  assert.ok(label !== undefined, "labelled SVG first");
  assert.deepEqual([...chart.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"><\/rect>/g)].map((m) => m.slice(1).map(Number)), [[1, 160, 8, 0], [11, 0, 8, 160], [21, 160, 8, 0]]);
  assert.equal(chart.replace(/<[^>]*>/g, ""), "", "no text inside the chart");
  // The canvas that replaces the SVG carries the same role and label.
  assert.ok(chart.endsWith(`<canvas hidden="" role="img" aria-label="${label}"></canvas>`), "hidden, labelled canvas last");
  // Tokens and component styles arrive as one stylesheet of the build.
  assert.match(html, /<link rel="stylesheet" href="\/_next\/static\/chunks\/[\w-]+\.css"/);
}

// Undoes HTTP/1.1 chunked framing of a complete response body.
function unchunk(body: string): string {
  let rest = body;
  let out = "";
  for (;;) {
    const line = rest.indexOf("\r\n");
    const size = parseInt(rest.slice(0, line), 16);
    if (size === 0) return out;
    out += rest.slice(line + 2, line + 2 + size);
    rest = rest.slice(line + 2 + size + 2);
  }
}

const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

function exchange(base: string, version: "1.0" | "1.1"): Promise<{ text: string; ending: string }> {
  return new Promise((resolve) => {
    const socket = connect(Number(new URL(base).port), "127.0.0.1", () => socket.write(`GET /m/M001/2026-07.html HTTP/${version}\r\nHost: x\r\n\r\n`));
    let text = "";
    let ending = "close without FIN";
    socket.on("data", (chunk: Buffer) => { text += chunk.toString("latin1"); });
    socket.on("end", () => { ending = "FIN"; });
    socket.on("error", (error: NodeJS.ErrnoException) => { ending = error.code ?? "error"; });
    socket.on("close", () => resolve({ text, ending }));
  });
}

// The timeout keeps a stuck setup (Next failing to prepare) from holding up
// `bun run test` and up.sh.
test("real Next build: a hole failure before the head was committed answers Chapter 1's 502 and publishes nothing", { skip: existsSync(built) ? false : "portal-next is not built (run next build)", timeout: 60_000 }, async () => {
  const downstream = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "";
      if (url === "/internal/m/M001") await json(response, merchant);
      else if (url === "/internal/periods") await json(response, { periods: ["2026-06", "2026-07"] });
      else if (url === "/internal/m/M001/2026-07/summary") await json(response, { html: golden("summaries", "beyond-2^53") });
      else if (url === "/internal/m/M001/2026-07/daily") await json(response, { html: golden("dailies", "beyond-2^53"), days: daily.map(({ payout }) => ({ payout })) });
      else if (url === "/internal/m/M001/2026-07/counter") await json(response, { html: golden("counters", "pressed") });
      else await writeResponse(response, 404, "not found\n");
    })();
  });
  const backend = await listen(downstream);
  let application: Server | undefined;
  let app: ReturnType<typeof import("next").default> | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const dir = fileURLToPath(new URL("..", import.meta.url));
    const { config } = JSON.parse(readFileSync(built, "utf8")) as { config: NextConfig };
    process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
    const next = createRequire(import.meta.url)("next") as typeof import("next").default;
    app = next({ dev: false, dir, conf: config });
    await app.prepare();
    const render = app.getRequestHandler();
    const state = { preHead: false };
    const sent: string[] = [];
    const handler = portalFront({ hierarchy: backend, settlement: backend, leptos: backend }, async () => true,
      async (topic) => { sent.push(topic); }, (request, response) => {
        if (state.preHead) lookup(String(request.headers[contextHeader]))?.abort(new Error("injected hole failure"));
        return render(request, response);
      }, staticAssets(fileURLToPath(new URL("../.next/static", import.meta.url))));
    const servers = httpServers(handler, () => true);
    application = servers.application;
    const { drain } = servers;
    const base = await listen(application);
    // Control: the same handler renders the real page to completion, and
    // parity reads the same figures from it as from the Chapter 2 build.
    const healthy = await exchange(base, "1.1");
    assert.match(healthy.text, /^HTTP\/1\.1 200 OK\r\n/);
    assert.match(healthy.text, /<\/html>\r\n0\r\n\r\n$/);
    const html = Buffer.from(unchunk(healthy.text.slice(healthy.text.indexOf("\r\n\r\n") + 4)), "latin1").toString("utf8");
    assert.deepEqual(pageFigures(html), expectedFigures);
    assertChartContract(html);
    await drain();
    assert.equal(sent.length, 2);
    sent.length = 0;

    state.preHead = true;
    for (const version of ["1.1", "1.0"] as const) {
      const failed = await exchange(base, version);
      assert.equal(failed.ending, "FIN", version);
      const [head, body] = failed.text.split("\r\n\r\n", 2);
      assert.match(head, /^HTTP\/1\.1 502 Bad Gateway\r\n/, version);
      assert.deepEqual(head.split("\r\n").slice(1).map((line) => line.split(":")[0].toLowerCase()).sort(), ["connection", "content-length", "content-type", "date"], version);
      assert.equal(body, "bad gateway\n", version);
    }
    // Next's render must settle so a drain is not held up.
    await Promise.race([drain(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("handler did not finish")), 5_000); })]);
    assert.deepEqual(sent, []);
  } finally {
    clearTimeout(timer);
    await Promise.all([application, downstream].filter((server) => server !== undefined).map(close));
    await app?.close();
  }
});
