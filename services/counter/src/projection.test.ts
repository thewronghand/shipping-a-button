import assert from "node:assert/strict";
import { test } from "node:test";
import type { ButtonPressed } from "@acme/kernel";
import { PressCounter, pressDedupeWindow } from "./projection.ts";

const press = (event_id: string, merchant_id = "M001"): ButtonPressed => ({
  schema_version: 1, event_id, type: "ButtonPressed", merchant_id, period: "2026-07", occurred_at: "2026-10-21T00:00:00.000Z",
});

test("a retry at another offset or producer session counts once by event_id", () => {
  const counter = new PressCounter();
  counter.apply(press("first"));
  counter.apply(press("second", "M002"));
  counter.apply({ ...press("first") });
  assert.deepEqual(counter.value, { total: 2, by_merchant: { M001: 1, M002: 1 } });
});

test("dedupe has a bounded LRU window and deterministic replay semantics", () => {
  const counter = new PressCounter(3);
  for (const id of ["a", "b", "c", "a", "d", "a"]) counter.apply(press(id));
  assert.equal(counter.value.total, 4);
  assert.equal(counter.retainedIds, 3);
  counter.apply(press("b"));
  assert.equal(counter.value.total, 5, "an evicted ID is outside the documented guarantee");
  assert.equal(counter.retainedIds, 3);
});

test("the production window retains a full 200,001-user cohort and never exceeds its bound", () => {
  const counter = new PressCounter();
  for (let index = 0; index < 200_001; index++) counter.apply(press(`press-${index}`));
  counter.apply(press("press-0"));
  assert.equal(counter.value.total, 200_001);
  for (let index = 200_001; index <= pressDedupeWindow; index++) counter.apply(press(`press-${index}`));
  assert.equal(counter.retainedIds, pressDedupeWindow);
  counter.apply(press("press-0"));
  assert.equal(counter.value.total, pressDedupeWindow + 1);
});
