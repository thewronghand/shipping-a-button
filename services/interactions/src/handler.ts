import { randomUUID } from "node:crypto";
import { beaconEventTypes, identifier, isBeaconType, topics } from "@acme/kernel";
import type { BeaconEvent, Topic } from "@acme/kernel";
import { HttpError, readJson, requestPath, writeResponse } from "@acme/kernel/http";
import type { Handler } from "@acme/kernel/http";

export function interactionHandler(publish: (topic: Topic, event: BeaconEvent, key?: string) => Promise<void>): Handler {
  return async (request, response) => {
    const match = /^\/i\/([a-z-]+)$/.exec(requestPath(request));
    if (!match || !isBeaconType(match[1])) throw new HttpError(404, "not found");
    if (request.method !== "POST") throw new HttpError(405, "POST only");
    const type = match[1];
    const input = await readJson(request);
    let merchant_id: string | undefined;
    let period: string | undefined;
    try {
      if (input.merchant_id !== undefined) merchant_id = identifier(input.merchant_id, /^M\d{3}$/);
      if (input.period !== undefined) period = identifier(input.period, /^\d{4}-\d{2}$/);
    } catch { throw new HttpError(400, "invalid beacon context"); }
    const event: BeaconEvent = {
      schema_version: 1, event_id: randomUUID(), type: beaconEventTypes[type], occurred_at: new Date().toISOString(),
      ...(merchant_id === undefined ? {} : { merchant_id }), ...(period === undefined ? {} : { period }),
    };
    await publish(topics[type], event, merchant_id);
    await writeResponse(response, 204, "");
  };
}
