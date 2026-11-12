// Chapter 1 load experiment (S-01: "What if we have 200,001 users?").
// Each virtual user opens a statement page, presses the button (downloads the
// CSV) and pauses for a second. Stages come from the STAGES environment
// variable so that one script serves every step, up to the literal 200,001.
import http from "k6/http";
import { sleep } from "k6";
import { Counter } from "k6/metrics";

const base = __ENV.BASE_URL || "http://127.0.0.1:8098";
const pressed = new Counter("csv_200");

export const options = {
  stages: JSON.parse(__ENV.STAGES),
  discardResponseBodies: true,
  summaryTrendStats: ["p(50)", "p(95)", "max"],
};

// Print only the figures the experiment records, as one JSON line.
export function handleSummary(data) {
  const m = data.metrics;
  const v = (name, field) => (m[name] ? m[name].values[field] : null);
  return { stdout: "SUMMARY " + JSON.stringify({
    reqs: v("http_reqs", "count"), rps: v("http_reqs", "rate"), failed: v("http_req_failed", "rate"),
    csv200: v("csv_200", "count"), p50: v("http_req_duration", "p(50)"), p95: v("http_req_duration", "p(95)"),
    vusMax: v("vus_max", "value"),
  }) + "\n" };
}

export default function () {
  http.get(`${base}/m/M001/2026-09.html`, { tags: { page: "html" } });
  const response = http.get(`${base}/m/M001/2026-09.csv`, { tags: { page: "csv" } });
  if (response.status === 200) pressed.add(1);
  sleep(1);
}
