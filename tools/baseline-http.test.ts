import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { expectedStatuses, rawCases, rawSocketCase } from "./raw-http.ts";

test("every raw fixture agrees with the frozen Chapter 0 parser and press log in a temporary copy", async () => {
  // The frozen tree is read only. All server logs and copies live under tmpdir.
  const directory = await mkdtemp(join(tmpdir(), "button-round5-baseline-"));
  await copyFile(new URL("../baseline/button.pl", import.meta.url), join(directory, "button.pl"));
  await cp(new URL("../baseline/out/", import.meta.url), join(directory, "out"), { recursive: true });
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const child = spawn("perl", [join(directory, "button.pl"), "serve", "--port", String(port)], { stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  const log = async (): Promise<string[]> => (await readFile(join(directory, "logs/access.log"), "latin1")).trimEnd().split("\n").filter(Boolean);
  const presses = (lines: string[]): number => lines.filter((line) => /"GET \/m\/M001\/2026-07\.csv(?:\?\S*)? HTTP\/1\.[01]" 200 \d+$/.test(line)).length;
  try {
    let listening = false;
    for (let attempt = 0; attempt < 100 && !listening; attempt++) {
      listening = await new Promise<boolean>((resolve) => {
        const socket = connect({ host: "127.0.0.1", port });
        socket.once("error", () => resolve(false));
        socket.once("connect", () => { socket.end(); resolve(true); });
      });
      if (!listening) await delay(20);
    }
    assert.ok(listening, "Temporary baseline server did not start");
    let previousPresses = 0;
    for (const scenario of rawCases(new URL(base).host)) {
      const result = await rawSocketCase(base, scenario);
      assert.deepEqual(result.responses.map((response) => response.status), expectedStatuses(scenario.baselineStatus), scenario.name);
      if (scenario.bodyPath !== undefined) assert.deepEqual(result.responses[0].body, await readFile(join(directory, "out", scenario.bodyPath)), scenario.name + ": Chapter 0 body bytes");
      if (scenario.timeout) assert.ok(result.elapsed >= 4_500 && result.elapsed < 7_500, scenario.name);
      previousPresses += scenario.baselineDelta;
      // The server writes its CLF line immediately after closing the socket.
      // Wait for that line rather than racing a cross-process filesystem read.
      let actual = presses(await log());
      for (let attempt = 0; actual < previousPresses && attempt < 100; attempt++) { await delay(2); actual = presses(await log()); }
      assert.equal(actual, previousPresses, scenario.name + ": Chapter 0 press delta");
    }
    assert.equal(previousPresses, 29);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit");
    await rm(directory, { recursive: true, force: true });
  }
});
