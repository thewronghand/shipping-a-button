import type { Counter } from "@acme/kernel";
import { utcTimestamp } from "@acme/kernel/errors";
import { getJson, json, origins } from "../edge.ts";

export const runtime = "edge";

export function GET(): Promise<Response> {
  return json(async () => ({ ...await getJson<Counter>(origins.counter, "/internal/counter"), counted_at: utcTimestamp() }));
}
