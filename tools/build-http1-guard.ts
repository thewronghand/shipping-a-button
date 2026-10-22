// Optional maintainer tool; deployment uses the already embedded Wasm module.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../infra/envoy/http1-guard.rs", import.meta.url));
const repository = resolve(fileURLToPath(new URL("../", import.meta.url)));
const manifest = new URL("../infra/k8s/20-mesh.yaml", import.meta.url);
const directory = mkdtempSync(join(tmpdir(), "button-http1-guard-"));
try {
  const output = join(directory, "guard.wasm");
  execFileSync("rustc", [source, `--remap-path-prefix=${repository}=.`, "--edition=2021", "--crate-type=cdylib", "--target=wasm32-unknown-unknown", "-Copt-level=z", "-Clto=yes", "-Cpanic=abort", "-Cstrip=symbols", "-o", output], { stdio: "inherit" });
  const yaml = readFileSync(manifest, "utf8");
  if (!/(inline_bytes: ")[^"]*(" # http1-guard)/.test(yaml)) throw new Error("Missing Wasm payload marker");
  const updated = yaml.replace(/(inline_bytes: ")[^"]*(" # http1-guard)/, `$1${readFileSync(output).toString("base64")}$2`);
  if (updated !== yaml) writeFileSync(manifest, updated);
} finally { rmSync(directory, { recursive: true, force: true }); }
