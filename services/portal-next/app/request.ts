import { headers } from "next/headers";
import { connection } from "next/server";
import { contextHeader, lookup } from "../src/context.ts";
import type { PageData, RequestContext } from "../src/context.ts";

// Pages only render requests the front server admitted. Reading a request
// header is dynamic, so every caller sits inside a Suspense boundary.
export async function admitted<T extends PageData["type"]>(type: T): Promise<RequestContext & { data: Extract<PageData, { type: T }> }> {
  const context = lookup((await headers()).get(contextHeader));
  if (context === undefined || context.data.type !== type) throw new Error("Request was not admitted by the front server");
  return context as RequestContext & { data: Extract<PageData, { type: T }> };
}

// A hole's downstream failure destroys the connection instead of streaming a
// 200 with missing figures; Chapter 1 would have answered 502 instead.
// `connection()` keeps Next's request-time prospective prerender (which
// rejects every fetch it leaves pending) from issuing downstream reads at all.
export async function hole<T>(context: RequestContext, read: () => Promise<T>): Promise<T> {
  await connection();
  try { return await read(); }
  catch (error: unknown) { context.abort(error); throw error; }
}
