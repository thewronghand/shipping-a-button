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
