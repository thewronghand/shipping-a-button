// shellcheck over the repository's own shell scripts (Chapter 4, S-05; review
// r1 minor 9, r2 nit 1): tools/*.sh, tools/load/*.sh and infra/*.sh.
// Chapter 0's frozen baseline/ is not checked. Runs only under Bazel
// (//tools:shellcheck_test), which provides the pinned shellcheck.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const shellcheck = fileURLToPath(new URL("shellcheck-bin", import.meta.url));

test("shellcheck finds nothing in tools/*.sh, tools/load/*.sh and infra/*.sh", { skip: !existsSync(shellcheck) && "not under Bazel" }, () => {
  const scripts = ["./", "./load/", "../infra/"].flatMap((dir) => {
    const url = new URL(dir, import.meta.url);
    return readdirSync(url).filter((name) => name.endsWith(".sh")).map((name) => fileURLToPath(new URL(name, url)));
  });
  assert.ok(scripts.length >= 11, `found only ${scripts.length} scripts`);
  const result = spawnSync(shellcheck, ["--norc", "--shell=bash", "--severity=style", ...scripts], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
