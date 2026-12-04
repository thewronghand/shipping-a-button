import type { IncomingMessage, ServerResponse } from "node:http";

// Shared by the Next front servers (portal-next, api-edge). Next 16.5.0 adds
// Vary/x-nextjs-*/Cache-Control/ETag headers, honours RSC and conditional
// request headers, and frames with keep-alive (T1 spike). Chapter 1 sent only
// Content-Type, Content-Length (when known) and Connection: close.

export type NextHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

// Request headers that switch Next away from an ordinary full render: RSC and
// router-state flight requests, prefetch/prerender control, conditionals.
const nextControl = /^(?:rsc|next-|x-nextjs-|x-middleware-|x-prerender-|x-now-|purpose$|if-)/i;

export function stripNextControlHeaders(request: IncomingMessage): void {
  for (const name of Object.keys(request.headers)) if (nextControl.test(name)) delete request.headers[name];
}

// Pin the response envelope while Next writes it, then hand the methods back.
// Next only sets headers with setHeader/appendHeader (send-payload.js,
// base-http/node.js); a writeHead header object is dropped too for safety.
// `passThrough` names the only headers Next itself may still set.
// `buffer` holds the body until Next ends it and frames it with
// Content-Length, as Chapter 1 did. Next 16.5.0 drops a route handler's own
// Content-Length and streams chunked (measured on api-edge). Pages stream, so
// only api-edge buffers.
export function pinResponseHeaders(response: ServerResponse, headers: Record<string, string>, passThrough: readonly string[], buffer = false): () => void {
  const { setHeader, appendHeader, removeHeader, writeHead, flushHeaders, write, end } = response;
  for (const [name, value] of Object.entries(headers)) setHeader.call(response, name, value);
  // Passed-through names keep Chapter 1's spelling (Next writes lowercase).
  const keep = new Map(passThrough.map((name) => [name.toLowerCase(), name]));
  response.setHeader = ((name: string, value: number | string | readonly string[]) => {
    const spelling = keep.get(name.toLowerCase());
    return spelling === undefined ? response : setHeader.call(response, spelling, value);
  }) as ServerResponse["setHeader"];
  response.appendHeader = ((_name: string, _value: string | readonly string[]) => response) as ServerResponse["appendHeader"];
  response.removeHeader = ((_name: string) => undefined) as ServerResponse["removeHeader"];
  response.writeHead = ((status: number) => {
    if (!buffer) return writeHead.call(response, status);
    response.statusCode = status;
    return response;
  }) as ServerResponse["writeHead"];
  if (buffer) {
    const chunks: Buffer[] = [];
    const collect = (chunk: unknown, encoding: unknown): void => {
      if (chunk === undefined || chunk === null || typeof chunk === "function") return;
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" ? encoding as BufferEncoding : "utf8") : Buffer.from(chunk as Uint8Array));
    };
    const callback = (...values: unknown[]): (() => void) | undefined => {
      const last = values.findLast((value) => typeof value === "function");
      return last as (() => void) | undefined;
    };
    response.flushHeaders = (() => undefined) as ServerResponse["flushHeaders"];
    response.write = ((chunk: unknown, encoding?: unknown, done?: unknown) => {
      collect(chunk, encoding);
      const next = callback(encoding, done);
      if (next) queueMicrotask(next);
      return true;
    }) as ServerResponse["write"];
    response.end = ((chunk?: unknown, encoding?: unknown, done?: unknown) => {
      collect(chunk, encoding);
      const body = Buffer.concat(chunks);
      setHeader.call(response, "Content-Length", body.length);
      // Node's end() sends implicit headers through this.writeHead, which is
      // deferred above; send the real head first.
      writeHead.call(response, response.statusCode);
      // The encoding argument is ignored for a Buffer chunk.
      return end.call(response, body, "latin1", callback(chunk, encoding, done));
    }) as ServerResponse["end"];
  }
  return () => {
    response.setHeader = setHeader;
    response.appendHeader = appendHeader;
    response.removeHeader = removeHeader;
    response.writeHead = writeHead;
    response.flushHeaders = flushHeaders;
    response.write = write;
    response.end = end;
  };
}

// Same rule as kernel writeResponse: `finish` with every byte handed to the OS
// and no stream error is success; error or close before finish is failure.
export function completion(response: ServerResponse): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (success: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(success);
    };
    response.once("error", () => done(false));
    response.once("close", () => done(false));
    response.once("finish", () => done(response.writableFinished && !response.errored));
  });
}
