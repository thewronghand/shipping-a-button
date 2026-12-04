import { errorBody, HttpError, upstreamStatus } from "@acme/kernel/errors";
import { parseJson, stringifyJson } from "@acme/kernel/json";

// Edge-sandbox code: Web APIs only. The kernel's JSON and error modules have
// no Node built-ins, so the BigInt serializer is the same function Chapter 1
// used — no port was needed. kernel/src/front.test.ts keeps these modules
// free of Node built-ins so the edge bundle can keep importing them.
export const origins = {
  hierarchy: process.env.HIERARCHY_URL ?? "http://hierarchy.acme.svc.cluster.local:8080",
  settlement: process.env.SETTLEMENT_URL ?? "http://settlement.acme.svc.cluster.local:8080",
  counter: process.env.COUNTER_URL ?? "http://counter.acme.svc.cluster.local:8080",
};

export async function getJson<T>(base: string, path: string): Promise<T> {
  let response: Response;
  try { response = await fetch(base + path, { signal: AbortSignal.timeout(10_000), cache: "no-store" }); }
  catch { throw new HttpError(502, `Unavailable upstream: ${base}`); }
  const text = await response.text();
  if (!response.ok) throw new HttpError(upstreamStatus(response.status), `Upstream ${response.status}: ${text.trim()}`);
  return parseJson(text) as T;
}

// Chapter 1 framing: exact Content-Type and a known Content-Length.
function respond(status: number, body: string, contentType: string): Response {
  const bytes = new TextEncoder().encode(body);
  return new Response(bytes, { status, headers: { "Content-Type": contentType, "Content-Length": String(bytes.byteLength) } });
}

export async function json(read: () => Promise<unknown>): Promise<Response> {
  try { return respond(200, stringifyJson(await read()) + "\n", "application/json; charset=utf-8"); }
  catch (error: unknown) {
    const status = error instanceof HttpError ? error.status : 500;
    console.error(error);
    return respond(status, errorBody(status) + "\n", "text/plain");
  }
}
