import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { feeFor, Figures, parseJson, parseMerchants, parseTransactions, settlementDate, statementCsv, stringifyJson, summarize } from "./index.ts";

const repository = new URL("../../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, repository), "utf8");

test("merchant ordering uses ASCII code units independent of host locale", () => {
  const input = "merchant_id,merchant_name,agency_id,agency_name,distributor_id,distributor_name,fee_bp\n"
    + ["Ma", "M_", "MA"].map((id) => `${id},Name,A001,Agency,D001,Distributor,100\n`).join("");
  assert.deepEqual(parseMerchants(input).map((merchant) => merchant.merchant_id), ["MA", "M_", "Ma"]);
});

test("all 54 statements, summary and source bytes match the frozen golden files", () => {
  if (!existsSync(new URL("baseline/data/merchants.csv", repository)) || !existsSync(new URL("baseline/data/transactions.csv", repository))) {
    execFileSync("perl", [fileURLToPath(new URL("baseline/button.pl", repository)), "generate"]);
  }
  const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
  assert.equal(["merchants.csv", "transactions.csv"].map((file) => `${sha(read(`baseline/data/${file}`))}  data/${file}\n`).join(""), read("golden/data.sha256"));
  const merchants = parseMerchants(read("baseline/data/merchants.csv"));
  const figures = new Figures();
  for (const m of merchants) figures.registerMerchant(m.merchant_id, m.fee_bp);
  for (const t of parseTransactions(read("baseline/data/transactions.csv"))) figures.record(t);
  let hashes = "";
  let summary = "merchant_id\tperiod\ttransactions\tamount\tfee\tpayout\n";
  let count = 0;
  for (const m of merchants) {
    for (const period of figures.periods()) {
      const days = figures.days(m.merchant_id, period);
      const s = summarize(days);
      assert.deepEqual(parseJson(stringifyJson({ merchant_id: m.merchant_id, period, ...s })), parseJson(read(`baseline/out/api/m/${m.merchant_id}/${period}/summary.json`)));
      assert.deepEqual(parseJson(stringifyJson(days)), parseJson(read(`baseline/out/api/m/${m.merchant_id}/${period}/daily.json`)));
      hashes += `${sha(statementCsv(days))}  m/${m.merchant_id}/${period}.csv\n`;
      summary += `${m.merchant_id}\t${period}\t${s.transactions}\t${s.amount}\t${s.fee}\t${s.payout}\n`;
      count++;
    }
  }
  assert.equal(count, 54);
  assert.equal(hashes, read("golden/statements.sha256"));
  assert.equal(summary, read("golden/summary.tsv"));
});

test("per-transaction truncation, cross-month settlement, empty periods and out-of-order rates", () => {
  assert.equal(feeFor(101n, 150), 1n);
  assert.equal(feeFor(101n, 150) * 2n, 2n);
  assert.equal(feeFor(202n, 150), 3n);
  assert.equal(settlementDate("2026-07-30"), "2026-08-01");
  assert.equal(settlementDate("2028-02-28"), "2028-03-01");
  assert.throws(() => feeFor(-1n, 350));
  const figures = new Figures();
  const transaction = { tx_id: "T0000001", merchant_id: "M001", date: "2026-07-30", time: "00:00:00", method: "card" as const, status: "approved" as const, amount: 101n };
  figures.record(transaction);
  assert.equal(figures.complete, false);
  figures.record({ ...transaction, status: "cancelled" });
  figures.registerMerchant("M001", 150);
  assert.equal(figures.complete, true);
  assert.deepEqual(figures.periods(), ["2026-07"]);
  assert.deepEqual(summarize(figures.days("M001", "2026-07")), { transactions: 1, amount: 101n, fee: 1n, payout: 100n });
  assert.equal(statementCsv(figures.days("M001", "2026-08")), "date,settlement_date,transactions,amount,fee,payout\nTOTAL,,0,0,0,0\n");
});

test("amounts, per-transaction fees, daily and period totals remain exact beyond binary64 integers", () => {
  const figures = new Figures();
  figures.registerMerchant("M001", 330);
  for (const date of ["2026-07-30", "2026-07-31"]) figures.record({ tx_id: "T0000001", merchant_id: "M001", date, time: "00:00:00", method: "card", status: "approved", amount: 9_007_199_254_740_993n });
  assert.deepEqual(summarize(figures.days("M001", "2026-07")), { transactions: 2, amount: 18_014_398_509_481_986n, fee: 594_475_150_812_904n, payout: 17_419_923_358_669_082n });
  assert.match(statementCsv(figures.days("M001", "2026-07")), /TOTAL,,2,18014398509481986,594475150812904,17419923358669082\n$/);
});
