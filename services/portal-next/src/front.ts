import { randomUUID } from "node:crypto";
import { topics } from "@acme/kernel";
import type { BeaconEvent, Merchant, Topic } from "@acme/kernel";
import { completion, pinResponseHeaders, stripNextControlHeaders } from "@acme/kernel/front";
import type { NextHandler } from "@acme/kernel/front";
import { errorBody, getJson, HttpError, requestPath, requireGet, writeResponse } from "@acme/kernel/http";
import type { Handler } from "@acme/kernel/http";
import { dependencies, route } from "@acme/kernel/routes";
import { assetHeaders } from "./assets.ts";
import type { Assets } from "./assets.ts";
import { contextHeader, register, release } from "./context.ts";
import type { Origins, PageData } from "./context.ts";

type Dependency = "hierarchy" | "settlement" | "counter" | "portal-leptos";
type Context = { merchant_id?: string; period?: string };

// The thin front server in front of Next (Chapter 2 contract shim). It sees the raw
// request target before Next normalizes anything and applies Chapter 1's
// allow-list: method -> 405, exact path -> 404, existence -> 404,
// slash -> 301, readiness -> 503. Only fully admitted HTML requests reach Next, and every
// status is decided before a byte of the streamed body is written. The one
// addition is the build's exact client asset list (README C-15), answered
// here from memory after the method check; Next never sees those requests.
export function portalFront(
  origins: Origins & { hierarchy: string; settlement: string },
  available: (name: Dependency) => Promise<boolean>,
  publish: (topic: Topic, event: BeaconEvent, key?: string) => Promise<void>,
  render: NextHandler,
  assets: Assets,
): Handler {
  const { hierarchy } = origins;
  const getPeriods = async (): Promise<string[]> => (await getJson<{ periods: string[] }>(origins.settlement, "/internal/periods")).periods;

  return async (request, response) => {
    requireGet(request);
    // Exact match on the raw path; the query is ignored, as on every route.
    const asset = assets.get(requestPath(request));
    if (asset !== undefined) {
      await writeResponse(response, 200, asset.body, asset.type, assetHeaders);
      return;
    }
    const found = route(requestPath(request));
    // FR-5 JSON moved to api-edge; the ingress never routes /api/ here.
    if (!found || found.type === "api-list" || found.type === "api-figure") throw new HttpError(404, "not found");
    // A period page's holes are rendered by portal-leptos from settlement and
    // counter, which stay dependencies of the route as before (Chapter 5).
    const needed: Dependency[] = found.type === "period" ? [...dependencies(found), "portal-leptos"] : dependencies(found);
    if (!(await Promise.all(needed.map((name) => available(name)))).every(Boolean)) throw new HttpError(503, "route dependencies unavailable");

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
    await publish(topics["page-viewed"], beaconEvent("PageViewed", context), context.merchant_id);
    // A successful period GET is the server-observable selection (Chapter 1).
    if (context.period !== undefined) await publish(topics["period-selected"], beaconEvent("PeriodSelected", context), context.merchant_id);
  };
}

// The beacon a served page publishes. tools/contract-golden.ts writes the
// contract golden files from it with a fixed ID and time.
export function beaconEvent(type: BeaconEvent["type"], context: Context, event_id = randomUUID(), occurred_at = new Date().toISOString()): BeaconEvent {
  return { schema_version: 1, event_id, type, occurred_at, ...context };
}

// Hands an admitted request to Next under an internal path and resolves true
// only when the whole streamed 200 was handed to the OS ('finish').
async function stream(request: Parameters<Handler>[0], response: Parameters<Handler>[1], render: NextHandler, data: PageData, origins: Origins, target: string): Promise<boolean> {
  const id = randomUUID();
  let answered = false;
  register(id, {
    data, origins: { leptos: origins.leptos },
    abort: (error: unknown) => {
      if (answered || response.destroyed) return;
      if (response.headersSent) {
        // After the 200 head (README C-15): close the socket without
        // completing the body (no terminating chunk on HTTP/1.1, a short
        // close-delimited body on HTTP/1.0).
        response.destroy(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      // Before the head was committed (Next 16.5.0 commits it with
      // flushHeaders() on its first chunk): Chapter 1's answer, written by the
      // kernel's writer with its error body, Content-Length framed. Next keeps
      // rendering for a moment, so its later calls are swallowed for good.
      answered = true;
      console.log(error);
      restore();
      void writeResponse(response, 502, errorBody(502) + "\n");
      silence(response);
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
  response.once("close", () => { if (!answered) restore(); });
  try {
    try {
      await render(request, response);
    } catch (error: unknown) {
      if (answered) return false;
      if (response.headersSent) response.destroy(error instanceof Error ? error : new Error(String(error)));
      // The kernel writes its error reply with the original methods.
      else restore();
      throw error;
    }
    // A pre-head 502 is never a success, whatever statusCode Next assigns later.
    return !answered && await outcome && response.statusCode === 200;
  } finally { release(id); }
}

// Turns every method Next writes through into a no-op once the kernel has
// answered, so a render still in flight cannot add to the finished reply.
function silence(response: Parameters<Handler>[1]): void {
  response.setHeader = (() => response) as Parameters<Handler>[1]["setHeader"];
  response.appendHeader = (() => response) as Parameters<Handler>[1]["appendHeader"];
  response.removeHeader = (() => undefined) as Parameters<Handler>[1]["removeHeader"];
  response.writeHead = (() => response) as Parameters<Handler>[1]["writeHead"];
  response.flushHeaders = (() => undefined) as Parameters<Handler>[1]["flushHeaders"];
  response.write = (() => true) as Parameters<Handler>[1]["write"];
  response.end = (() => response) as Parameters<Handler>[1]["end"];
}
