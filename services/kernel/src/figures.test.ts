import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { feeFor, Figures, parseMerchants, parseTransactions, settlementDate, statementCsv, summarize } from "./index.ts";

const repository = new URL("../../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, repository), "utf8");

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
  assert.equal(feeFor(101, 150), 1);
  assert.equal(feeFor(101, 150) * 2, 2);
  assert.equal(feeFor(202, 150), 3);
  assert.equal(settlementDate("2026-07-30"), "2026-08-01");
  assert.equal(settlementDate("2028-02-28"), "2028-03-01");
  assert.throws(() => feeFor(Number.MAX_SAFE_INTEGER, 350));
  const figures = new Figures();
  const transaction = { tx_id: "T0000001", merchant_id: "M001", date: "2026-07-30", time: "00:00:00", method: "card" as const, status: "approved" as const, amount: 101 };
  figures.record(transaction);
  assert.equal(figures.complete, false);
  figures.record({ ...transaction, status: "cancelled" });
  figures.registerMerchant("M001", 150);
  assert.equal(figures.complete, true);
  assert.deepEqual(figures.periods(), ["2026-07"]);
  assert.deepEqual(summarize(figures.days("M001", "2026-07")), { transactions: 1, amount: 101, fee: 1, payout: 100 });
  assert.equal(statementCsv(figures.days("M001", "2026-08")), "date,settlement_date,transactions,amount,fee,payout\nTOTAL,,0,0,0,0\n");
});
