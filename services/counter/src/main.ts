import { topics } from "@acme/kernel";
import type { Counter } from "@acme/kernel";
import { HttpError, json, requestPath, requireGet, serve } from "@acme/kernel/http";
import { startProjection } from "@acme/kernel/kafka";

const counter: Counter = { total: 0, by_merchant: {} };
const seen = new Set<string>();
const projection = await startProjection("counter", [topics.pressed], (event) => {
  if (event.type !== "ButtonPressed") throw new Error("Unexpected counter event");
  if (seen.has(event.event_id)) return;
  seen.add(event.event_id);
  counter.total++;
  counter.by_merchant[event.merchant_id] = (counter.by_merchant[event.merchant_id] ?? 0) + 1;
});
serve(async (request, response) => {
  requireGet(request);
  if (requestPath(request) !== "/internal/counter") throw new HttpError(404, "not found");
  await json(response, counter);
}, () => projection.ready(), () => projection.stop());
