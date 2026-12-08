// kafkajs is patched twice (Chapter 4, S-05; review r1 major 1): Bun's
// postinstall runs services/kernel/src/patch-kafkajs.ts on the installed
// package, and rules_js applies services/patches/kafkajs@2.2.4.patch (pnpm's
// patchedDependencies). Both must write the same bytes: this applies the
// script to the published file and compares the result with the file rules_js
// patched. Runs only under Bazel (//tools:kafkajs_patch_test), which provides
// both.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const published = new URL("kafkajs-2.2.4-request-queue.js", import.meta.url);

test("patch-kafkajs.ts and kafkajs@2.2.4.patch patch kafkajs alike", { skip: !existsSync(published) && "not under Bazel" }, () => {
  const byPnpm = readFileSync(new URL("../services/kernel/node_modules/kafkajs/src/network/requestQueue/index.js", import.meta.url));
  const dir = mkdtempSync(join(process.env.TEST_TMPDIR ?? tmpdir(), "kafkajs-patch-"));
  try {
    const copy = join(dir, "index.js");
    // A writable copy: Bazel's outputs are read-only.
    writeFileSync(copy, readFileSync(published));
    assert.notDeepEqual(readFileSync(copy), byPnpm, "the published file is already patched");
    execFileSync(process.execPath, [fileURLToPath(new URL("../services/kernel/src/patch-kafkajs.ts", import.meta.url)), copy]);
    assert.deepEqual(readFileSync(copy), byPnpm);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
