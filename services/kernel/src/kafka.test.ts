import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";
import { topics } from "./events.ts";
import type { ButtonPressed } from "./events.ts";
import { ensureTopics, eventPublications, publishEvent, topicConfiguration } from "./kafka.ts";

test("startup and recovery recreate missing topics; only beacon retention is bounded", async () => {
  let existing = [topics.nodes] as string[];
  const created: string[] = [];
  let altered = 0;
  const admin = {
    listTopics: async () => existing,
    createTopics: async (options: Parameters<Parameters<typeof ensureTopics>[0]["createTopics"]>[0]) => {
      created.push(...options.topics.map((entry) => entry.topic));
      existing = [...existing, ...created];
      return true;
    },
    alterConfigs: async () => { altered++; return { resources: [] }; },
  };
  await ensureTopics(admin);
  assert.equal(created.length, 6);
  assert.equal(altered, 1);
  existing = existing.filter((topic) => topic !== topics.pressed);
  assert.deepEqual(await ensureTopics(admin, false), [topics.pressed]);
  assert.equal(altered, 1);
  for (const topic of [topics.nodes, topics.edges, topics.transactions, topics.pressed]) assert.equal(topicConfiguration(topic).find((entry) => entry.name === "retention.ms")?.value, "-1");
  assert.equal(topicConfiguration(topics["page-viewed"]).find((entry) => entry.name === "retention.ms")?.value, "86400000");
  assert.equal(topicConfiguration(topics["button-hovered"]).find((entry) => entry.name === "retention.bytes")?.value, "268435456");
});

test("one press retains identical event bytes when a publish retry crosses a reconnect", async () => {
  const event: ButtonPressed = { schema_version: 1, event_id: "one-press", type: "ButtonPressed", merchant_id: "M001", period: "2026-07", occurred_at: "2026-10-21T00:00:00.000Z" };
  const sent: string[] = [];
  let sessions = 1;
  await publishEvent({ send: async (record) => {
    sent.push(String(record.messages[0].value));
    if (sessions === 1) { event.event_id = "accidentally-mutated"; throw new Error("acknowledgement lost"); }
    return [];
  } }, topics.pressed, event, "M001", async () => { sessions++; });
  assert.equal(sessions, 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal((JSON.parse(sent[1]) as ButtonPressed).event_id, "one-press");
});

test("patched KafkaJS request queues leave no idle timer and never pass negative delays to Node 24", () => {
  const require = createRequire(import.meta.url);
  const queuePath = require.resolve("kafkajs/src/network/requestQueue/index.js");
  execFileSync(process.execPath, ["--input-type=commonjs", "-e", `
    const assert = require('node:assert/strict');
    const RequestQueue = require(${JSON.stringify(queuePath)});
    const queue = new RequestQueue({ logger: {}, requestTimeout: 5000 });
    queue.scheduleCheckPendingRequests();
    assert.equal(queue.throttleCheckTimeoutId, null);
    queue.pending.push({});
    const original = global.setTimeout;
    global.setTimeout = (fn, ms) => { assert.ok(ms >= 0); return original(fn, ms); };
    queue.scheduleCheckPendingRequests();
    assert.notEqual(queue.throttleCheckTimeoutId, null);
    clearTimeout(queue.throttleCheckTimeoutId);
  `], { stdio: "pipe" });
});

// S-03 routes every diagnostic through console.log; pick out the loss reports.
const losses = (logs: { mock: { calls: { arguments: unknown[] }[] } }): { arguments: unknown[] }[] =>
  logs.mock.calls.filter((call) => call.arguments[0] === "Lost event acknowledgement at shutdown");

test("shutdown bounds hung sends and metadata recovery and logs each unresolved event ID", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const logs = context.mock.method(console, "log", () => {});
  const event: ButtonPressed = { schema_version: 1, event_id: "lost-send", type: "ButtonPressed", merchant_id: "M001", period: "2026-07", occurred_at: "2026-10-22T00:00:00.000Z" };
  for (const hungRecovery of [false, true]) {
    let recovering = false;
    const publications = eventPublications({ send: async () => {
      if (hungRecovery) throw new Error("broker unavailable");
      return new Promise<never>(() => {});
    } }, async () => { recovering = true; await new Promise<never>(() => {}); });
    const result = assert.rejects(publications.publish(topics.pressed, { ...event, event_id: hungRecovery ? "lost-recovery" : "lost-send" }), /shutdown deadline/);
    // Let both the send and its rejection/recovery continuation start.
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    assert.equal(recovering, hungRecovery);
    publications.beginShutdown();
    publications.beginShutdown();
    assert.equal(publications.stopping(), true);
    context.mock.timers.tick(10_000);
    await result;
    publications.close();
  }
  assert.deepEqual(losses(logs).map((call) => (call.arguments[1] as { event_id: string }).event_id), ["lost-send", "lost-recovery"]);
});

test("shutdown permits acknowledged events within the grace period and identifies later losses", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const logs = context.mock.method(console, "log", () => {});
  const publications = eventPublications({ send: async () => [] }, async () => {});
  const event: ButtonPressed = { schema_version: 1, event_id: "acknowledged", type: "ButtonPressed", merchant_id: "M001", period: "2026-07", occurred_at: "2026-10-22T00:00:00.000Z" };
  publications.beginShutdown();
  await publications.publish(topics.pressed, event);
  assert.equal(losses(logs).length, 0);
  context.mock.timers.tick(10_000);
  await assert.rejects(publications.publish(topics.pressed, { ...event, event_id: "late-response" }), /shutdown deadline/);
  assert.equal((losses(logs)[0].arguments[1] as { event_id: string }).event_id, "late-response");
  publications.close();
});
