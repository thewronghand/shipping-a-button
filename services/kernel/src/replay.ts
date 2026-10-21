export class ReplayProgress {
  private targets = new Map<string, bigint>();
  private positions = new Map<string, bigint>();
  joined = false;
  failure: string | null = null;

  constructor(startup: ReadonlyMap<string, bigint>, minimums: Readonly<Record<string, number>> = {}) {
    for (const [topic, end] of startup) {
      const minimum = BigInt(minimums[topic] ?? 0);
      this.targets.set(topic, end > minimum ? end : minimum);
      this.positions.set(topic, 0n);
    }
  }

  includes(topic: string, offset: bigint): boolean { return offset < (this.positions.get(topic) ?? 0n); }
  applied(topic: string, offset: bigint): void { this.positions.set(topic, offset + 1n); }
  ready(): boolean {
    return this.joined && this.failure === null
      && [...this.targets].every(([topic, end]) => (this.positions.get(topic) ?? 0n) >= end);
  }
  status(): unknown {
    return { joined: this.joined, failure: this.failure, topics: [...this.targets].map(([topic, end]) => ({
      topic, target: end.toString(), next: (this.positions.get(topic) ?? 0n).toString(),
    })) };
  }
}
