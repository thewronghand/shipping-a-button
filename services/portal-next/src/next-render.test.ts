import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { NextConfig } from "next";
import type { Merchant } from "@acme/kernel";
import { httpServers, json, writeResponse } from "@acme/kernel/http";
import { staticAssets } from "./assets.ts";
import { contextHeader, lookup } from "./context.ts";
import { portalFront } from "./front.ts";

// The pre-head 502 against the real portal-next build, not a fake render. No
// downstream fault reaches that branch (the shell is flushed before any hole
// read), so the hole failure is injected by calling abort() before Next runs.
// It needs `next build`; without a build the test is skipped and says so.
const built = new URL("../.next/required-server-files.json", import.meta.url);

const merchant: Merchant = {
  merchant_id: "M001", merchant_name: "Shop", agency_id: "A01", agency_name: "Agency",
  distributor_id: "D01", distributor_name: "Distributor", fee_bp: 150,
};
const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

function exchange(base: string, version: "1.0" | "1.1"): Promise<{ text: string; ending: string }> {
  return new Promise((resolve) => {
    const socket = connect(Number(new URL(base).port), "127.0.0.1", () => socket.write(`GET /m/M001/2026-07.html HTTP/${version}\r\nHost: x\r\n\r\n`));
    let text = "";
    let ending = "close without FIN";
    socket.on("data", (chunk: Buffer) => { text += chunk.toString("latin1"); });
    socket.on("end", () => { ending = "FIN"; });
    socket.on("error", (error: NodeJS.ErrnoException) => { ending = error.code ?? "error"; });
    socket.on("close", () => resolve({ text, ending }));
  });
}

// The timeout keeps a stuck setup (Next failing to prepare) from holding up
// `bun run test` and up.sh.
test("real Next build: a hole failure before the head was committed answers Chapter 1's 502 and publishes nothing", { skip: existsSync(built) ? false : "portal-next is not built (run next build)", timeout: 60_000 }, async () => {
  const downstream = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "";
      if (url === "/internal/m/M001") await json(response, merchant);
      else if (url === "/internal/periods") await json(response, { periods: ["2026-07"] });
      else if (url.endsWith("/summary")) await json(response, { merchant_id: "M001", period: "2026-07", transactions: 1, amount: 1000, fee: 15, payout: 985 });
      else if (url.endsWith("/daily")) await json(response, []);
      else if (url === "/internal/counter") await json(response, { total: 0, by_merchant: {} });
      else await writeResponse(response, 404, "not found\n");
    })();
  });
  const backend = await listen(downstream);
  let application: Server | undefined;
  let app: ReturnType<typeof import("next").default> | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const dir = fileURLToPath(new URL("..", import.meta.url));
    const { config } = JSON.parse(readFileSync(built, "utf8")) as { config: NextConfig };
    process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
    const next = createRequire(import.meta.url)("next") as typeof import("next").default;
    app = next({ dev: false, dir, conf: config });
    await app.prepare();
    const render = app.getRequestHandler();
    const state = { preHead: false };
    const sent: string[] = [];
    const handler = portalFront({ hierarchy: backend, settlement: backend, counter: backend }, async () => true,
      async (topic) => { sent.push(topic); }, (request, response) => {
        if (state.preHead) lookup(String(request.headers[contextHeader]))?.abort(new Error("injected hole failure"));
        return render(request, response);
      }, staticAssets(fileURLToPath(new URL("../.next/static", import.meta.url))));
    const servers = httpServers(handler, () => true);
    application = servers.application;
    const { drain } = servers;
    const base = await listen(application);
    // Control: the same handler renders the real page to completion.
    const healthy = await exchange(base, "1.1");
    assert.match(healthy.text, /^HTTP\/1\.1 200 OK\r\n/);
    assert.match(healthy.text, /<\/html>\r\n0\r\n\r\n$/);
    await drain();
    assert.equal(sent.length, 2);
    sent.length = 0;

    state.preHead = true;
    for (const version of ["1.1", "1.0"] as const) {
      const failed = await exchange(base, version);
      assert.equal(failed.ending, "FIN", version);
      const [head, body] = failed.text.split("\r\n\r\n", 2);
      assert.match(head, /^HTTP\/1\.1 502 Bad Gateway\r\n/, version);
      assert.deepEqual(head.split("\r\n").slice(1).map((line) => line.split(":")[0].toLowerCase()).sort(), ["connection", "content-length", "content-type", "date"], version);
      assert.equal(body, "bad gateway\n", version);
    }
    // Next's render must settle so a drain is not held up.
    await Promise.race([drain(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("handler did not finish")), 5_000); })]);
    assert.deepEqual(sent, []);
  } finally {
    clearTimeout(timer);
    await Promise.all([application, downstream].filter((server) => server !== undefined).map(close));
    await app?.close();
  }
});
