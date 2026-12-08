// Chapter 5 (T6): checks the Dioxus Native desktop client against Chapter 0.
//
// ① Every one of the 73 baseline pages (the index, 18 merchant pages, 54
//   period screens) is drawn headless by the client (`--dump-html`) and must
//   give the same `pageFigures` as baseline/out: parity's own extractor,
//   unchanged. A screen whose fee rate cannot be derived from the public
//   summary fails here.
// ② Presses through the test seam (ACME_DESKTOP_SAVE_PATH), one screen per
//   distributor: the saved file is the golden statement byte for byte and the
//   counter rises by exactly one for that merchant; after them the directory
//   holds exactly those statements (no temporary file is left). A cancelled
//   dialog shows no message and sends nothing: the press that follows it is
//   the only one counted.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { pageFigures } from "./parity.ts";

const repository = new URL("../", import.meta.url);
const run = promisify(execFile);

interface Counter { total: number; by_merchant: Record<string, number> }
interface Options { binary: string; base: string; press: boolean }

function options(): Options {
  const usage = "Usage: node tools/desktop-check.ts --binary bazel-bin/desktop/dashboard/dashboard [--base-url http://127.0.0.1:8098] [--no-press]\n--no-press runs check ① only (no button presses).";
  if (process.argv.includes("--help")) { console.log(usage); process.exit(0); }
  const values = new Map<string, string>();
  let press = true;
  for (let index = 2; index < process.argv.length; index++) {
    const key = process.argv[index];
    if (key === "--no-press") { press = false; continue; }
    const value = process.argv[++index];
    if (!["--binary", "--base-url"].includes(key) || value === undefined) throw new Error(`Invalid option: ${key}\n${usage}`);
    values.set(key, value);
  }
  const binary = values.get("--binary");
  if (binary === undefined) throw new Error(`--binary is required\n${usage}`);
  return { binary: resolve(binary), base: (values.get("--base-url") ?? "http://127.0.0.1:8098").replace(/\/$/, ""), press };
}

async function htmlPaths(directory = "baseline/out", prefix = ""): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(new URL(directory + "/", repository), { withFileTypes: true })) {
    if (entry.isDirectory() && !(prefix === "" && entry.name === "api")) paths.push(...await htmlPaths(directory + "/" + entry.name, prefix + "/" + entry.name));
    else if (entry.name.endsWith(".html")) paths.push(prefix + "/" + entry.name);
  }
  return paths.sort();
}

// The client with the seam set to `save` (undefined: unset, the real dialog).
async function dashboard(binary: string, base: string, args: string[], save?: string): Promise<{ stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, ACME_DESKTOP_BASE_URL: base };
  delete env.ACME_DESKTOP_SAVE_PATH;
  if (save !== undefined) env.ACME_DESKTOP_SAVE_PATH = save;
  return run(binary, args, { env, maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
}

async function counter(base: string): Promise<Counter> {
  const response = await fetch(base + "/api/counter.json", { signal: AbortSignal.timeout(15_000) });
  assert.equal(response.status, 200, "/api/counter.json");
  return await response.json() as Counter;
}

// Waits until the counter shows exactly `delta` more presses than `before`,
// all for `merchant`, and still shows that a second later.
async function expectDelta(base: string, before: Counter, merchant: string, delta: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const current = await counter(base);
    assert.ok(current.total <= before.total + delta, `Extra presses: expected +${delta}, got +${current.total - before.total}`);
    if (current.total === before.total + delta) break;
    assert.ok(Date.now() < deadline, `Counter did not reach +${delta}`);
    await delay(100);
  }
  await delay(1_000);
  const after = await counter(base);
  assert.equal(after.total - before.total, delta, "counter total");
  for (const mid of new Set([...Object.keys(before.by_merchant), ...Object.keys(after.by_merchant)])) {
    assert.equal((after.by_merchant[mid] ?? 0) - (before.by_merchant[mid] ?? 0), mid === merchant ? delta : 0, mid);
  }
}

async function checkPages({ binary, base }: Options): Promise<void> {
  const pages = await htmlPaths();
  assert.equal(pages.length, 73, "Build the full baseline HTML first (perl baseline/button.pl build)");
  const failures: string[] = [];
  const check = async (path: string): Promise<void> => {
    const { stdout } = await dashboard(binary, base, ["--dump-html", path]);
    if (stdout.includes("fee rate not derivable")) { failures.push(`${path}: fee rate not derivable`); return; }
    const reference = pageFigures(await readFile(new URL("baseline/out" + path, repository), "utf8"));
    try { assert.deepEqual(pageFigures(stdout), reference, path); }
    catch (error: unknown) { failures.push(String(error)); }
  };
  // Four clients at a time; each holds one document in memory.
  for (let index = 0; index < pages.length; index += 4) await Promise.all(pages.slice(index, index + 4).map(check));
  assert.deepEqual(failures, [], `${failures.length} screens differ`);
  console.log(`PASS ①: ${pages.length} screens (1 index, 18 merchant, 54 period) drawn headless give baseline/out's pageFigures; every fee rate is the single one the figures admit.`);
}

async function checkPresses({ binary, base }: Options): Promise<number> {
  const golden = new Map((await readFile(new URL("golden/statements.sha256", repository), "utf8")).trimEnd().split("\n").map((line) => {
    const [hash, path] = line.split("  ");
    return [path, hash] as const;
  }));
  const directory = await mkdtemp(join(tmpdir(), "acme-desktop-"));
  let presses = 0;
  try {
    const press = async (merchant: string, period: string): Promise<void> => {
      const target = join(directory, `${merchant}-${period}.csv`);
      const before = await counter(base);
      const { stdout, stderr } = await dashboard(binary, base, ["--dump-html", `/m/${merchant}/${period}.html`, "--press"], target);
      presses++;
      const saved = await readFile(target);
      assert.equal(stderr, `press: saved ${saved.length} bytes to ${target}\n`);
      assert.ok(stdout.includes(`<p role="status">Saved ${saved.length} bytes to ${target}.</p>`), "the screen says where it saved");
      assert.equal(createHash("sha256").update(saved).digest("hex"), golden.get(`m/${merchant}/${period}.csv`), `${merchant}/${period} hash`);
      assert.deepEqual(saved, await readFile(new URL(`baseline/out/m/${merchant}/${period}.csv`, repository)), `${merchant}/${period} bytes`);
      await expectDelta(base, before, merchant, 1);
      console.log(`PASS ②: ${merchant} ${period}: ${saved.length} bytes equal golden and baseline/out; counter +1 for ${merchant} only.`);
    };
    // One merchant of each distributor (D01 Willow, D02 Cobalt, D03 Linden).
    await press("M002", "2026-07");
    await press("M008", "2026-08");
    await press("M016", "2026-09");
    // Every save renamed its temporary file over its target: nothing else is
    // in the directory, `.part` files included.
    assert.deepEqual((await readdir(directory)).sort(), ["M002-2026-07.csv", "M008-2026-08.csv", "M016-2026-09.csv"], "the directory after three presses");
    console.log("PASS ②: the directory holds the three statements and nothing else.");

    // Cancel, then press: only the press may count.
    const before = await counter(base);
    const cancelled = await dashboard(binary, base, ["--dump-html", "/m/M005/2026-08.html", "--press"], "");
    assert.equal(cancelled.stderr, "press: cancelled\n");
    assert.ok(cancelled.stdout.includes('<a class="button" href="2026-08.csv" download="acme-statement-M005-2026-08.csv">'), "the cancelled screen");
    assert.ok(!cancelled.stdout.includes('<p role="status">'), "a cancelled dialog shows no message");
    await press("M005", "2026-08");
    const after = await counter(base);
    assert.equal(after.total - before.total, 1, "cancel then press");
    console.log("PASS ②: a cancelled dialog showed no message and added no press; the press after it is the only one counted.");
  }
  finally { await rm(directory, { recursive: true, force: true }); }
  return presses;
}

async function main(): Promise<void> {
  const settings = options();
  assert.ok((await stat(settings.binary)).isFile(), settings.binary);
  await checkPages(settings);
  if (!settings.press) return;
  const presses = await checkPresses(settings);
  console.log(`PASS: desktop checks done; ${presses} presses made.`);
}

if (import.meta.main) {
  try { await main(); }
  catch (error: unknown) { console.log(error); process.exitCode = 1; }
}
