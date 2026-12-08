// A test file whose data only Bazel provides skips outside Bazel, as when it
// is run with plain `node --test` from a checkout (T5 review):
// button-worker.test.ts once waited forever for a workerd that could not
// start. Under Bazel (TEST_SRCDIR set) the same missing data fails it
// instead (T6 review): a skip there would pass a broken test target. A copy
// of it is run where neither the Worker's dist nor workerd is, once without
// and once with TEST_SRCDIR.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The copy's TAP output and counts, with TEST_SRCDIR set to `srcdir` or unset.
function runCopy(srcdir: string | undefined): { result: SpawnSyncReturns<string>; count: (name: string) => number } {
  const directory = mkdtempSync(join(tmpdir(), "outside-bazel-"));
  try {
    mkdirSync(join(directory, "tools"));
    const copy = join(directory, "tools", "button-worker.test.ts");
    copyFileSync(new URL("button-worker.test.ts", import.meta.url), copy);
    // Without the runner's own variable, which would make the copy report
    // to this runner instead of printing.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.TEST_SRCDIR;
    if (srcdir !== undefined) env.TEST_SRCDIR = srcdir;
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", copy], { encoding: "utf8", env, timeout: 20_000 });
    const count = (name: string): number => Number(new RegExp(`^# ${name} (\\d+)$`, "m").exec(result.stdout)?.[1]);
    return { result, count };
  }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

test("button-worker.test.ts skips every test outside Bazel", () => {
  const { result, count } = runCopy(undefined);
  assert.equal(result.signal, null, "it finished on its own");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(count("skipped") > 0, result.stdout);
  assert.equal(count("pass"), 0);
  assert.equal(count("fail"), 0);
});

test("button-worker.test.ts fails every test under Bazel when its data is missing", () => {
  const { result, count } = runCopy(tmpdir());
  assert.equal(result.signal, null, "it finished on its own");
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.ok(count("fail") > 0, result.stdout);
  assert.equal(count("pass"), 0);
  assert.equal(count("skipped"), 0, result.stdout);
  assert.match(result.stdout, /button-worker\/dist\/ is missing under Bazel/);
});
