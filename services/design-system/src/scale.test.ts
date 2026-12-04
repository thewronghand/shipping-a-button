import assert from "node:assert/strict";
import { test } from "node:test";
import { barHeights, chartHeight } from "./scale.ts";

test("bar heights are BigInt-truncated shares of the largest payout", () => {
  assert.deepEqual(barHeights([2_955n, 985n, 0n]), [160, 53, 0]);
  assert.deepEqual(barHeights([1n, 3n], 10), [3, 10]);
  // 2 * 160 / 3 = 106.67 truncates to 106; float division would give the same
  // here, the next case is where it would not.
  assert.deepEqual(barHeights([2n, 3n]), [106, 160]);
});

test("payouts beyond 2^53 scale exactly", () => {
  // As Numbers both round to 2^53, the ratio would be exactly 1 and the
  // smaller bar would be drawn at full height.
  const max = 9_007_199_254_740_993n;
  assert.equal(Number(max - 1n) / Number(max), 1);
  assert.deepEqual(barHeights([max - 1n, max, 1n]), [159, 160, 0]);
});

test("nonpositive payouts and an all-zero period are deterministic", () => {
  assert.deepEqual(barHeights([]), []);
  assert.deepEqual(barHeights([0n, 0n]), [0, 0]);
  assert.deepEqual(barHeights([-5n, 0n]), [0, 0]);
  assert.deepEqual(barHeights([-500n, 100n, 50n]), [0, chartHeight, 80]);
});

test("the chart height must be a nonnegative safe integer", () => {
  assert.throws(() => barHeights([1n], 1.5), RangeError);
  assert.throws(() => barHeights([1n], -1), RangeError);
  assert.deepEqual(barHeights([1n, 2n], 0), [0, 0]);
});
