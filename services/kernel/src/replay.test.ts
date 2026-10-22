import assert from "node:assert/strict";
import { test } from "node:test";
import { ReplayProgress } from "./replay.ts";

test("readiness waits for every startup offset and exact fixed-input end and applied counts", () => {
  const replay = new ReplayProgress(new Map([["nodes", 2n], ["ledger", 3n]]), { ledger: 4 });
  assert.equal(replay.ready(), false);
  replay.joined = true;
  replay.applied("nodes", 1n);
  replay.applied("ledger", 2n);
  assert.equal(replay.ready(), false);
  replay.applied("ledger", 3n);
  assert.equal(replay.ready(), false);
  replay.checkEnd("ledger", 4n);
  assert.equal(replay.ready(), true);
  assert.equal(replay.includes("ledger", 3n), true);
  assert.equal(replay.includes("ledger", 4n), false);
  replay.failure = "projection failed";
  assert.equal(replay.ready(), false);
});

test("over-complete ledger, node and edge topics never become ready", () => {
  const counts = { nodes: 2, edges: 1, ledger: 3 };
  for (const corrupted of Object.keys(counts)) {
    for (const extraAtStartup of [true, false]) {
      const startup = new Map(Object.entries(counts).map(([topic, count]) => [topic, BigInt(count + (extraAtStartup && topic === corrupted ? 1 : 0))]));
      const replay = new ReplayProgress(startup, counts);
      replay.groupJoined(() => {});
      for (const [topic, count] of Object.entries(counts)) {
        for (let offset = 0; offset < count; offset++) replay.applied(topic, BigInt(offset));
      }
      assert.equal(replay.ready(), !extraAtStartup, corrupted);
      assert.throws(() => replay.checkEnd(corrupted, BigInt(counts[corrupted as keyof typeof counts] + 1)), /exact input count/);
      assert.equal(replay.ready(), false);
    }
  }
});

test("extra input records fail before mutating a projection", () => {
  const replay = new ReplayProgress(new Map([["ledger", 1n]]), { ledger: 1 });
  replay.applied("ledger", 0n);
  assert.throws(() => replay.shouldApply("ledger", 1n, Buffer.from("duplicate transaction")), /exact input count/);
  assert.equal(replay.nextOffset("ledger"), 1n);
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

test("every internal group re-join seeks to zero and verifies every applied prefix", () => {
  const replay = new ReplayProgress(new Map([["nodes", 0n], ["presses", 0n]]));
  const seeks: [string, string][] = [];
  const join = (): void => replay.groupJoined((topic, offset) => seeks.push([topic, offset]));
  const node = Buffer.from("node");
  const press = Buffer.from("press");
  join();
  replay.applied("nodes", 0n, node);
  replay.applied("presses", 0n, press);
  for (let attempt = 0; attempt < 3; attempt++) {
    join();
    assert.equal(replay.ready(), false);
    assert.equal(replay.shouldApply("nodes", 0n, node), false);
    assert.equal(replay.ready(), false);
    assert.equal(replay.shouldApply("presses", 0n, press), false);
    assert.equal(replay.ready(), true);
  }
  assert.deepEqual(seeks, Array.from({ length: 4 }, () => [["nodes", "0"], ["presses", "0"]]).flat());
  // A second re-join during verification must start that verification over.
  join();
  assert.equal(replay.shouldApply("nodes", 0n, node), false);
  join();
  assert.equal(replay.shouldApply("presses", 0n, press), false);
  assert.equal(replay.ready(), false);
  assert.equal(replay.shouldApply("nodes", 0n, node), false);
  assert.equal(replay.ready(), true);
  join();
  assert.throws(() => replay.shouldApply("presses", 0n, Buffer.from("regrown replacement")), /prefix changed/);
  assert.equal(replay.ready(), false);
});

test("a re-join cannot skip straight past the retained prefix", () => {
  const replay = new ReplayProgress(new Map([["presses", 0n]]));
  replay.applied("presses", 0n, Buffer.from("old"));
  replay.groupJoined(() => {});
  assert.throws(() => replay.shouldApply("presses", 1n, Buffer.from("new")), /skipped the old prefix/);
  assert.equal(replay.ready(), false);
});
