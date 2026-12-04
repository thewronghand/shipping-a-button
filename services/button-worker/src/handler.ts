// workerd Worker in front of button (D3/D4). The ingress sends only
// ^/m/M[0-9]{3}/[0-9]{4}-[0-9]{2}\.csv$ here; button still decides the status,
// writes the CSV and counts the press (FR-4).

export interface Env {
  // workerd `external` service bound to button.acme.svc.cluster.local:8080.
  BUTTON: { fetch(request: Request): Promise<Response> };
}

export const statementPath = /^\/m\/M[0-9]{3}\/[0-9]{4}-[0-9]{2}\.csv$/;
export const upstreamOrigin = "http://button.acme.svc.cluster.local:8080";

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain", "Content-Length": String(body.length) } });
}

// Only method, path and query travel upstream. No client header is copied,
// so the Worker adds nothing that could change button's behaviour, and the
// Host names button so the outbound sidecar routes it over mTLS.
export function upstreamRequest(request: Request): Request {
  const url = new URL(request.url);
  return new Request(upstreamOrigin + url.pathname + url.search, { method: request.method, signal: request.signal });
}

export async function handle(request: Request, env: Env): Promise<Response> {
  if (!statementPath.test(new URL(request.url).pathname)) return plain(404, "not found\n");
  let response: Response;
  try { response = await env.BUTTON.fetch(upstreamRequest(request)); }
  catch { return plain(502, "bad gateway\n"); }
  // Status, Date, Content-Type, Content-Disposition and Content-Length pass
  // through; workerd frames a known-length body with Content-Length (T1
  // spike). Connection is hop-by-hop: the ingress closes every connection.
  const headers = new Headers();
  for (const name of ["Date", "Content-Type", "Content-Disposition", "Content-Length"]) {
    const value = response.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}
