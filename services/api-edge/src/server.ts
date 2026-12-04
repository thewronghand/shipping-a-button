import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { cachedReadiness, requireGet, serve } from "@acme/kernel/http";
import { apiFront } from "./front.ts";

// In the image this directory is the app directory of Next's standalone
// output; standalone's own server.js is replaced by this front server.
const dir = fileURLToPath(new URL("..", import.meta.url));
const { config } = JSON.parse(readFileSync(new URL("../.next/required-server-files.json", import.meta.url), "utf8")) as { config: NextConfig };
process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
// next is CommonJS (module.exports = createServer); its types only model
// the bundler-style default import, so load it through require.
const next = createRequire(import.meta.url)("next") as typeof import("next").default;
const app = next({ dev: false, dir, conf: config });
await app.prepare();
const render = app.getRequestHandler();

const downstream = {
  hierarchy: process.env.HIERARCHY_URL ?? "http://hierarchy.acme.svc.cluster.local:8080",
  settlement: process.env.SETTLEMENT_URL ?? "http://settlement.acme.svc.cluster.local:8080",
  counter: process.env.COUNTER_URL ?? "http://counter.acme.svc.cluster.local:8080",
};
const available = Object.fromEntries(Object.entries(downstream).map(([name, url]) => [name, cachedReadiness(async () => {
  const probe = new URL("/readyz", url);
  probe.port = "8081";
  const response = await fetch(probe, { signal: AbortSignal.timeout(1_000) });
  await response.arrayBuffer();
  return response.ok;
})]));

// No Kafka: the JSON API publishes nothing. Ready once Next is prepared.
serve(apiFront((name) => available[name](), (request, response) => render(request, response)), () => true, async () => {}, requireGet);
