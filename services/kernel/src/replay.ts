import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";

function fingerprint(hash: Hash, offset: bigint, payload: Uint8Array): void {
  hash.update(`${offset}:${payload.byteLength}:`);
  hash.update(payload);
}

export class ReplayProgress {
  private targets = new Map<string, bigint>();
  private positions = new Map<string, bigint>();
  private ends: Map<string, bigint>;
  private exactCounts: Readonly<Record<string, number>>;
  private sourceFailure: Error | undefined;
  private hashes = new Map<string, Hash>();
  private verifying = new Map<string, { end: bigint; expected: string; hash: Hash; next: bigint }>();
  joined = false;
  failure: string | null = null;

  constructor(startup: ReadonlyMap<string, bigint>, exactCounts: Readonly<Record<string, number>> = {}) {
    this.ends = new Map(startup);
    this.exactCounts = exactCounts;
    for (const [topic, end] of startup) {
      this.targets.set(topic, exactCounts[topic] === undefined ? end : BigInt(exactCounts[topic]));
      this.positions.set(topic, 0n);
      this.hashes.set(topic, createHash("sha256"));
    }
  }

  includes(topic: string, offset: bigint): boolean { return offset < (this.positions.get(topic) ?? 0n); }
  applied(topic: string, offset: bigint, payload: Uint8Array = new Uint8Array()): void {
    const hash = this.hashes.get(topic);
    if (!hash) throw new Error(`Unexpected projection topic ${topic}`);
    fingerprint(hash, offset, payload);
    this.positions.set(topic, offset + 1n);
  }
  nextOffset(topic: string): bigint { return this.positions.get(topic) ?? 0n; }
  groupJoined(seek: (topic: string, offset: string) => void): void {
    // KafkaJS replaces its offset manager on every join, including internal
    // rebalances. Seek explicitly so the retained prefix is always verified.
    this.beginReplay();
    for (const topic of this.positions.keys()) seek(topic, "0");
    this.joined = true;
  }
  beginReplay(): void {
    if (this.sourceFailure) throw this.sourceFailure;
    this.joined = false;
    this.verifying.clear();
    for (const [topic, end] of this.positions) {
      if (end > 0n) this.verifying.set(topic, { end, expected: this.hashes.get(topic)!.copy().digest("hex"), hash: createHash("sha256"), next: 0n });
    }
  }
  shouldApply(topic: string, offset: bigint, payload: Uint8Array): boolean {
    if (this.sourceFailure) throw this.sourceFailure;
    const prefix = this.verifying.get(topic);
    if (!prefix) {
      const expected = this.exactCounts[topic];
      if (expected !== undefined && offset >= BigInt(expected)) {
        this.sourceFailure = new Error(`${topic}: log exceeds the exact input count ${expected}`);
        throw this.sourceFailure;
      }
      if (this.includes(topic, offset)) return false;
      if (offset !== this.nextOffset(topic)) {
        this.sourceFailure = new Error(`${topic}: log skipped an unapplied offset`);
        throw this.sourceFailure;
      }
      return true;
    }
    if (offset < prefix.next) return false;
    if (offset !== prefix.next) {
      this.sourceFailure = new Error(`${topic}: replay skipped the old prefix; restart after restoring history`);
      throw this.sourceFailure;
    }
    fingerprint(prefix.hash, offset, payload);
    prefix.next++;
    if (prefix.next === prefix.end) {
      if (prefix.hash.digest("hex") !== prefix.expected) {
        this.sourceFailure = new Error(`${topic}: replay prefix changed; restore history or acknowledge a reset, then restart this projection`);
        throw this.sourceFailure;
      }
      this.verifying.delete(topic);
    }
    return false;
  }
  checkEnd(topic: string, end: bigint, appliedBeforeRequest = this.nextOffset(topic)): void {
    this.ends.set(topic, end);
    if (end < appliedBeforeRequest) this.sourceFailure ??= new Error(`${topic}: log was truncated; restore history or acknowledge a reset, then restart this projection`);
    const expected = this.exactCounts[topic];
    if (expected !== undefined && end > BigInt(expected)) this.sourceFailure ??= new Error(`${topic}: log exceeds the exact input count ${expected}`);
    if (this.sourceFailure) throw this.sourceFailure;
  }
  ready(): boolean {
    return this.joined && this.failure === null && this.sourceFailure === undefined && this.verifying.size === 0
      && [...this.targets].every(([topic, end]) => this.exactCounts[topic] === undefined
        ? this.nextOffset(topic) >= end
        : this.ends.get(topic) === end && this.nextOffset(topic) === end);
  }
  status(): unknown {
    return { joined: this.joined, failure: this.sourceFailure?.message ?? this.failure,
      verifying: [...this.verifying].map(([topic, prefix]) => ({ topic, next: prefix.next.toString(), end: prefix.end.toString() })),
      topics: [...this.targets].map(([topic, end]) => ({
      topic, target: end.toString(), end: this.ends.get(topic)?.toString(), next: this.nextOffset(topic).toString(),
    })) };
  }
}
