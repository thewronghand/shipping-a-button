import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repository = new URL("../../../", import.meta.url);
const baseline = fileURLToPath(new URL("baseline/button.pl", repository));
// Prepare shared fixtures before the parallel test runner starts reading them.
if (!["merchants.csv", "transactions.csv"].every((file) => existsSync(new URL(`baseline/data/${file}`, repository)))) {
  execFileSync("perl", [baseline, "generate"], { stdio: "inherit" });
}
if (!existsSync(new URL("baseline/out/api/m/M018/2026-09/daily.json", repository))) {
  execFileSync("perl", [baseline, "build"], { stdio: "inherit" });
}
