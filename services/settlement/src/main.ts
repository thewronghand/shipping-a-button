import { Figures, statementCsv, summarize, topics } from "@acme/kernel";
import { HttpError, json, requestPath, requireGet, serve, writeResponse } from "@acme/kernel/http";
import { startProjection } from "@acme/kernel/kafka";

const figures = new Figures();
const projection = await startProjection("settlement", [topics.nodes, topics.transactions], (event) => {
  if (event.type === "MerchantRegistered") figures.registerMerchant(event.merchant_id, event.fee_bp);
  else if (event.type === "TransactionRecorded") figures.record(event);
  else if (event.type !== "AgencyRegistered" && event.type !== "DistributorRegistered") throw new Error("Unexpected settlement event");
});
const ready = (): boolean => projection.ready() && figures.complete && figures.merchantCount === 18;
serve(async (request, response) => {
  requireGet(request);
  const path = requestPath(request);
  if (path === "/internal/periods") { await json(response, { periods: figures.periods() }); return; }
  const match = /^\/internal\/m\/(M\d{3})\/(\d{4}-\d{2})\/(summary|daily|statement\.csv)$/.exec(path);
  if (!match || !figures.hasMerchant(match[1]) || !figures.periods().includes(match[2])) throw new HttpError(404, "not found");
  const [, merchant_id, period, action] = match;
  const days = figures.days(merchant_id, period);
  if (action === "statement.csv") await writeResponse(response, 200, statementCsv(days), "text/csv; charset=utf-8");
  else if (action === "daily") await json(response, days);
  else await json(response, { merchant_id, period, ...summarize(days) });
}, ready, () => projection.stop());
