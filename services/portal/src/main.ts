import { cachedReadiness, requireGet, serve } from "@acme/kernel/http";
import { publisher } from "@acme/kernel/kafka";
import { portalHandler } from "./handler.ts";

const events = await publisher("portal");
const hierarchy = process.env.HIERARCHY_URL ?? "http://hierarchy.acme.svc.cluster.local:8080";
const settlement = process.env.SETTLEMENT_URL ?? "http://settlement.acme.svc.cluster.local:8080";
const counterUrl = process.env.COUNTER_URL ?? "http://counter.acme.svc.cluster.local:8080";
const downstream = { hierarchy, settlement, counter: counterUrl };
const available = Object.fromEntries(Object.entries(downstream).map(([name, url]) => [name, cachedReadiness(async () => {
  const probe = new URL("/readyz", url);
  probe.port = "8081";
  const response = await fetch(probe, { signal: AbortSignal.timeout(1_000) });
  await response.arrayBuffer();
  return response.ok;
})]));

serve(portalHandler(downstream, (name) => available[name](), events.publish), events.ready, events.stop, requireGet, events.beginShutdown);
