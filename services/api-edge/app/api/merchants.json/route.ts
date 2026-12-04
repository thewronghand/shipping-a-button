import { publicMerchant } from "@acme/kernel";
import type { Merchant } from "@acme/kernel";
import { getJson, json, origins } from "../edge.ts";

export const runtime = "edge";

export function GET(): Promise<Response> {
  return json(async () => (await getJson<Merchant[]>(origins.hierarchy, "/internal/merchants")).map(publicMerchant));
}
