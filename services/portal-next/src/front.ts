import { randomUUID } from "node:crypto";
import { topics } from "@acme/kernel";
import type { BeaconEvent, Merchant, Topic } from "@acme/kernel";
import { completion, pinResponseHeaders, stripNextControlHeaders } from "@acme/kernel/front";
import type { NextHandler } from "@acme/kernel/front";
import { getJson, HttpError, requestPath, requireGet, writeResponse } from "@acme/kernel/http";
import type { Handler } from "@acme/kernel/http";
import { dependencies, route } from "@acme/kernel/routes";
import { contextHeader, register, release } from "./context.ts";
import type { Origins, PageData } from "./context.ts";

type Dependency = "hierarchy" | "settlement" | "counter";
type Context = { merchant_id?: string; period?: string };

// The thin front server in front of Next (Chapter 2 contract shim). It sees the raw
// request target before Next normalizes anything and applies Chapter 1's
// allow-list: method -> 405, exact path -> 404, existence -> 404,
// slash -> 301, readiness -> 503. Only fully admitted HTML requests reach Next, and every
// status is decided before a byte of the streamed body is written.
export function portalFront(
  origins: Origins & { hierarchy: string },
  available: (name: Dependency) => Promise<boolean>,
  publish: (topic: Topic, event: BeaconEvent, key?: string) => Promise<void>,
  render: NextHandler,
): Handler {
  const { hierarchy } = origins;
  const getPeriods = async (): Promise<string[]> => (await getJson<{ periods: string[] }>(origins.settlement, "/internal/periods")).periods;

  return async (request, response) => {
    requireGet(request);
    const found = route(requestPath(request));
    // FR-5 JSON moved to api-edge; the ingress never routes /api/ here.
    if (!found || found.type === "api-list" || found.type === "api-figure") throw new HttpError(404, "not found");
    if (!(await Promise.all(dependencies(found).map((name) => available(name)))).every(Boolean)) throw new HttpError(503, "route dependencies unavailable");

    let data: PageData;
    let target: string;
    let context: Context = {};
    if (found.type === "index") {
      data = { type: "index", merchants: await getJson<Merchant[]>(hierarchy, "/internal/merchants") };
      target = "/";
    } else {
      const merchant = await getJson<Merchant>(hierarchy, `/internal/m/${found.mid}`);
      if (found.type === "slash") {
        await writeResponse(response, 301, "moved\n", "text/plain", { Location: `/m/${found.mid}/` });
        return;
      }
      const periods = await getPeriods();
      if (found.type === "merchant") {
        data = { type: "merchant", periods };
        target = `/m/${found.mid}`;
        context = { merchant_id: found.mid };
      } else {
        if (!periods.includes(found.period)) throw new HttpError(404, "not found");
        data = { type: "period", merchant, periods, period: found.period };
        target = `/m/${found.mid}/${found.period}`;
        context = { merchant_id: found.mid, period: found.period };
      }
    }

    if (!await stream(request, response, render, data, origins, target)) return;
    const event = (type: BeaconEvent["type"]): BeaconEvent => ({
      schema_version: 1, event_id: randomUUID(), type, occurred_at: new Date().toISOString(), ...context,
    });
    await publish(topics["page-viewed"], event("PageViewed"), context.merchant_id);
    // A successful period GET is the server-observable selection (Chapter 1).
    if (context.period !== undefined) await publish(topics["period-selected"], event("PeriodSelected"), context.merchant_id);
  };
}

// Hands an admitted request to Next under an internal path and resolves true
// only when the whole streamed 200 was handed to the OS ('finish').
async function stream(request: Parameters<Handler>[0], response: Parameters<Handler>[1], render: NextHandler, data: PageData, origins: Origins, target: string): Promise<boolean> {
  const id = randomUUID();
  register(id, {
    data, origins: { settlement: origins.settlement, counter: origins.counter },
    abort: (error: unknown) => {
      // The outcome must not depend on whether Next flushed the shell before
      // a hole failed: the 200 head is always committed, then the socket is
      // closed without completing the body (no terminating chunk on HTTP/1.1,
      // a short close-delimited body on HTTP/1.0).
      if (!response.headersSent && !response.destroyed) response.flushHeaders();
      response.destroy(error instanceof Error ? error : new Error(String(error)));
    },
  });
  stripNextControlHeaders(request);
  request.headers[contextHeader] = id;
  // Next routes the canonical internal path; the query was already ignored.
  request.url = target;
  const outcome = completion(response);
  const restore = pinResponseHeaders(response, { "Content-Type": "text/html; charset=utf-8", "Connection": "close" }, ["Content-Length"]);
  // Next may still write after render() resolves, so the pin stays until the
  // response is over.
  response.once("close", restore);
  try {
    try {
      await render(request, response);
    } catch (error: unknown) {
      if (response.headersSent) response.destroy(error instanceof Error ? error : new Error(String(error)));
      // The kernel writes its error reply with the original methods.
      else restore();
      throw error;
    }
    return await outcome && response.statusCode === 200;
  } finally { release(id); }
}
