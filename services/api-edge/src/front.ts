import { completion, pinResponseHeaders, stripNextControlHeaders } from "@acme/kernel/front";
import type { NextHandler } from "@acme/kernel/front";
import { HttpError, requestPath, requireGet } from "@acme/kernel/http";
import type { Handler } from "@acme/kernel/http";
import { dependencies, route } from "@acme/kernel/routes";

type Dependency = "hierarchy" | "settlement" | "counter";

// Same raw admission as portal-next (Chapter 1 allow-list on the raw target),
// restricted to the FR-5 JSON routes. Next's edge sandbox cannot host a Node
// HTTP server, so this Node process fronts it; only the route handlers run
// as `runtime = 'edge'`.
export function apiFront(available: (name: Dependency) => Promise<boolean>, render: NextHandler): Handler {
  return async (request, response) => {
    requireGet(request);
    const path = requestPath(request);
    const found = route(path);
    if (!found || (found.type !== "api-list" && found.type !== "api-figure")) throw new HttpError(404, "not found");
    if (!(await Promise.all(dependencies(found).map((name) => available(name)))).every(Boolean)) throw new HttpError(503, "route dependencies unavailable");
    stripNextControlHeaders(request);
    // The baseline ignores the query; Next only sees the exact admitted path.
    request.url = path;
    const outcome = completion(response);
    const restore = pinResponseHeaders(response, { "Connection": "close" }, ["Content-Type"], true);
    // The buffered body is only framed when Next ends the response, which may
    // happen after render() resolves; restoring earlier would drop it.
    response.once("close", restore);
    try {
      await render(request, response);
    } catch (error: unknown) {
      if (response.headersSent) response.destroy(error instanceof Error ? error : new Error(String(error)));
      // The kernel writes its error reply with the original methods.
      else restore();
      throw error;
    }
    await outcome;
  };
}
