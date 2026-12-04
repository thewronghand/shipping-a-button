// Probe Worker on 8081, mirroring the kernel's separate probe listener: the
// data socket never answers /healthz or /readyz (those are 404 publicly).
export default {
  fetch(request: Request): Response {
    const path = new URL(request.url).pathname;
    if (request.method !== "GET") return new Response("GET only\n", { status: 405, headers: { "Content-Type": "text/plain" } });
    if (path !== "/healthz" && path !== "/readyz") return new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain" } });
    return new Response("ok\n", { status: 200, headers: { "Content-Type": "text/plain" } });
  },
};
