// Bazel action behind //:baseline_fixtures. js_run_binary runs it in the root
// of the output tree, where baseline/button.pl has been copied; Chapter 0's
// generator then writes baseline/data/ and baseline/out/ next to that copy,
// as kernel/src/prepare-fixtures.ts does in a working copy for `bun run test`.
import { execFileSync } from "node:child_process";

for (const command of ["generate", "build"]) execFileSync("perl", ["baseline/button.pl", command], { stdio: "inherit" });
