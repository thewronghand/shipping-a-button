import { topics } from "@acme/kernel";
import { HttpError, json, requestPath, requireGet, serve } from "@acme/kernel/http";
import { startProjection } from "@acme/kernel/kafka";
import { Graphs } from "./graphs.ts";

const graphs = new Graphs();
await graphs.initialize();
const projection = await startProjection("hierarchy", [topics.nodes, topics.edges], async (event) => {
  if (event.type === "EdgeAdded" || event.type === "DistributorRegistered" || event.type === "AgencyRegistered" || event.type === "MerchantRegistered") await graphs.apply(event);
  else throw new Error("Unexpected hierarchy event");
});
serve(async (request, response) => {
  requireGet(request);
  const path = requestPath(request);
  if (path === "/internal/merchants") { await json(response, await graphs.merchants()); return; }
  const match = /^\/internal\/m\/(M\d{3})$/.exec(path);
  if (match) {
    const merchant = (await graphs.merchants(match[1]))[0];
    if (!merchant) throw new HttpError(404, "not found");
    await json(response, merchant);
    return;
  }
  throw new HttpError(404, "not found");
}, () => projection.ready(), async () => { await projection.stop(); await graphs.close(); });
