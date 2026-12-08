// Chapter 5 (S-06): the contract golden files in testdata/contract/, which
// tools/contract.test.ts (TypeScript) and rust/kernel/tests/contract.rs
// (Rust) both check, so the two kernels cannot drift. Everything here comes
// from the TypeScript kernel: its serialiser, decoder, figures, error map and
// topic settings. The event a producer publishes is what reaches Kafka, key
// order included; decodeEvent's own order is recorded as `decoded`. The events
// TypeScript still produces (portal-next's page beacons) come from that
// producer's code and the kernel's publishEvent. The others are produced only
// by the Rust services now, whose tests pin these bytes and keys (rust/ingest,
// rust/button, rust/interactions); they stay here as the literals the
// TypeScript producers published before Chapter 5. markup.json is the markup
// contract between the React design system and rust/portal-leptos
// (tools/markup-golden.ts).
// Usage: node tools/contract-golden.ts [directory]   (default testdata/contract)
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { errorBody, upstreamStatus } from "../services/kernel/src/errors.ts";
import { decodeEvent, feeFor, Figures, inputCounts, settlementDate, statementCsv, stringifyJson, summarize, topics } from "../services/kernel/src/index.ts";
import type { BeaconEvent, ButtonPressed, Counter, EdgeEvent, Event, NodeEvent, Topic, Transaction, TransactionEvent } from "../services/kernel/src/index.ts";
import { publishEvent, topicConfiguration } from "../services/kernel/src/kafka.ts";
import { beaconEvent } from "../services/portal-next/src/front.ts";
import { markupGolden } from "./markup-golden.ts";

// JSON for people to read: two-space indentation, money as exact integers.
const raw = (JSON as typeof JSON & { rawJSON(text: string): unknown }).rawJSON;
const pretty = (value: unknown): string => JSON.stringify(value, (_key: string, entry: unknown) => typeof entry === "bigint" ? raw(entry.toString()) : entry, 2) + "\n";

const eventId = "00000000-0000-4000-8000-000000000001";
const occurredAt = "2026-10-21T00:00:00.000Z";

interface EventCase {
  name: string;
  topic: Topic;
  key: string;
  event: Event;
  // false: not what a producer writes (decoding input only).
  producer: boolean;
}

// Rust ingest (TypeScript's services/ingest before Chapter 5): its node, edge
// and transaction literals and keys.
const distributor: NodeEvent = { schema_version: 1, event_id: "node:D01", type: "DistributorRegistered", distributor_id: "D01", name: "Willow Distribution" };
const agency: NodeEvent = { schema_version: 1, event_id: "node:A01", type: "AgencyRegistered", agency_id: "A01", name: "Willow Agency" };
const merchant: NodeEvent = { schema_version: 1, event_id: "node:M001", type: "MerchantRegistered", merchant_id: "M001", name: "Cobalt Bicycles", fee_bp: 330 };
// Every character JSON.stringify escapes, and some it leaves alone.
const escaped: NodeEvent = { schema_version: 1, event_id: "node:M002", type: "MerchantRegistered", merchant_id: "M002", name: "\"Q\" \\ / \b\f\n\r\t \u0000\u001f\u007f é 한   😀", fee_bp: 0 };
const agencyEdge: EdgeEvent = { schema_version: 1, event_id: "edge:D01:A01", type: "EdgeAdded", parent_id: "D01", child_id: "A01" };
const merchantEdge: EdgeEvent = { schema_version: 1, event_id: "edge:A01:M001", type: "EdgeAdded", parent_id: "A01", child_id: "M001" };
const transaction = (fields: Transaction): TransactionEvent => ({ ...fields, schema_version: 1, event_id: `transaction:${fields.tx_id}`, type: "TransactionRecorded" });
const large = transaction({ tx_id: "T0000001", merchant_id: "M001", date: "2026-07-01", time: "00:00:00", method: "card", status: "approved", amount: 9_007_199_254_740_993n });
const cancelled = transaction({ tx_id: "T0000002", merchant_id: "M001", date: "2026-07-31", time: "23:59:59", method: "easypay", status: "cancelled", amount: 0n });
// Rust button (TypeScript's services/button before Chapter 5).
const pressed: ButtonPressed = { schema_version: 1, event_id: eventId, type: "ButtonPressed", merchant_id: "M001", period: "2026-07", occurred_at: occurredAt };
// Rust interactions (TypeScript's services/interactions before Chapter 5):
// `{ ..., occurred_at, ...context }`, as portal-next's beaconEvent.
const beacon = (type: BeaconEvent["type"], context: { merchant_id?: string; period?: string }): BeaconEvent => ({ schema_version: 1, event_id: eventId, type, occurred_at: occurredAt, ...context });
// ingest's node key rule.
const nodeKey = (event: NodeEvent | EdgeEvent): string => "merchant_id" in event ? event.merchant_id : "child_id" in event ? event.child_id : event.event_id;

// portal-next's page beacons (services/portal-next/src/front.ts), keyed as
// portalFront publishes them, through the kernel's publishEvent.
async function pageBeacon(name: string, type: "PageViewed" | "PeriodSelected", context: { merchant_id?: string; period?: string }): Promise<EventCase> {
  const topic = type === "PageViewed" ? topics["page-viewed"] : topics["period-selected"];
  const event = beaconEvent(type, context, eventId, occurredAt);
  const sent: { key: string; value: string }[] = [];
  await publishEvent({
    send: async ({ messages }) => {
      for (const { key, value } of messages) sent.push({ key: String(key), value: String(value) });
      return [];
    },
  }, topic, event, context.merchant_id);
  if (sent.length !== 1 || sent[0].value !== stringifyJson(event)) throw new Error(`${name}: unexpected publication`);
  return { name, topic, key: sent[0].key, event, producer: true };
}

const eventCases = async (): Promise<EventCase[]> => [
  { name: "DistributorRegistered", topic: topics.nodes, key: nodeKey(distributor), event: distributor, producer: true },
  { name: "AgencyRegistered", topic: topics.nodes, key: nodeKey(agency), event: agency, producer: true },
  { name: "MerchantRegistered", topic: topics.nodes, key: nodeKey(merchant), event: merchant, producer: true },
  { name: "MerchantRegistered-escaping", topic: topics.nodes, key: nodeKey(escaped), event: escaped, producer: true },
  { name: "EdgeAdded-agency", topic: topics.edges, key: nodeKey(agencyEdge), event: agencyEdge, producer: true },
  { name: "EdgeAdded-merchant", topic: topics.edges, key: nodeKey(merchantEdge), event: merchantEdge, producer: true },
  { name: "TransactionRecorded", topic: topics.transactions, key: large.merchant_id, event: large, producer: true },
  { name: "TransactionRecorded-cancelled", topic: topics.transactions, key: cancelled.merchant_id, event: cancelled, producer: true },
  // kernel/src/json.test.ts's wire: decodeEvent's key order, as a consumer may meet it.
  { name: "TransactionRecorded-decoded-order", topic: topics.transactions, key: large.merchant_id, event: decodeEvent(topics.transactions, stringifyJson(large)), producer: false },
  { name: "ButtonPressed", topic: topics.pressed, key: pressed.merchant_id, event: pressed, producer: true },
  await pageBeacon("PageViewed-index", "PageViewed", {}),
  await pageBeacon("PageViewed-merchant", "PageViewed", { merchant_id: "M001" }),
  await pageBeacon("PeriodSelected", "PeriodSelected", { merchant_id: "M001", period: "2026-07" }),
  { name: "ButtonHovered", topic: topics["button-hovered"], key: "M001", event: beacon("ButtonHovered", { merchant_id: "M001", period: "2026-07" }), producer: true },
  { name: "ButtonHovered-empty", topic: topics["button-hovered"], key: eventId, event: beacon("ButtonHovered", {}), producer: true },
  { name: "ButtonHovered-period", topic: topics["button-hovered"], key: eventId, event: beacon("ButtonHovered", { period: "2026-07" }), producer: true },
];

// Wire texts decodeEvent refuses; the Rust decoder must refuse each too.
const wire = (event: Event, change: Record<string, unknown>): string => stringifyJson({ ...event, ...change });
const rejectedCases: { topic: Topic; wire: string }[] = [
  { topic: topics.nodes, wire: wire(distributor, { schema_version: 2 }) },
  { topic: topics.nodes, wire: wire(distributor, { name: undefined }) },
  { topic: topics.nodes, wire: wire(distributor, { distributor_id: "D1" }) },
  { topic: topics.nodes, wire: wire(agency, { agency_id: "D01" }) },
  { topic: topics.nodes, wire: wire(merchant, { merchant_id: "m001" }) },
  { topic: topics.nodes, wire: wire(merchant, { fee_bp: -1 }) },
  { topic: topics.nodes, wire: wire(merchant, { fee_bp: 1.5 }) },
  { topic: topics.nodes, wire: wire(merchant, { fee_bp: "330" }) },
  { topic: topics.nodes, wire: wire(merchant, { type: "MerchantRenamed" }) },
  { topic: topics.edges, wire: wire(agencyEdge, { child_id: "M001" }) },
  { topic: topics.edges, wire: wire(merchantEdge, { parent_id: "A01", child_id: "A02" }) },
  { topic: topics.edges, wire: wire(distributor, {}) },
  { topic: topics.transactions, wire: wire(large, { amount: -1n }) },
  { topic: topics.transactions, wire: '{"tx_id":"T0000001","merchant_id":"M001","date":"2026-07-01","time":"00:00:00","method":"card","status":"approved","amount":1.5,"schema_version":1,"event_id":"x","type":"TransactionRecorded"}' },
  { topic: topics.transactions, wire: wire(large, { amount: "100" }) },
  { topic: topics.transactions, wire: wire(large, { amount: undefined }) },
  { topic: topics.transactions, wire: wire(large, { method: "cash" }) },
  { topic: topics.transactions, wire: wire(large, { status: "pending" }) },
  { topic: topics.transactions, wire: wire(large, { date: "2026-7-01" }) },
  { topic: topics.transactions, wire: wire(large, { tx_id: "T1" }) },
  { topic: topics.pressed, wire: wire(pressed, { period: "2026-7" }) },
  { topic: topics.pressed, wire: wire(pressed, { occurred_at: undefined }) },
  { topic: topics.pressed, wire: wire(pressed, { event_id: 1 }) },
  // parseJson refuses a non-integer money member anywhere.
  { topic: topics.pressed, wire: wire(pressed, { fee: 1.5 }) },
  { topic: topics.pressed, wire: wire(pressed, { type: "PageViewed" }) },
  { topic: topics["page-viewed"], wire: wire(pressed, {}) },
  { topic: topics["button-hovered"], wire: wire(beacon("ButtonHovered", {}), { merchant_id: null }) },
  { topic: topics["button-hovered"], wire: wire(beacon("ButtonHovered", {}), { period: "2026-07-01" }) },
  { topic: topics["button-hovered"], wire: wire(beacon("PageViewed", {}), {}) },
  { topic: topics.pressed, wire: "[]" },
  { topic: topics.pressed, wire: "null" },
  { topic: topics.pressed, wire: "{" },
];

// A ledger in arrival order: a transaction before its merchant's rate, a
// cancelled one, a cross-month settlement and money beyond 2^53.
type LedgerStep = { register: { merchant_id: string; fee_bp: number } } | { record: Transaction };
const tx = (tx_id: string, merchant_id: string, date: string, status: Transaction["status"], amount: bigint): Transaction => ({ tx_id, merchant_id, date, time: "12:00:00", method: "card", status, amount });
const ledger: LedgerStep[] = [
  { record: tx("T0000001", "M001", "2026-07-30", "approved", 101n) },
  { record: tx("T0000002", "M001", "2026-07-30", "cancelled", 101n) },
  { register: { merchant_id: "M001", fee_bp: 150 } },
  { record: tx("T0000003", "M001", "2026-07-31", "approved", 202n) },
  { record: tx("T0000004", "M001", "2026-08-01", "approved", 9_007_199_254_740_993n) },
  { register: { merchant_id: "M002", fee_bp: 330 } },
  { record: tx("T0000005", "M002", "2026-07-01", "approved", 9_007_199_254_740_993n) },
  { record: tx("T0000006", "M002", "2026-07-01", "approved", 9_007_199_254_740_993n) },
  { record: tx("T0000007", "M002", "2026-07-02", "approved", 0n) },
];

function figuresGolden(): unknown {
  const figures = new Figures();
  for (const step of ledger) {
    if ("register" in step) figures.registerMerchant(step.register.merchant_id, step.register.fee_bp);
    else figures.record(step.record);
  }
  // settlement's bodies (the kernel's json(): + "\n"; Rust settlement now).
  const statements = ["M001", "M002"].flatMap((merchant_id) => figures.periods().map((period) => {
    const days = figures.days(merchant_id, period);
    return {
      merchant_id, period,
      summary: stringifyJson({ merchant_id, period, ...summarize(days) }) + "\n",
      daily: stringifyJson(days) + "\n",
      statement: statementCsv(days),
    };
  }));
  // counter's body (its projection's increments; Rust counter now).
  const presses = ["M002", "M001", "M002", "M010"];
  const counter: Counter = { total: 0, by_merchant: {} };
  for (const merchant_id of presses) {
    counter.total++;
    counter.by_merchant[merchant_id] = (counter.by_merchant[merchant_id] ?? 0) + 1;
  }
  return {
    fees: ([[0n, 150], [101n, 150], [202n, 150], [9_999n, 1], [10_000n, 1], [9_007_199_254_740_993n, 330], [1n, 10_000], [3n, 12_345]] as const)
      .map(([amount, fee_bp]) => ({ amount, fee_bp, fee: feeFor(amount, fee_bp) })),
    settlement_dates: ["2026-07-30", "2026-07-31", "2026-12-31", "2028-02-28", "2026-02-30", "2026-04-31"].map((date) => ({ date, settlement_date: settlementDate(date) })),
    ledger,
    complete: figures.complete,
    periods: stringifyJson({ periods: figures.periods() }) + "\n",
    statements,
    counter: { presses, body: stringifyJson(counter) + "\n" },
  };
}

export async function goldenFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const events = (await eventCases()).map(({ name, topic, key, event, producer }) => {
    const file = `events/${name}.json`;
    // The Kafka message value, byte for byte (no trailing newline).
    files.set(file, stringifyJson(event));
    return { file, topic, key, producer, type: event.type, decoded: decodeEvent(topic, stringifyJson(event)) };
  });
  files.set("events.json", pretty(events));
  files.set("rejected.json", pretty(rejectedCases.map(({ topic, wire: text }) => {
    try { decodeEvent(topic, text); }
    catch (error: unknown) { return { topic, wire: text, error: String(error) }; }
    throw new Error(`decodeEvent accepted a rejected case: ${text}`);
  })));
  files.set("figures.json", pretty(figuresGolden()));
  const statuses = [200, 204, 400, 404, 405, 408, 413, 500, 502, 503, 504, 418];
  files.set("http.json", pretty({
    error_bodies: statuses.map((status) => ({ status, body: errorBody(status) })),
    upstream_statuses: statuses.map((status) => ({ status, mapped: upstreamStatus(status) })),
  }));
  files.set("kafka.json", pretty({
    topics: Object.values(topics).map((topic) => ({ topic, configuration: topicConfiguration(topic) })),
    input_counts: inputCounts,
  }));
  files.set("markup.json", pretty(markupGolden()));
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2] ?? fileURLToPath(new URL("../testdata/contract/", import.meta.url));
  rmSync(join(directory, "events"), { recursive: true, force: true });
  const files = await goldenFiles();
  for (const [file, content] of files) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), content);
  }
  console.log(`wrote ${files.size} files to ${directory}`);
}
