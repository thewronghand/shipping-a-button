import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";
import { topics } from "./events.ts";
import { ensureTopics, topicConfiguration } from "./kafka.ts";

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
