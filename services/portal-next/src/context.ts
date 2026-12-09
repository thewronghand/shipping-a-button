import type { Merchant } from "@acme/kernel";

// The front server and the Next bundle share one process but not one module
// instance: Next bundles its own copy of this file. The registry therefore
// lives on globalThis and is keyed by a per-request id the front server sets.
export const contextHeader = "x-acme-portal-request";

// The holes read their fragments from portal-leptos (Chapter 5, D1).
export interface Origins { leptos: string }
export type PageData =
  | { type: "index"; merchants: Merchant[] }
  | { type: "merchant"; periods: string[] }
  | { type: "period"; merchant: Merchant; periods: string[]; period: string };
export interface RequestContext {
  data: PageData;
  origins: Origins;
  // Called by a streaming hole whose downstream failed. Before the head was
  // sent it answers Chapter 1's 502; after it, the connection is destroyed so
  // the page never completes (README C-15).
  abort: (error: unknown) => void;
}

declare global {
  var acmePortalRequests: Map<string, RequestContext> | undefined;
}

function registry(): Map<string, RequestContext> {
  globalThis.acmePortalRequests ??= new Map<string, RequestContext>();
  return globalThis.acmePortalRequests;
}

export function register(id: string, context: RequestContext): void { registry().set(id, context); }
export function release(id: string): void { registry().delete(id); }
export function lookup(id: string | null): RequestContext | undefined { return id === null ? undefined : registry().get(id); }
