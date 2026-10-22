import { topics } from "@acme/kernel";
import { cachedReadiness, HttpError, json, requestPath, requireGet, serve } from "@acme/kernel/http";
import { startProjection } from "@acme/kernel/kafka";
import { Graphs } from "./graphs.ts";

const graphs = new Graphs();
const abort = new AbortController();
let projection: Awaited<ReturnType<typeof startProjection>> | undefined;
const graphReady = cachedReadiness(() => graphs.healthy());
// Start probes while stores initialize/retry so liveness does not turn a
// temporary store outage into a hierarchy crash loop.
const startup = (async () => {
  await graphs.initialize({ signal: abort.signal });
  projection = await startProjection("hierarchy", [topics.nodes, topics.edges], async (event, heartbeat) => {
    if (event.type === "EdgeAdded" || event.type === "DistributorRegistered" || event.type === "AgencyRegistered" || event.type === "MerchantRegistered") {
      await graphs.apply(event, { heartbeat, signal: abort.signal });
    } else throw new Error("Unexpected hierarchy event");
  });
})();
void startup.catch((error: unknown) => { if (!abort.signal.aborted) { console.error(error); process.exit(1); } });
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
}, () => projection?.ready() ? graphReady() : false, async () => {
  const stopping = projection?.stop();
  abort.abort();
  await startup.catch(() => {});
  await (stopping ?? projection?.stop());
  await graphs.close();
});
