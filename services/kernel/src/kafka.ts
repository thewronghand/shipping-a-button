import { setMaxListeners } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import kafkajs from "kafkajs";
import type { Admin, Producer } from "kafkajs";
import { beaconTypes, topics } from "./events.ts";
import type { Event, Topic } from "./events.ts";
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

async function abortable<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation();
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => { signal.removeEventListener("abort", aborted); reject(signal.reason); };
    signal.addEventListener("abort", aborted, { once: true });
    void Promise.resolve().then(() => { signal.throwIfAborted(); return operation(); }).then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

export async function retryKafka<T>(operation: () => Promise<T>, label: string, signal?: AbortSignal): Promise<T> {
  for (;;) {
    signal?.throwIfAborted();
    try { return await abortable(operation, signal); }
    catch (error: unknown) {
      signal?.throwIfAborted();
      console.log(`${label}: retrying in 1s`, error);
      await delay(1_000, undefined, { signal });
    }
  }
}

export function idempotentProducer(name: string): Producer {
  return kafkaClient(name).producer({
    idempotent: true, maxInFlightRequests: 1, allowAutoTopicCreation: false,
    retry: { retries: 20, maxRetryTime: 5_000 },
  });
}

export async function publishEvent(producer: Pick<Producer, "send">, topic: Topic, event: Event, key?: string, recover: () => Promise<unknown> = async () => {}, signal?: AbortSignal): Promise<void> {
  // Freeze the wire value before retrying, including across producer sessions.
  const message = { key: key ?? event.event_id, value: stringifyJson(event) };
  await retryKafka(async () => {
    try { await producer.send({ topic, acks: -1, messages: [message] }); }
    catch (error: unknown) { signal?.throwIfAborted(); await recover(); throw error; }
  }, `${event.type} publish`, signal);
}

export function eventPublications(producer: Pick<Producer, "send">, recover: () => Promise<unknown>, shutdownWaitMs = 10_000): {
  publish: (topic: Topic, event: Event, key?: string) => Promise<void>;
  beginShutdown: () => void;
  close: () => void;
  stopping: () => boolean;
} {
  const abort = new AbortController();
  // One cancellation listener per concurrent publication, removed on settle.
  setMaxListeners(0, abort.signal);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  return {
    publish: async (topic, event, key) => {
      const event_id = event.event_id;
      try { await publishEvent(producer, topic, event, key, recover, abort.signal); }
      catch (error: unknown) {
        if (abort.signal.aborted) console.log("Lost event acknowledgement at shutdown", { event_id, topic, delivery: "unknown; event may be lost" });
        throw error;
      }
    },
    beginShutdown: () => {
      if (stopping) return;
      stopping = true;
      // This clock starts at the signal, before HTTP close/drain. Even a send
      // or metadata recovery that never settles cannot hold a handler forever.
      deadline = setTimeout(() => abort.abort(new Error("Post-response publish shutdown deadline")), shutdownWaitMs);
    },
    close: () => { clearTimeout(deadline); abort.abort(new Error("Publisher stopped")); },
    stopping: () => stopping,
  };
}

export async function publisher(name: string): Promise<{
  ready: () => boolean;
  publish: (topic: Topic, event: Event, key?: string) => Promise<void>;
  stop: () => Promise<void>;
  beginShutdown: () => void;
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
  const publications = eventPublications(producer, async () => { healthyAt = 0; await ensureTopics(admin, false); });
  const monitor = (async () => {
    while (!abort.signal.aborted) {
      try {
        await ensureTopics(admin, false);
        if (!connected) await producer.connect();
        healthyAt = Date.now();
      } catch (error: unknown) { healthyAt = 0; console.log(`${name} broker unavailable`, error); }
      await delay(healthInterval, undefined, { signal: abort.signal }).catch(() => {});
    }
  })();
  return {
    ready: () => !publications.stopping() && connected && Date.now() - healthyAt <= healthMaxAge,
    publish: publications.publish,
    beginShutdown: publications.beginShutdown,
    stop: async () => { publications.close(); abort.abort(); await monitor; await producer.disconnect(); await admin.disconnect(); },
  };
}
