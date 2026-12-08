import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { cachedReadiness, requireGet, serve } from "@acme/kernel/http";
import { publisher } from "@acme/kernel/kafka";
import { staticAssets } from "./assets.ts";
import { portalFront } from "./front.ts";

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
// The client asset allow-list is exactly this build's output (README C-15).
const assets = staticAssets(fileURLToPath(new URL("../.next/static", import.meta.url)));

const events = await publisher("portal-next");
const hierarchy = process.env.HIERARCHY_URL ?? "http://hierarchy.acme.svc.cluster.local:8080";
const settlement = process.env.SETTLEMENT_URL ?? "http://settlement.acme.svc.cluster.local:8080";
// counter is only probed: portal-leptos reads it for the counter hole.
const counterUrl = process.env.COUNTER_URL ?? "http://counter.acme.svc.cluster.local:8080";
const leptos = process.env.PORTAL_LEPTOS_URL ?? "http://portal-leptos.acme.svc.cluster.local:8080";
const downstream = { hierarchy, settlement, counter: counterUrl, "portal-leptos": leptos };
const available = Object.fromEntries(Object.entries(downstream).map(([name, url]) => [name, cachedReadiness(async () => {
  const probe = new URL("/readyz", url);
  probe.port = "8081";
  const response = await fetch(probe, { signal: AbortSignal.timeout(1_000) });
  await response.arrayBuffer();
  return response.ok;
})]));

serve(portalFront({ hierarchy, settlement, leptos }, (name) => available[name](), events.publish, (request, response) => render(request, response), assets),
  events.ready, events.stop, requireGet, events.beginShutdown);
