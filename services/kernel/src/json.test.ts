import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeEvent, parseJson, parseMoney, stringifyJson, topics } from "./index.ts";
import { publishEvent } from "./kafka.ts";

test("BigInt JSON uses exact unquoted integer tokens and preserves number/string types elsewhere", () => {
  const value = { amount: 9_007_199_254_740_993n, fee: 1n, payout: 9_007_199_254_740_992n, transactions: 2, text: "9007199254740993", nested: [{ amount: 0n }] };
  const expected = '{"amount":9007199254740993,"fee":1,"payout":9007199254740992,"transactions":2,"text":"9007199254740993","nested":[{"amount":0}]}';
  assert.equal(stringifyJson(value), expected);
  assert.deepEqual(parseJson(expected), value);
  for (const token of ['"1"', '1.5', 'null', '1e3', 'true', '{}']) assert.throws(() => parseJson(`{"amount":${token}}`), /integer/);
  for (const text of ["-1", "1.5", "1e3", "", "01"]) assert.throws(() => parseMoney(text), /integer/);
});

test("Kafka transaction publication and event decoding preserve money beyond 2^53 exactly", async () => {
  const wire = '{"schema_version":1,"event_id":"transaction:T0000001","type":"TransactionRecorded","tx_id":"T0000001","merchant_id":"M001","date":"2026-07-01","time":"00:00:00","method":"card","status":"approved","amount":9007199254740993}';
  const event = decodeEvent(topics.transactions, wire);
  assert.ok(event.type === "TransactionRecorded");
  assert.equal(event.amount, 9_007_199_254_740_993n);
  await publishEvent({ send: async ({ messages }) => { assert.equal(messages[0].value, wire); return []; } }, topics.transactions, event, "M001");
  assert.throws(() => decodeEvent(topics.transactions, wire.replace("9007199254740993", "-1")), /nonnegative/);
});
