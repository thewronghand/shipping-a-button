import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import kafkajs from "kafkajs";
import type { Admin, Producer } from "kafkajs";
import { beaconTypes, decodeEvent, inputCounts, topics } from "./events.ts";
import type { Event, Topic } from "./events.ts";
import { ReplayProgress } from "./replay.ts";
import { stringifyJson } from "./json.ts";

const { Kafka, logLevel } = kafkajs;
const healthInterval = 2_000;
const healthMaxAge = 5_000;

export function kafkaClient(name: string): InstanceType<typeof Kafka> {
  return new Kafka({
    clientId: name,
    brokers: (process.env.KAFKA_BROKERS ?? "kafka.acme-data.svc.cluster.local:9092").split(","),
    // One-second fetch waits leave 29 seconds for broker work and two sidecars.
    logLevel: logLevel.WARN, requestTimeout: 30_000,
    retry: { retries: 10, initialRetryTime: 300, maxRetryTime: 5_000 },
  });
}

export function topicConfiguration(topic: Topic): { name: string; value: string }[] {
  const beacon = beaconTypes.some((type) => topics[type] === topic);
  return [
    { name: "retention.ms", value: beacon ? "86400000" : "-1" },
    { name: "retention.bytes", value: beacon ? "268435456" : "-1" },
    { name: "cleanup.policy", value: "delete" },
    { name: "segment.ms", value: "3600000" },
    { name: "segment.bytes", value: "16777216" },
  ];
}

type TopicAdmin = Pick<Admin, "listTopics" | "createTopics" | "alterConfigs">;
export async function ensureTopics(admin: TopicAdmin, configure = true): Promise<Topic[]> {
  const existing = new Set(await admin.listTopics());
  const missing = Object.values(topics).filter((topic) => !existing.has(topic));
  if (missing.length) await admin.createTopics({
    waitForLeaders: true,
    topics: missing.map((topic) => ({ topic, numPartitions: 1, replicationFactor: 1, configEntries: topicConfiguration(topic) })),
  });
  // Also migrate topics created by round 1, whose beacon retention was infinite.
  if (configure) await admin.alterConfigs({
    validateOnly: false,
    resources: Object.values(topics).map((topic) => ({ type: 2, name: topic, configEntries: topicConfiguration(topic) })),
  });
  return missing;
}

export async function retryKafka<T>(operation: () => Promise<T>, label: string): Promise<T> {
  for (;;) {
    try { return await operation(); }
    catch (error: unknown) {
      console.warn(`${label}: retrying in 1s`, error);
      await delay(1_000);
    }
  }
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

export async function publishEvent(producer: Pick<Producer, "send">, topic: Topic, event: Event, key?: string, recover: () => Promise<unknown> = async () => {}): Promise<void> {
  // Freeze the wire value before retrying, including across producer sessions.
  const message = { key: key ?? event.event_id, value: stringifyJson(event) };
  await retryKafka(async () => {
    try { await producer.send({ topic, acks: -1, messages: [message] }); }
    catch (error: unknown) { await recover(); throw error; }
  }, `${event.type} publish`);
}

export async function publisher(name: string): Promise<{
  ready: () => boolean;
  publish: (topic: Topic, event: Event, key?: string) => Promise<void>;
  stop: () => Promise<void>;
}> {
  const producer = idempotentProducer(name);
  const admin = kafkaClient(`${name}-admin`).admin();
  let connected = false;
  let healthyAt = 0;
  producer.on(producer.events.CONNECT, () => { connected = true; });
  producer.on(producer.events.DISCONNECT, () => { connected = false; healthyAt = 0; });
  await retryKafka(async () => { await admin.connect(); await ensureTopics(admin); await producer.connect(); }, `${name} startup`);
  healthyAt = Date.now();
  const abort = new AbortController();
  const monitor = (async () => {
    while (!abort.signal.aborted) {
      try {
        await ensureTopics(admin, false);
        if (!connected) await producer.connect();
        healthyAt = Date.now();
      } catch (error: unknown) { healthyAt = 0; console.warn(`${name} broker unavailable`, error); }
      await delay(healthInterval, undefined, { signal: abort.signal }).catch(() => {});
    }
  })();
  return {
    ready: () => connected && Date.now() - healthyAt <= healthMaxAge,
    publish: async (topic, event, key) => {
      await publishEvent(producer, topic, event, key, async () => { healthyAt = 0; await ensureTopics(admin, false); });
    },
    stop: async () => { abort.abort(); await monitor; await producer.disconnect(); await admin.disconnect(); },
  };
}

export async function startProjection(name: string, sourceTopics: readonly Topic[], apply: (event: Event, heartbeat: () => Promise<void>) => void | Promise<void>): Promise<{
  ready: () => boolean;
  status: () => unknown;
  stop: () => Promise<void>;
}> {
  const kafka = kafkaClient(name);
  const admin = kafka.admin();
  const startup = await retryKafka(async () => {
    await admin.connect();
    await ensureTopics(admin);
    const offsets = new Map<string, bigint>();
    for (const topic of sourceTopics) offsets.set(topic, await endOffset(admin, topic));
    return offsets;
  }, `${name} startup`);
  const progress = new ReplayProgress(startup, inputCounts);
  // Every group assignment starts a verified replay, even KafkaJS-internal joins.
  const consumer = kafka.consumer({
    groupId: `${name}-${randomUUID()}`, allowAutoTopicCreation: false,
    sessionTimeout: 60_000, maxWaitTimeInMs: 1_000, maxBytesPerPartition: 1_048_576,
    retry: { retries: 10, maxRetryTime: 5_000, restartOnFailure: async () => false },
  });
  let needsRestart = true;
  let applyingFailed = false;
  let healthyAt = 0;
  consumer.on(consumer.events.REBALANCING, () => { progress.joined = false; });
  consumer.on(consumer.events.GROUP_JOIN, () => {
    try { progress.groupJoined((topic, offset) => consumer.seek({ topic, partition: 0, offset })); }
    catch (error: unknown) {
      progress.failure = String(error);
      progress.joined = false;
      needsRestart = true;
      console.error("Projection re-join failed", error);
    }
  });
  consumer.on(consumer.events.CRASH, (event) => {
    progress.failure = String(event.payload.error);
    progress.joined = false;
    needsRestart = true;
    console.error("Projection interrupted", event.payload.error);
    if (applyingFailed) {
      // An application failure may have partially mutated memory; replay cleanly.
      setTimeout(() => process.exit(1), 100).unref();
    }
  });
  consumer.on(consumer.events.DISCONNECT, () => { progress.joined = false; });
  const abort = new AbortController();
  const monitor = (async () => {
    while (!abort.signal.aborted) {
      try {
        const created = await ensureTopics(admin, false);
        if (created.some((topic) => sourceTopics.includes(topic))) needsRestart = true;
        for (const topic of sourceTopics) {
          // Consumption can advance while the admin response is in flight.
          const appliedBeforeRequest = progress.nextOffset(topic);
          progress.checkEnd(topic, await endOffset(admin, topic), appliedBeforeRequest);
        }
        if (needsRestart) {
          progress.joined = false;
          await consumer.disconnect();
          await consumer.connect();
          await consumer.subscribe({ topics: [...sourceTopics], fromBeginning: true });
          needsRestart = false;
          progress.failure = null;
          await consumer.run({
            autoCommit: false, eachBatchAutoResolve: false, partitionsConsumedConcurrently: 1,
            eachBatch: async ({ batch, resolveOffset, heartbeat, isRunning, isStale }) => {
              for (const message of batch.messages) {
                if (!isRunning() || isStale() || !progress.joined) return;
                const offset = BigInt(message.offset);
                if (message.value === null) { applyingFailed = true; throw new Error("Event store contains a tombstone"); }
                if (progress.shouldApply(batch.topic, offset, message.value)) {
                  try {
                    await apply(decodeEvent(batch.topic, message.value.toString("utf8")), heartbeat);
                    progress.applied(batch.topic, offset, message.value);
                  } catch (error: unknown) { applyingFailed = !abort.signal.aborted; throw error; }
                }
                resolveOffset(message.offset);
                await heartbeat();
              }
            },
          });
        }
        healthyAt = Date.now();
      } catch (error: unknown) {
        needsRestart = true;
        progress.joined = false;
        progress.failure = String(error);
        healthyAt = 0;
        console.warn(`${name} recovery: retrying`, error);
      }
      await delay(healthInterval, undefined, { signal: abort.signal }).catch(() => {});
    }
  })();
  return {
    ready: () => progress.ready() && Date.now() - healthyAt <= healthMaxAge,
    status: () => progress.status(),
    stop: async () => { abort.abort(); await monitor; await consumer.disconnect(); await admin.disconnect(); },
  };
}
