// Chart geometry in integer units. Money never leaves BigInt here (README
// §4.2): payouts are scaled to whole pixel heights on the server, and only
// those small integers reach the browser and the GPU.
export const chartHeight = 160;
export const barSlot = 10;
export const barGap = 1;

// h = payout * H / max, truncated toward zero by BigInt division, so a bar is
// never taller than its share. Payouts are nonnegative in the data (amount
// minus a truncated fee), but the JSON contract admits any integer: a
// nonpositive payout draws no bar, and when no payout is positive every bar
// is 0. The result is always an integer in [0, height].
export function barHeights(payouts: readonly bigint[], height: number = chartHeight): number[] {
  if (!Number.isSafeInteger(height) || height < 0) throw new RangeError(`Chart height must be a nonnegative integer, got ${height}`);
  const max = payouts.reduce((top, payout) => payout > top ? payout : top, 0n);
  if (max === 0n) return payouts.map(() => 0);
  const h = BigInt(height);
  return payouts.map((payout) => payout > 0n ? Number(payout * h / max) : 0);
}
