import { topics } from "@acme/kernel";
import { requireGet, serve, upstream } from "@acme/kernel/http";
import { publisher } from "@acme/kernel/kafka";
import { buttonHandler } from "./handler.ts";

const events = await publisher("button");
const settlement = process.env.SETTLEMENT_URL ?? "http://settlement.acme.svc.cluster.local:8080";
serve(buttonHandler(async (mid, period) => {
  const response = await upstream(settlement, `/internal/m/${mid}/${period}/statement.csv`);
  return Buffer.from(await response.arrayBuffer());
}, (event) => events.publish(topics.pressed, event, event.merchant_id)), events.ready, events.stop, requireGet, events.beginShutdown);
