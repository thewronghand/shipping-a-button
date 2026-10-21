import assert from "node:assert/strict";
import { test } from "node:test";
import { ReplayProgress } from "./replay.ts";

test("readiness waits for every startup offset and the complete fixed input", () => {
  const replay = new ReplayProgress(new Map([["nodes", 2n], ["ledger", 3n]]), { ledger: 4 });
  assert.equal(replay.ready(), false);
  replay.joined = true;
  replay.applied("nodes", 1n);
  replay.applied("ledger", 2n);
  assert.equal(replay.ready(), false);
  replay.applied("ledger", 3n);
  assert.equal(replay.ready(), true);
  assert.equal(replay.includes("ledger", 3n), true);
  assert.equal(replay.includes("ledger", 4n), false);
  replay.failure = "projection failed";
  assert.equal(replay.ready(), false);
});

test("an empty interaction topic is ready only after joining the consumer group", () => {
  const replay = new ReplayProgress(new Map([["presses", 0n]]));
  assert.equal(replay.ready(), false);
  replay.joined = true;
  assert.equal(replay.ready(), true);
});

test("offset deduplication keeps constant space and a shortened source log fails closed", () => {
  const replay = new ReplayProgress(new Map([["presses", 0n]]));
  replay.applied("presses", 200_000n);
  assert.equal(replay.includes("presses", 199_999n), true);
  assert.throws(() => replay.checkEnd("presses", 0n), /log was truncated/);
  // New records reaching the old offset cannot prove that deleted history
  // was restored; this process must stay failed even after the log regrows.
  assert.throws(() => replay.checkEnd("presses", 200_001n), /log was truncated/);
  replay.joined = true;
  replay.failure = null;
  assert.equal(replay.ready(), false);
});

test("an admin offset response is compared with the applied position before its request", async () => {
  const replay = new ReplayProgress(new Map([["presses", 0n]]));
  replay.joined = true;
  replay.applied("presses", 0n);
  const captured = replay.nextOffset("presses");
  const sampledEnd = Promise.resolve(1n);
  replay.applied("presses", 1n);
  replay.checkEnd("presses", await sampledEnd, captured);
  assert.equal(replay.ready(), true);
});

test("reconnection verifies the old prefix in constant space before readiness or applying new records", () => {
  const replay = new ReplayProgress(new Map([["presses", 0n]]));
  const first = Buffer.from("original-press-1");
  const second = Buffer.from("original-press-2");
  replay.applied("presses", 0n, first);
  replay.applied("presses", 1n, second);
  replay.beginReplay();
  replay.joined = true;
  assert.equal(replay.ready(), false);
  assert.equal(replay.shouldApply("presses", 0n, first), false);
  assert.equal(replay.ready(), false);
  assert.equal(replay.shouldApply("presses", 1n, second), false);
  assert.equal(replay.ready(), true);
  assert.equal(replay.shouldApply("presses", 2n, Buffer.from("new-press")), true);
});

test("a recreated topic at the old length cannot replace an applied prefix even if no shrink was sampled", () => {
  const replay = new ReplayProgress(new Map([["presses", 0n]]));
  replay.applied("presses", 0n, Buffer.from("old-event"));
  replay.beginReplay();
  replay.joined = true;
  replay.checkEnd("presses", 1n);
  assert.throws(() => replay.shouldApply("presses", 0n, Buffer.from("different-event")), /prefix changed/);
  replay.failure = null;
  assert.equal(replay.ready(), false);
  assert.throws(() => replay.beginReplay(), /prefix changed/);
});
