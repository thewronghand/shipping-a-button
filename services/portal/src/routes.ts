export type Route =
  | { type: "index" }
  | { type: "slash"; mid: string }
  | { type: "merchant"; mid: string }
  | { type: "period"; mid: string; period: string }
  | { type: "api-list"; name: "merchants" | "periods" | "counter" }
  | { type: "api-figure"; mid: string; period: string; name: "summary" | "daily" };

export function dependencies(found: Route): ("hierarchy" | "settlement" | "counter")[] {
  if (found.type === "index" || found.type === "slash") return ["hierarchy"];
  if (found.type === "api-list") return [found.name === "merchants" ? "hierarchy" : found.name === "periods" ? "settlement" : "counter"];
  if (found.type === "api-figure") return ["settlement"];
  return found.type === "merchant" ? ["hierarchy", "settlement"] : ["hierarchy", "settlement", "counter"];
}

export function route(path: string): Route | undefined {
  if (path === "/" || path === "/index.html") return { type: "index" };
  let match = /^\/m\/(M\d{3})$/.exec(path);
  if (match) return { type: "slash", mid: match[1] };
  match = /^\/m\/(M\d{3})\/(?:index\.html)?$/.exec(path);
  if (match) return { type: "merchant", mid: match[1] };
  match = /^\/m\/(M\d{3})\/(\d{4}-\d{2})\.html$/.exec(path);
  if (match) return { type: "period", mid: match[1], period: match[2] };
  match = /^\/api\/(merchants|periods|counter)\.json$/.exec(path);
  if (match) return { type: "api-list", name: match[1] as "merchants" | "periods" | "counter" };
  match = /^\/api\/m\/(M\d{3})\/(\d{4}-\d{2})\/(summary|daily)\.json$/.exec(path);
  if (match) return { type: "api-figure", mid: match[1], period: match[2], name: match[3] as "summary" | "daily" };
  return undefined;
}
