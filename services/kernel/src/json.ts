// Node 24 preserves the original number token in a reviver's source context.
// Money never passes through Number, including values beyond 2^53 - 1.
const moneyFields = new Set(["amount", "fee", "payout"]);

export function parseJson(text: string): unknown {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }): unknown => {
    if (!moneyFields.has(key)) return value;
    if (context?.source === undefined || !/^-?(?:0|[1-9]\d*)$/.test(context.source)) {
      throw new Error(`Expected a JSON integer for ${key}`);
    }
    return BigInt(context.source);
  }) as unknown;
}

export function stringifyJson(value: unknown): string {
  // rawJSON inserts a validated JSON integer token, never a quoted string.
  const raw = (JSON as typeof JSON & { rawJSON(text: string): unknown }).rawJSON;
  return JSON.stringify(value, (_key: string, entry: unknown) => typeof entry === "bigint" ? raw(entry.toString()) : entry);
}
