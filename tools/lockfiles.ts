// Cross-checks services/bun.lock (Bun, authoritative) and
// services/pnpm-lock.yaml (what rules_js reads) directly (Chapter 4, S-05 x
// C-02; review r1 major 1). Regenerating pnpm-lock.yaml and comparing it with
// the committed file (tools/pnpm-lock.sh check) only proves that the pnpm side
// is consistent with itself; this compares what each lockfile resolved:
//   1. every package: name@version and its integrity hash;
//   2. every dependency edge: which version a package's (optional)
//      dependency resolves to, and each workspace's direct dependencies;
//   3. the overrides: services/package.json (the one source),
//      pnpm-workspace.yaml (generated from it by tools/pnpm-lock.sh) and the
//      overrides pnpm-lock.yaml recorded.
// Peer dependencies are left out of 2: Bun and pnpm place them differently.
// Usage: node tools/lockfiles.ts compare <services dir>   (exits 1 on any difference)
//        node tools/lockfiles.ts workspace <services dir> (prints pnpm-workspace.yaml
//                                                          with generated overrides)
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Yaml = { [key: string]: Yaml | string };
export interface Resolved { packages: Map<string, string>; edges: Set<string> }

// The block-style YAML subset pnpm writes: mappings, quoted or plain scalars,
// and flow collections kept as their text.
export function parseYaml(text: string): Yaml {
  const root: Yaml = {};
  const stack: { indent: number; node: Yaml }[] = [{ indent: -1, node: root }];
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (line.trimStart().startsWith("- ")) {
      // A block sequence item (e.g. transitivePeerDependencies): kept by position.
      while ((stack.at(-1)?.indent ?? -1) >= indent) stack.pop();
      const list = stack.at(-1)?.node;
      if (!list) throw new Error(`lockfiles: bad indentation: ${line}`);
      list[String(Object.keys(list).length)] = unquote(line.trimStart().slice(2));
      continue;
    }
    const match = /^('(?:[^']|'')*'|"[^"]*"|[^:]+?):(?: (.*))?$/.exec(line.trim());
    if (!match) throw new Error(`lockfiles: unsupported YAML line: ${line}`);
    const key = unquote(match[1] ?? "");
    while ((stack.at(-1)?.indent ?? -1) >= indent) stack.pop();
    const parent = stack.at(-1)?.node;
    if (!parent) throw new Error(`lockfiles: bad indentation: ${line}`);
    const value = match[2];
    if (value === undefined || value === "") {
      const child: Yaml = {};
      parent[key] = child;
      stack.push({ indent, node: child });
    } else {
      parent[key] = value === "{}" ? {} : unquote(value);
    }
  }
  return root;
}

function unquote(value: string): string {
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (value.startsWith('"') && value.endsWith('"')) return JSON.parse(value) as string;
  return value;
}

function map(node: Yaml | string | undefined): Yaml {
  return typeof node === "object" ? node : {};
}

// `name@version(peer@x)(peer@y)` -> `name@version`
const stripPeers = (key: string): string => key.replace(/\(.*$/, "");
const nameOf = (nameVersion: string): string => nameVersion.slice(0, nameVersion.lastIndexOf("@"));

export function readPnpm(text: string): Resolved & { overrides: Record<string, string> } {
  const lock = parseYaml(text);
  const packages = new Map<string, string>();
  const peers = new Map<string, Set<string>>();
  for (const [key, node] of Object.entries(map(lock.packages))) {
    const integrity = /integrity: ([^,}\s]+)/.exec(String(map(node).resolution ?? ""))?.[1];
    if (!integrity) throw new Error(`lockfiles: pnpm-lock.yaml ${key} has no integrity`);
    packages.set(key, integrity);
    peers.set(key, new Set(Object.keys(map(map(node).peerDependencies))));
  }
  const edges = new Set<string>();
  for (const [key, node] of Object.entries(map(lock.snapshots))) {
    const from = stripPeers(key);
    for (const group of ["dependencies", "optionalDependencies"]) {
      for (const [dep, version] of Object.entries(map(map(node)[group]))) {
        if (peers.get(from)?.has(dep)) continue;
        const target = stripPeers(String(version));
        edges.add(`${from} ${dep} ${target.includes("@", 1) ? target : `${dep}@${target}`}`);
      }
    }
  }
  for (const [importer, node] of Object.entries(map(lock.importers))) {
    for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [dep, entry] of Object.entries(map(map(node)[group]))) {
        const version = stripPeers(String(map(entry).version));
        const target = version.startsWith("link:") ? `workspace:${version.replace(/^link:(\.\.\/)?/, "")}` : version.includes("@", 1) ? version : `${dep}@${version}`;
        edges.add(`workspace:${importer === "." ? "" : importer} ${dep} ${target}`);
      }
    }
  }
  const overrides = Object.fromEntries(Object.entries(map(lock.overrides)).map(([name, version]) => [name, String(version)]));
  return { packages, edges, overrides };
}

type BunEntry = [string, string?, BunMeta?, string?];
interface BunMeta { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
interface BunWorkspace { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }

// A bun.lock key is a node_modules path: `a/@scope/b/c` is c inside b inside a.
function segments(key: string): string[] {
  const parts = key.split("/");
  const names: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    names.push(part.startsWith("@") ? `${part}/${parts[++i] ?? ""}` : part);
  }
  return names;
}

export function readBun(text: string): Resolved & { overrides: Record<string, string> } {
  // bun.lock is JSON with trailing commas.
  const lock = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as {
    workspaces: Record<string, BunWorkspace>;
    packages: Record<string, BunEntry>;
    overrides?: Record<string, string>;
  };
  const entries = lock.packages;
  // Node's lookup: the dependent's own node_modules, then each parent's.
  const resolve = (from: string[], dep: string): string => {
    for (let depth = from.length; depth >= 0; depth--) {
      const entry = entries[[...from.slice(0, depth), dep].join("/")];
      if (entry) return entry[0].replace(/^(.+)@workspace:/, "workspace:");
    }
    return `${dep}@(unresolved)`;
  };
  const packages = new Map<string, string>();
  const edges = new Set<string>();
  for (const [key, entry] of Object.entries(entries)) {
    const [nameVersion, , meta, integrity] = entry;
    if (nameVersion.includes("@workspace:")) continue;
    if (!integrity) throw new Error(`lockfiles: bun.lock ${key} has no integrity`);
    const known = packages.get(nameVersion);
    if (known !== undefined && known !== integrity) throw new Error(`lockfiles: bun.lock has two integrities for ${nameVersion}`);
    packages.set(nameVersion, integrity);
    for (const deps of [meta?.dependencies, meta?.optionalDependencies]) {
      for (const dep of Object.keys(deps ?? {})) edges.add(`${nameVersion} ${dep} ${resolve(segments(key), dep)}`);
    }
  }
  for (const [path, workspace] of Object.entries(lock.workspaces)) {
    // A workspace's own node_modules comes first, then the root's.
    const from = path === "" ? [] : [workspace.name ?? path];
    for (const deps of [workspace.dependencies, workspace.devDependencies, workspace.optionalDependencies]) {
      for (const dep of Object.keys(deps ?? {})) edges.add(`workspace:${path} ${dep} ${resolve(from, dep)}`);
    }
  }
  return { packages, edges, overrides: lock.overrides ?? {} };
}

function differences(label: string, a: Iterable<string>, b: Iterable<string>, nameA: string, nameB: string): string[] {
  const setA = new Set(a);
  const setB = new Set(b);
  return [
    ...[...setA].filter((x) => !setB.has(x)).sort().map((x) => `${label} only in ${nameA}: ${x}`),
    ...[...setB].filter((x) => !setA.has(x)).sort().map((x) => `${label} only in ${nameB}: ${x}`),
  ];
}

const overrideLines = (overrides: Record<string, string>): string[] => Object.entries(overrides).map(([name, version]) => `${name} ${version}`);

export interface Lockfiles { bunLock: string; pnpmLock: string; packageJson: string; pnpmWorkspace: string }

export function readLockfiles(services: string): Lockfiles {
  const read = (file: string): string => readFileSync(join(services, file), "utf8");
  return { bunLock: read("bun.lock"), pnpmLock: read("pnpm-lock.yaml"), packageJson: read("package.json"), pnpmWorkspace: read("pnpm-workspace.yaml") };
}

export function compare(files: Lockfiles): string[] {
  const bun = readBun(files.bunLock);
  const pnpm = readPnpm(files.pnpmLock);
  const manifest = (JSON.parse(files.packageJson) as { overrides?: Record<string, string> }).overrides ?? {};
  const workspace = Object.fromEntries(Object.entries(map(parseYaml(files.pnpmWorkspace).overrides)).map(([name, version]) => [name, String(version)]));
  return [
    ...differences("package", [...bun.packages].map(([k, v]) => `${k} ${v}`), [...pnpm.packages].map(([k, v]) => `${k} ${v}`), "bun.lock", "pnpm-lock.yaml"),
    ...differences("edge", bun.edges, pnpm.edges, "bun.lock", "pnpm-lock.yaml"),
    ...differences("override", overrideLines(manifest), overrideLines(bun.overrides), "package.json", "bun.lock"),
    ...differences("override", overrideLines(manifest), overrideLines(workspace), "package.json", "pnpm-workspace.yaml"),
    ...differences("override", overrideLines(manifest), overrideLines(pnpm.overrides), "package.json", "pnpm-lock.yaml"),
  ];
}

// pnpm-workspace.yaml with its overrides block regenerated from package.json.
export function workspaceYaml(services: string): string {
  const read = (file: string): string => readFileSync(join(services, file), "utf8");
  const overrides = (JSON.parse(read("package.json")) as { overrides?: Record<string, string> }).overrides ?? {};
  const kept: string[] = [];
  let skipping = false;
  for (const line of read("pnpm-workspace.yaml").replace(/\n$/, "").split("\n")) {
    if (line.startsWith("overrides:") || line.startsWith(GENERATED)) {
      skipping = true;
      continue;
    }
    if (skipping && /^\s/.test(line)) continue;
    skipping = false;
    kept.push(line);
  }
  const quote = (value: string): string => (/^[\w.@/^~-]+$/.test(value) && !value.startsWith("@") ? value : `'${value.replaceAll("'", "''")}'`);
  const block = Object.keys(overrides).length === 0 ? [] : [GENERATED, "overrides:", ...Object.entries(overrides).map(([name, version]) => `  ${quote(name)}: ${quote(version)}`)];
  return `${[...kept, ...block].join("\n")}\n`;
}

const GENERATED = "# Generated from package.json `overrides` by tools/pnpm-lock.sh write.";

if (import.meta.main) {
  const [command, services] = process.argv.slice(2);
  if (!services || (command !== "compare" && command !== "workspace")) throw new Error("Usage: node tools/lockfiles.ts compare|workspace <services dir>");
  if (command === "workspace") {
    process.stdout.write(workspaceYaml(services));
  } else {
    const found = compare(readLockfiles(services));
    for (const line of found.slice(0, 40)) process.stderr.write(`${line}\n`);
    if (found.length > 0) {
      process.stderr.write(`${found.length} difference(s) between services/bun.lock and services/pnpm-lock.yaml\n`);
      process.exit(1);
    }
    const bun = readBun(readFileSync(join(services, "bun.lock"), "utf8"));
    console.log(`services/bun.lock and services/pnpm-lock.yaml resolve the same ${bun.packages.size} packages and ${bun.edges.size} dependency edges`);
  }
}
