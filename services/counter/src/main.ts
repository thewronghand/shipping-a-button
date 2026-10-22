import { topics } from "@acme/kernel";
import { HttpError, json, requestPath, requireGet, serve } from "@acme/kernel/http";
import { startProjection } from "@acme/kernel/kafka";
import { PressCounter } from "./projection.ts";

const counter = new PressCounter();
const projection = await startProjection("counter", [topics.pressed], (event) => {
  if (event.type !== "ButtonPressed") throw new Error("Unexpected counter event");
  counter.apply(event);
});
serve(async (request, response) => {
  requireGet(request);
  if (requestPath(request) !== "/internal/counter") throw new HttpError(404, "not found");
  await json(response, counter.value);
}, () => projection.ready(), () => projection.stop());
