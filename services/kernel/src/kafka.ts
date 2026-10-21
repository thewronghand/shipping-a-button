import { randomUUID } from "node:crypto";
import kafkajs from "kafkajs";
import type { Admin, Producer } from "kafkajs";
import { decodeEvent, inputCounts, topics } from "./events.ts";
import type { Event, Topic } from "./events.ts";
import { ReplayProgress } from "./replay.ts";

const { Kafka, logLevel } = kafkajs;

export function kafkaClient(name: string): InstanceType<typeof Kafka> {
  return new Kafka({
    clientId: name,
    brokers: (process.env.KAFKA_BROKERS ?? "kafka.acme-data.svc.cluster.local:9092").split(","),
    logLevel: logLevel.WARN,
    retry: { retries: 10, initialRetryTime: 300, maxRetryTime: 5_000 },
  });
}

export async function ensureTopics(admin: Admin): Promise<void> {
  await admin.createTopics({
    waitForLeaders: true,
    topics: Object.values(topics).map((topic) => ({
      topic, numPartitions: 1, replicationFactor: 1,
      configEntries: [
        { name: "retention.ms", value: "-1" },
        { name: "retention.bytes", value: "-1" },
        { name: "cleanup.policy", value: "delete" },
      ],
    })),
  });
}

export async function endOffset(admin: Admin, topic: string): Promise<bigint> {
  const offsets = await admin.fetchTopicOffsets(topic);
  if (offsets.length !== 1 || offsets[0].partition !== 0 || offsets[0].low !== "0") {
    throw new Error(`${topic}: expected one partition and an intact log starting at zero`);
  }
  return BigInt(offsets[0].high);
}

export function idempotentProducer(name: string): Producer {
  return kafkaClient(name).producer({
    idempotent: true, maxInFlightRequests: 1, allowAutoTopicCreation: false,
    retry: { retries: 20, maxRetryTime: 5_000 },
  });
}

export async function publisher(name: string): Promise<{
  ready: () => boolean;
  publish: (topic: Topic, event: Event, key?: string) => Promise<void>;
  stop: () => Promise<void>;
}> {
  const producer = idempotentProducer(name);
  let connected = false;
  producer.on(producer.events.CONNECT, () => { connected = true; });
  producer.on(producer.events.DISCONNECT, () => { connected = false; });
  await producer.connect();
  return {
    ready: () => connected,
    publish: async (topic, event, key) => {
      await producer.send({ topic, acks: -1, messages: [{ key: key ?? event.event_id, value: JSON.stringify(event) }] });
    },
    stop: () => producer.disconnect(),
  };
}

export async function startProjection(name: string, sourceTopics: readonly Topic[], apply: (event: Event) => void | Promise<void>): Promise<{
  ready: () => boolean;
  status: () => unknown;
  stop: () => Promise<void>;
}> {
  const kafka = kafkaClient(name);
  const admin = kafka.admin();
  await admin.connect();
  const startup = new Map<string, bigint>();
  try {
    for (const topic of sourceTopics) startup.set(topic, await endOffset(admin, topic));
  } finally { await admin.disconnect(); }
  const progress = new ReplayProgress(startup, inputCounts);
  // Every process owns a complete projection; a reused group would resume in the middle.
  const consumer = kafka.consumer({
    groupId: `${name}-${randomUUID()}`, allowAutoTopicCreation: false,
    sessionTimeout: 30_000, maxBytesPerPartition: 1_048_576,
  });
  consumer.on(consumer.events.GROUP_JOIN, () => { progress.joined = true; });
  consumer.on(consumer.events.CRASH, (event) => {
    progress.failure = String(event.payload.error);
    console.error("Projection failed", event.payload.error);
    // Restart with empty memory and replay rather than expose a damaged projection.
    setTimeout(() => process.exit(1), 100).unref();
  });
  consumer.on(consumer.events.DISCONNECT, () => { progress.joined = false; });
  await consumer.connect();
  await consumer.subscribe({ topics: [...sourceTopics], fromBeginning: true });
  await consumer.run({
    autoCommit: false, eachBatchAutoResolve: false, partitionsConsumedConcurrently: 1,
    eachBatch: async ({ batch, resolveOffset, heartbeat, isRunning, isStale }) => {
      for (const message of batch.messages) {
        if (!isRunning() || isStale()) return;
        const offset = BigInt(message.offset);
        if (!progress.includes(batch.topic, offset)) {
          if (message.value === null) throw new Error("Event store contains a tombstone");
          await apply(decodeEvent(batch.topic, message.value.toString("utf8")));
          progress.applied(batch.topic, offset);
        }
        resolveOffset(message.offset);
        await heartbeat();
      }
    },
  });
  return { ready: () => progress.ready(), status: () => progress.status(), stop: () => consumer.disconnect() };
}
