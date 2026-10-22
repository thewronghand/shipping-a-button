import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { identifier, topics } from "@acme/kernel";
import type { BeaconEvent, Topic } from "@acme/kernel";
import { HttpError, readJson, requestPath, requireGet, writeResponse } from "@acme/kernel/http";
import type { Handler } from "@acme/kernel/http";

export function requireInteractionMethod(request: IncomingMessage): void {
  if (request.method === "POST" && requestPath(request) === "/i/button-hovered") return;
  requireGet(request);
}

export function interactionHandler(publish: (topic: Topic, event: BeaconEvent, key?: string) => Promise<void>): Handler {
  return async (request, response) => {
    // Only hover is observable exclusively in the browser (README C-11).
    requireInteractionMethod(request);
    if (request.method === "GET") throw new HttpError(404, "not found");
    const input = await readJson(request);
    let merchant_id: string | undefined;
    let period: string | undefined;
    try {
      if (input.merchant_id !== undefined) merchant_id = identifier(input.merchant_id, /^M\d{3}$/);
      if (input.period !== undefined) period = identifier(input.period, /^\d{4}-\d{2}$/);
    } catch { throw new HttpError(400, "invalid beacon context"); }
    const event: BeaconEvent = {
      schema_version: 1, event_id: randomUUID(), type: "ButtonHovered", occurred_at: new Date().toISOString(),
      ...(merchant_id === undefined ? {} : { merchant_id }), ...(period === undefined ? {} : { period }),
    };
    await publish(topics["button-hovered"], event, merchant_id);
    await writeResponse(response, 204, "");
  };
}
