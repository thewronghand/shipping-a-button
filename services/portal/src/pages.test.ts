import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Figures, parseMerchants, parseTransactions, summarize } from "@acme/kernel";
import type { Counter } from "@acme/kernel";
import { beaconScript, escapeHtml, indexPage, periodPage, redirectPage } from "./pages.ts";
import { route } from "./routes.ts";

const repository = new URL("../../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, repository), "utf8");

test("all portal pages preserve baseline HTML/CSS, figures and links", () => {
  if (!existsSync(new URL("baseline/out/index.html", repository))) execFileSync("perl", [fileURLToPath(new URL("baseline/button.pl", repository)), "build"]);
  const merchants = parseMerchants(read("baseline/data/merchants.csv"));
  const figures = new Figures();
  for (const m of merchants) figures.registerMerchant(m.merchant_id, m.fee_bp);
  for (const t of parseTransactions(read("baseline/data/transactions.csv"))) figures.record(t);
  const counter = JSON.parse(read("baseline/out/api/counter.json")) as Counter & { counted_at: string };
  const normalize = (html: string): string => html.replace(beaconScript, "")
    .replace("Chapter 1: services, graphs and a service mesh.", "Chapter 0: one Perl script and a cron job.")
    .replace("Counted from the event log", "Counted from the access log");
  assert.equal(normalize(indexPage(merchants)), read("baseline/out/index.html"));
  for (const m of merchants) {
    assert.equal(normalize(redirectPage("2026-09.html")), read(`baseline/out/m/${m.merchant_id}/index.html`));
    for (const period of figures.periods()) {
      const days = figures.days(m.merchant_id, period);
      assert.equal(normalize(periodPage(m, period, figures.periods(), days, summarize(days), counter, counter.counted_at)), read(`baseline/out/m/${m.merchant_id}/${period}.html`));
    }
  }
});

test("routing is a raw, case-sensitive allow-list", () => {
  for (const path of ["/", "/index.html", "/m/M001", "/m/M001/", "/m/M001/index.html", "/m/M001/2026-07.html", "/api/counter.json", "/api/m/M001/2026-07/daily.json"]) assert.ok(route(path), path);
  for (const path of ["/M/M001/", "/m/m001/", "/m/M001/2026-07.HTML", "/m/M0001/", "/m/M001/./2026-07.html", "/m/M001/../", "//", "/api/COUNTER.json", "/api/m/M001/2026-07/daily.JSON", "/m/M001/2026-07.csv"]) assert.equal(route(path), undefined, path);
  assert.equal(escapeHtml('<a href="x">&'), "&lt;a href=&quot;x&quot;&gt;&amp;");
  assert.equal(beaconScript.includes("page-viewed"), false);
  assert.equal(beaconScript.includes("period-selected"), false);
  assert.ok(beaconScript.includes("sendBeacon('/i/button-hovered'"));
  assert.equal(beaconScript.includes("button-pressed"), false);
});
