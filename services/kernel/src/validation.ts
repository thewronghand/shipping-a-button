export function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected an object");
  }
  return value as Record<string, unknown>;
}

export function string(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected a string");
  return value;
}

export function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Expected a nonnegative safe integer");
  }
  return value;
}

export function money(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 0n) throw new Error("Expected nonnegative BigInt money");
  return value;
}

export function parseMoney(text: string): bigint {
  if (!/^(?:0|[1-9]\d*)$/.test(text)) throw new Error("Expected integer minor units");
  return BigInt(text);
}

export function identifier(value: unknown, pattern: RegExp): string {
  const result = string(value);
  if (!pattern.test(result)) throw new Error(`Invalid identifier: ${result}`);
  return result;
}
