import type { ButtonPressed, Counter } from "@acme/kernel";

// One full 200,001-user cohort plus 62,143 more distinct presses fits in memory.
export const pressDedupeWindow = 262_144;

export class PressCounter {
  readonly value: Counter = { total: 0, by_merchant: {} };
  private seen = new Set<string>();
  private capacity: number;

  constructor(capacity = pressDedupeWindow) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error("Invalid press dedupe window");
    this.capacity = capacity;
  }

  get retainedIds(): number { return this.seen.size; }

  apply(event: ButtonPressed): void {
    const duplicate = this.seen.delete(event.event_id);
    this.seen.add(event.event_id);
    if (duplicate) return;
    if (this.seen.size > this.capacity) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    this.value.total++;
    this.value.by_merchant[event.merchant_id] = (this.value.by_merchant[event.merchant_id] ?? 0) + 1;
  }
}
