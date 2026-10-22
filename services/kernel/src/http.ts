import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { object } from "./validation.ts";
import { parseJson, stringifyJson } from "./json.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function errorBody(status: number): string {
  return ({ 400: "bad request", 404: "not found", 405: "GET only", 408: "request timeout", 413: "request too large",
    500: "internal error", 502: "bad gateway", 503: "unavailable" } as Record<number, string>)[status] ?? "request failed";
}

export type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;
export function requestPath(request: IncomingMessage): string { return (request.url ?? "").split("?", 1)[0]; }

export async function writeResponse(response: ServerResponse, status: number, body: string | Buffer, contentType = "text/plain", extra: Record<string, string> = {}): Promise<boolean> {
  if (response.destroyed) return false;
  return new Promise<boolean>((resolve) => {
    let completed = false;
    const done = (success: boolean): void => {
      if (completed) return;
      completed = true;
      resolve(success);
    };
    response.once("error", () => done(false));
    response.once("close", () => done(false));
    // finish means all bytes were accepted by the OS, not read by the peer.
    response.once("finish", () => done(response.writableFinished && !response.errored));
    try {
      response.writeHead(status, { "Content-Type": contentType, "Content-Length": Buffer.byteLength(body), "Connection": "close", ...extra });
      response.end(body);
    } catch (error: unknown) {
      done(false);
      response.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export async function json(response: ServerResponse, value: unknown, status = 200): Promise<void> {
  await writeResponse(response, status, stringifyJson(value) + "\n", "application/json; charset=utf-8");
}

export function requireGet(request: IncomingMessage): void {
  if (request.method !== "GET") throw new HttpError(405, "GET only");
}

export async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    length += bytes.length;
    if (length > 4_096) throw new HttpError(413, "beacon too large");
    chunks.push(bytes);
  }
  try { return object(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown); }
  catch { throw new HttpError(400, "invalid JSON object"); }
}

export async function upstream(base: string, path: string): Promise<Response> {
  let response: Response;
  try { response = await fetch(base + path, { signal: AbortSignal.timeout(10_000) }); }
  catch { throw new HttpError(502, `Unavailable upstream: ${base}`); }
  if (!response.ok) {
    const detail = (await response.text()).trim();
    throw new HttpError(response.status === 404 ? 404 : response.status === 503 ? 503 : 502, `Upstream ${response.status}: ${detail}`);
  }
  return response;
}

export async function getJson<T>(base: string, path: string): Promise<T> {
  return parseJson(await (await upstream(base, path)).text()) as T;
}

export function cachedReadiness(check: () => Promise<boolean>, ttlMs = 2_000): () => Promise<boolean> {
  let expires = 0;
  let value = false;
  let pending: Promise<boolean> | undefined;
  return async () => {
    if (Date.now() < expires) return value;
    pending ??= check().catch(() => false).then((ok) => {
      value = ok;
      expires = Date.now() + ttlMs;
      pending = undefined;
      return ok;
    });
    return pending;
  };
}

export function httpServers(handler: Handler, ready: () => boolean | Promise<boolean>, checkMethod: (request: IncomingMessage) => void = requireGet): { application: Server; probes: Server; drain: () => Promise<void> } {
  const active = new Set<Promise<void>>();
  const admitted = new WeakSet<IncomingMessage["socket"]>();
  // Leave room for both proxies' forwarding headers beyond the client envelope.
  const application = createServer({ maxHeaderSize: 32_768, headersTimeout: 5_000, requestTimeout: 5_000, connectionsCheckingInterval: 1_000 }, (request, response) => {
    // Connection: close alone does not prevent Node from dispatching a pipeline
    // before the asynchronous first handler finishes. Only its first may act.
    if (admitted.has(request.socket)) return;
    admitted.add(request.socket);
    const work = (async () => {
      try {
        checkMethod(request);
        const path = requestPath(request);
        if (path === "/healthz" || path === "/readyz") {
          requireGet(request);
          throw new HttpError(404, "not found");
        }
        if (!await ready()) throw new HttpError(503, "replaying or unavailable");
        await handler(request, response);
      } catch (error: unknown) {
        const status = error instanceof HttpError ? error.status : 500;
        console.error(error);
        if (!response.headersSent) await writeResponse(response, status, errorBody(status) + "\n");
      }
    })();
    active.add(work);
    void work.finally(() => active.delete(work));
  });
  const probes = createServer((request, response) => {
    void (async () => {
      const path = requestPath(request);
      if (request.method !== "GET") { await writeResponse(response, 405, "GET only\n"); return; }
      if (path !== "/healthz" && path !== "/readyz") { await writeResponse(response, 404, "not found\n"); return; }
      const ok = path === "/healthz" || await ready();
      await writeResponse(response, ok ? 200 : 503, ok ? "ok\n" : "unavailable\n");
    })().catch(async (error: unknown) => { console.error(error); await writeResponse(response, 503, "unavailable\n"); });
  });
  return { application, probes, drain: async () => { await Promise.all(active); } };
}

export function serve(handler: Handler, ready: () => boolean | Promise<boolean>, cleanup: () => Promise<void> = async () => {}, checkMethod: (request: IncomingMessage) => void = requireGet, beginShutdown: () => void = () => {}): Server {
  const { application, probes, drain } = httpServers(handler, ready, checkMethod);
  application.listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
  probes.listen(Number(process.env.PROBE_PORT ?? 8081), "0.0.0.0");
  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    beginShutdown();
    const deadline = setTimeout(() => process.exit(1), 20_000);
    deadline.unref();
    await Promise.all([application, probes].map((server) => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))));
    await drain();
    await cleanup();
    clearTimeout(deadline);
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void shutdown().catch((error: unknown) => { console.error(error); process.exit(1); }); });
  return application;
}

export function utcTimestamp(): string { return new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC"; }
