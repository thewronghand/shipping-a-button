import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inputCounts, parseMerchants, parseTransactions, topics } from "@acme/kernel";
import type { EdgeEvent, Event, NodeEvent, Topic, TransactionEvent } from "@acme/kernel";
import { endOffset, ensureTopics, idempotentProducer, kafkaClient, retryKafka } from "@acme/kernel/kafka";

async function main(): Promise<void> {
  const directory = process.env.DATA_DIR ?? "/app/data";
  const files = ["merchants.csv", "transactions.csv"];
  const texts = await Promise.all(files.map((file) => readFile(`${directory}/${file}`, "utf8")));
  const expectedHashes = await readFile(`${directory}/data.sha256`, "utf8");
  const hashes = texts.map((text, index) => `${createHash("sha256").update(text).digest("hex")}  data/${files[index]}\n`).join("");
  if (hashes !== expectedHashes) throw new Error("Input differs from golden/data.sha256");
  const merchants = parseMerchants(texts[0]);
  const transactions = parseTransactions(texts[1]);
  const nodes: NodeEvent[] = [];
  const edges: EdgeEvent[] = [];
  const distributors = new Set<string>();
  const agencies = new Set<string>();
  for (const merchant of merchants) {
    if (!distributors.has(merchant.distributor_id)) {
      distributors.add(merchant.distributor_id);
      nodes.push({ schema_version: 1, event_id: `node:${merchant.distributor_id}`, type: "DistributorRegistered", distributor_id: merchant.distributor_id, name: merchant.distributor_name });
    }
    if (!agencies.has(merchant.agency_id)) {
      agencies.add(merchant.agency_id);
      nodes.push({ schema_version: 1, event_id: `node:${merchant.agency_id}`, type: "AgencyRegistered", agency_id: merchant.agency_id, name: merchant.agency_name });
      edges.push({ schema_version: 1, event_id: `edge:${merchant.distributor_id}:${merchant.agency_id}`, type: "EdgeAdded", parent_id: merchant.distributor_id, child_id: merchant.agency_id });
    }
    nodes.push({ schema_version: 1, event_id: `node:${merchant.merchant_id}`, type: "MerchantRegistered", merchant_id: merchant.merchant_id, name: merchant.merchant_name, fee_bp: merchant.fee_bp });
    edges.push({ schema_version: 1, event_id: `edge:${merchant.agency_id}:${merchant.merchant_id}`, type: "EdgeAdded", parent_id: merchant.agency_id, child_id: merchant.merchant_id });
  }
  const admin = kafkaClient("ingest-admin").admin();
  const producer = idempotentProducer("ingest");
  await retryKafka(() => admin.connect(), "ingest admin connect");
  try {
    await retryKafka(() => ensureTopics(admin), "ingest topics");
    const counts = new Map<Topic, bigint>();
    // Validate every input topic before appending to even one of them.
    for (const topic of [topics.nodes, topics.edges, topics.transactions]) {
      const count = await endOffset(admin, topic);
      counts.set(topic, count);
      if (count !== 0n && count !== BigInt(inputCounts[topic])) {
        throw new Error(`${topic}: partial or unexpected log (${count}/${inputCounts[topic]}). Refusing to duplicate input; see the recovery procedure.`);
      }
    }
    if (nodes.length !== inputCounts[topics.nodes] || edges.length !== inputCounts[topics.edges] || transactions.length !== inputCounts[topics.transactions]) throw new Error("Unexpected fixture counts");
    await retryKafka(() => producer.connect(), "ingest producer connect");
    const publish = async (topic: Topic, events: readonly Event[]): Promise<void> => {
      if (counts.get(topic) !== 0n) { console.log(`skip ${topic}: complete`); return; }
      for (let index = 0; index < events.length; index += 1_000) {
        await retryKafka(async () => { await ensureTopics(admin, false); await producer.send({ topic, acks: -1, messages: events.slice(index, index + 1_000).map((event) => ({
          key: "merchant_id" in event ? event.merchant_id : "child_id" in event ? event.child_id : event.event_id,
          value: JSON.stringify(event),
        })) }); }, "ingest publish");
      }
      if (await endOffset(admin, topic) !== BigInt(events.length)) throw new Error(`Unexpected final count on ${topic}`);
      console.log(`published ${events.length} events to ${topic}`);
    };
    await publish(topics.nodes, nodes);
    await publish(topics.edges, edges);
    // Convert only a batch at a time to stay inside the Job's memory limit.
    if (counts.get(topics.transactions) === 0n) {
      for (let index = 0; index < transactions.length; index += 1_000) {
        const events: TransactionEvent[] = transactions.slice(index, index + 1_000).map((transaction) => ({
          ...transaction, schema_version: 1, event_id: `transaction:${transaction.tx_id}`, type: "TransactionRecorded",
        }));
        await retryKafka(async () => { await ensureTopics(admin, false); await producer.send({ topic: topics.transactions, acks: -1, messages: events.map((event) => ({ key: event.merchant_id, value: JSON.stringify(event) })) }); }, "ingest ledger publish");
      }
      if (await endOffset(admin, topics.transactions) !== BigInt(transactions.length)) throw new Error("Unexpected final ledger count");
      console.log(`published ${transactions.length} transactions`);
    } else console.log("skip ledger: complete");
  } finally { await producer.disconnect(); await admin.disconnect(); }
}

try { await main(); }
catch (error: unknown) { console.error(error); process.exitCode = 1; }
finally {
  // A classic injected sidecar otherwise keeps a completed Job alive indefinitely.
  if (process.env.ISTIO_QUIT_ON_EXIT === "true") {
    try { await fetch("http://127.0.0.1:15020/quitquitquit", { method: "POST", signal: AbortSignal.timeout(5_000) }); }
    catch (error: unknown) { console.error("Could not stop the Job sidecar", error); process.exitCode = 1; }
  }
}
