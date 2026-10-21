import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { object } from "./validation.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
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
  await writeResponse(response, status, JSON.stringify(value) + "\n", "application/json; charset=utf-8");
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
    throw new HttpError(response.status === 404 ? 404 : 502, `Upstream ${response.status}: ${detail}`);
  }
  return response;
}

export async function getJson<T>(base: string, path: string): Promise<T> {
  return await (await upstream(base, path)).json() as T;
}

export function serve(handler: Handler, ready: () => boolean | Promise<boolean>, cleanup: () => Promise<void> = async () => {}): Server {
  const active = new Set<Promise<void>>();
  const server = createServer({ maxHeaderSize: 8_192, headersTimeout: 5_000, requestTimeout: 5_000, connectionsCheckingInterval: 1_000 }, (request, response) => {
    const work = (async () => {
      try {
        const path = requestPath(request);
        if (path === "/healthz" || path === "/readyz") {
          requireGet(request);
          const ok = path === "/healthz" || await ready();
          await writeResponse(response, ok ? 200 : 503, ok ? "ok\n" : "replaying or unavailable\n");
          return;
        }
        if (!await ready()) throw new HttpError(503, "replaying or unavailable");
        await handler(request, response);
      } catch (error: unknown) {
        const status = error instanceof HttpError ? error.status : 500;
        if (status >= 500) console.error(error);
        if (!response.headersSent) await writeResponse(response, status, `${error instanceof Error ? error.message : "internal error"}\n`);
      }
    })();
    active.add(work);
    void work.finally(() => active.delete(work));
  });
  server.listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 20_000);
    deadline.unref();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await Promise.all(active);
    await cleanup();
    clearTimeout(deadline);
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void shutdown().catch((error: unknown) => { console.error(error); process.exit(1); }); });
  return server;
}

export function utcTimestamp(): string { return new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC"; }
