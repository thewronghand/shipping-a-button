// Runtime-neutral HTTP vocabulary: no Node built-ins, so Next's edge sandbox
// can import it as well as the Node front servers.
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function errorBody(status: number): string {
  return ({ 400: "bad request", 404: "not found", 405: "GET only", 408: "request timeout", 413: "request too large",
    500: "internal error", 502: "bad gateway", 503: "unavailable" } as Record<number, string>)[status] ?? "request failed";
}

// Upstream statuses map exactly as Chapter 1's kernel `upstream()` maps them.
export function upstreamStatus(status: number): number { return status === 404 ? 404 : status === 503 ? 503 : 502; }

export function utcTimestamp(): string { return new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC"; }
