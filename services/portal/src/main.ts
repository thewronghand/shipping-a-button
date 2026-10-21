import { publicMerchant } from "@acme/kernel";
import type { Counter, Day, Merchant, Summary } from "@acme/kernel";
import { cachedReadiness, getJson, HttpError, json, requestPath, requireGet, serve, utcTimestamp, writeResponse } from "@acme/kernel/http";
import { indexPage, periodPage, redirectPage } from "./pages.ts";
import { dependencies, route } from "./routes.ts";

const hierarchy = process.env.HIERARCHY_URL ?? "http://hierarchy.acme.svc.cluster.local:8080";
const settlement = process.env.SETTLEMENT_URL ?? "http://settlement.acme.svc.cluster.local:8080";
const counterUrl = process.env.COUNTER_URL ?? "http://counter.acme.svc.cluster.local:8080";
const getPeriods = async (): Promise<string[]> => (await getJson<{ periods: string[] }>(settlement, "/internal/periods")).periods;
const getCounter = (): Promise<Counter> => getJson<Counter>(counterUrl, "/internal/counter");
const downstream = { hierarchy, settlement, counter: counterUrl };
const available = Object.fromEntries(Object.entries(downstream).map(([name, url]) => [name, cachedReadiness(async () => {
  const probe = new URL("/readyz", url);
  probe.port = "8081";
  const response = await fetch(probe, { signal: AbortSignal.timeout(1_000) });
  await response.arrayBuffer();
  return response.ok;
})]));

serve(async (request, response) => {
  requireGet(request);
  const found = route(requestPath(request));
  if (!found) throw new HttpError(404, "not found");
  if (!(await Promise.all(dependencies(found).map((name) => available[name]()))).every(Boolean)) throw new HttpError(503, "route dependencies unavailable");
  if (found.type === "index") {
    await writeResponse(response, 200, indexPage(await getJson<Merchant[]>(hierarchy, "/internal/merchants")), "text/html; charset=utf-8");
    return;
  }
  if (found.type === "api-list") {
    if (found.name === "merchants") await json(response, (await getJson<Merchant[]>(hierarchy, "/internal/merchants")).map(publicMerchant));
    else if (found.name === "periods") await json(response, { periods: await getPeriods() });
    else await json(response, { ...await getCounter(), counted_at: utcTimestamp() });
    return;
  }
  if (found.type === "api-figure") {
    await json(response, await getJson<unknown>(settlement, `/internal/m/${found.mid}/${found.period}/${found.name}`));
    return;
  }
  const merchant = await getJson<Merchant>(hierarchy, `/internal/m/${found.mid}`);
  if (found.type === "slash") {
    await writeResponse(response, 301, "moved\n", "text/plain", { Location: `/m/${found.mid}/` });
    return;
  }
  const periods = await getPeriods();
  if (found.type === "merchant") {
    await writeResponse(response, 200, redirectPage(periods.length ? `${periods.at(-1)}.html` : "../../"), "text/html; charset=utf-8");
    return;
  }
  if (!periods.includes(found.period)) throw new HttpError(404, "not found");
  const path = `/internal/m/${found.mid}/${found.period}`;
  const [summary, days, counter] = await Promise.all([
    getJson<Summary>(settlement, path + "/summary"), getJson<Day[]>(settlement, path + "/daily"), getCounter(),
  ]);
  await writeResponse(response, 200, periodPage(merchant, found.period, periods, days, summary, counter, utcTimestamp()), "text/html; charset=utf-8");
}, () => true);
