import { getJson, json, origins } from "../edge.ts";

export const runtime = "edge";

export function GET(): Promise<Response> {
  return json(async () => ({ periods: (await getJson<{ periods: string[] }>(origins.settlement, "/internal/periods")).periods }));
}
