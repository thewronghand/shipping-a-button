// services/bun.lock and services/pnpm-lock.yaml resolve the same packages,
// edges and overrides (tools/lockfiles.ts; review r1 major 1), and the check
// notices a pnpm lockfile resolved under another override.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compare, readLockfiles } from "./lockfiles.ts";

const files = readLockfiles(fileURLToPath(new URL("../services/", import.meta.url)));

test("bun.lock and pnpm-lock.yaml agree", () => {
  assert.deepEqual(compare(files), []);
});

test("a pnpm-lock.yaml entry at another version or integrity is reported", () => {
  const moved = files.pnpmLock.replaceAll("glob@14.0.7", "glob@14.0.6");
  assert.notEqual(moved, files.pnpmLock);
  assert.ok(compare({ ...files, pnpmLock: moved }).some((line) => line.startsWith("package only in pnpm-lock.yaml: glob@14.0.6")));
  const integrity = /'?kafkajs@2\.2\.4'?:\n {4}resolution: \{integrity: (sha512-[^}]+)\}/.exec(files.pnpmLock)?.[1];
  assert.ok(integrity);
  const tampered = files.pnpmLock.replace(integrity, `${integrity.slice(0, -3)}AA=`);
  assert.ok(compare({ ...files, pnpmLock: tampered }).some((line) => line.startsWith("package only in pnpm-lock.yaml: kafkajs@2.2.4")));
});

test("an override that differs from package.json is reported", () => {
  const workspace = files.pnpmWorkspace.replace(/glob: \S+/, "glob: 13.0.6");
  assert.notEqual(workspace, files.pnpmWorkspace);
  assert.ok(compare({ ...files, pnpmWorkspace: workspace }).includes("override only in pnpm-workspace.yaml: glob 13.0.6"));
});
