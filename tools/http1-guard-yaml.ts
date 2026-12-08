// Bazel action behind //infra/envoy:http1_guard_yaml: embeds the guard Wasm
// built by rules_rust into 20-mesh.yaml as base64 `inline_bytes`.
// Usage: node http1-guard-yaml.ts <guard.wasm> <20-mesh.yaml> <output>
import { readFileSync, writeFileSync } from "node:fs";

const [wasm, manifest, output] = process.argv.slice(2);
if (!wasm || !manifest || !output) throw new Error("Usage: http1-guard-yaml.ts <guard.wasm> <20-mesh.yaml> <output>");
const marker = /(inline_bytes: ")[^"]*(" # http1-guard)/;
const yaml = readFileSync(manifest, "utf8");
if (!marker.test(yaml)) throw new Error("Missing Wasm payload marker");
writeFileSync(output, yaml.replace(marker, `$1${readFileSync(wasm).toString("base64")}$2`));
