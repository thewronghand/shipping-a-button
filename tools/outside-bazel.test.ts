// A test file whose data only Bazel provides skips when that data is absent,
// as when it is run with plain `node --test` from a checkout (T5 review):
// button-worker.test.ts once waited forever for a workerd that could not
// start. A copy of it is run where neither the Worker's dist nor workerd is.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("button-worker.test.ts skips every test outside Bazel", () => {
  const directory = mkdtempSync(join(tmpdir(), "outside-bazel-"));
  try {
    mkdirSync(join(directory, "tools"));
    const copy = join(directory, "tools", "button-worker.test.ts");
    copyFileSync(new URL("button-worker.test.ts", import.meta.url), copy);
    // Without the runner's own variable, which would make the copy report
    // to this runner instead of printing.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", copy], { encoding: "utf8", env, timeout: 20_000 });
    assert.equal(result.signal, null, "it finished on its own");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const count = (name: string): number => Number(new RegExp(`^# ${name} (\\d+)$`, "m").exec(result.stdout)?.[1]);
    assert.ok(count("skipped") > 0, result.stdout);
    assert.equal(count("pass"), 0);
    assert.equal(count("fail"), 0);
  }
  finally { rmSync(directory, { recursive: true, force: true }); }
});
