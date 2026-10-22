import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { publicMerchant, topics } from "@acme/kernel";
import type { BeaconEvent, Counter, Day, Merchant, Summary, Topic } from "@acme/kernel";
import { getJson, HttpError, json, requestPath, requireGet, utcTimestamp, writeResponse } from "@acme/kernel/http";
import type { Handler } from "@acme/kernel/http";
import { indexPage, periodPage, redirectPage } from "./pages.ts";
import { dependencies, route } from "./routes.ts";

type Dependency = "hierarchy" | "settlement" | "counter";

export function portalHandler(
  origins: Record<Dependency, string>,
  available: (name: Dependency) => Promise<boolean>,
  publish: (topic: Topic, event: BeaconEvent, key?: string) => Promise<void>,
): Handler {
  const { hierarchy, settlement, counter: counterUrl } = origins;
  const getPeriods = async (): Promise<string[]> => (await getJson<{ periods: string[] }>(settlement, "/internal/periods")).periods;
  const getCounter = (): Promise<Counter> => getJson<Counter>(counterUrl, "/internal/counter");
  const viewed = async (response: ServerResponse, html: string, context: { merchant_id?: string; period?: string } = {}): Promise<void> => {
    if (!await writeResponse(response, 200, html, "text/html; charset=utf-8")) return;
    const event = (type: BeaconEvent["type"]): BeaconEvent => ({
      schema_version: 1, event_id: randomUUID(), type, occurred_at: new Date().toISOString(), ...context,
    });
    await publish(topics["page-viewed"], event("PageViewed"), context.merchant_id);
    // A successful period GET is the server-observable selection, including
    // direct navigation and reloads; browser click telemetry is unnecessary.
    if (context.period !== undefined) await publish(topics["period-selected"], event("PeriodSelected"), context.merchant_id);
  };

  return async (request, response) => {
    requireGet(request);
    const found = route(requestPath(request));
    if (!found) throw new HttpError(404, "not found");
    if (!(await Promise.all(dependencies(found).map((name) => available(name)))).every(Boolean)) throw new HttpError(503, "route dependencies unavailable");
    if (found.type === "index") {
      await viewed(response, indexPage(await getJson<Merchant[]>(hierarchy, "/internal/merchants")));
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
      await viewed(response, redirectPage(periods.length ? `${periods.at(-1)}.html` : "../../"), { merchant_id: found.mid });
      return;
    }
    if (!periods.includes(found.period)) throw new HttpError(404, "not found");
    const path = `/internal/m/${found.mid}/${found.period}`;
    const [summary, days, counter] = await Promise.all([
      getJson<Summary>(settlement, path + "/summary"), getJson<Day[]>(settlement, path + "/daily"), getCounter(),
    ]);
    await viewed(response, periodPage(merchant, found.period, periods, days, summary, counter, utcTimestamp()), { merchant_id: found.mid, period: found.period });
  };
}
