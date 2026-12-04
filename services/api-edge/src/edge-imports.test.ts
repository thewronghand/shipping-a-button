import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const services = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const kernelExports = (JSON.parse(readFileSync(join(services, "kernel/package.json"), "utf8")) as { exports: Record<string, string> }).exports;

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// Every specifier (static, type-only and re-exports included) of one module.
function specifiers(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm), ...text.matchAll(/^\s*import\s+"([^"]+)"/gm), ...text.matchAll(/\bimport\s*\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1]);
}

// The edge sandbox has Web APIs only. Follow the route handlers' imports
// through the kernel and fail on any Node built-in or unexpected package.
test("everything the edge route handlers import, transitively, is free of Node built-ins", () => {
  const pending = sources(join(services, "api-edge/app"));
  const seen = new Set<string>();
  const packages = new Set<string>();
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of specifiers(file)) {
      assert.ok(!specifier.startsWith("node:"), `${file} imports ${specifier}`);
      if (specifier.startsWith(".")) pending.push(resolve(dirname(file), specifier));
      else if (specifier === "@acme/kernel" || specifier.startsWith("@acme/kernel/")) {
        const target = kernelExports["." + specifier.slice("@acme/kernel".length)];
        assert.ok(target, `${file} imports unexported ${specifier}`);
        pending.push(join(services, "kernel", target));
      } else packages.add(specifier);
    }
  }
  assert.deepEqual([...packages], [], "packages other than the kernel");
  // The walk reached the kernel modules the handlers depend on.
  for (const module of ["errors.ts", "json.ts", "index.ts", "figures.ts", "events.ts", "validation.ts"]) assert.ok(seen.has(join(services, "kernel/src", module)), module);
});
