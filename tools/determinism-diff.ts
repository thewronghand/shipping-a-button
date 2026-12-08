// Explains a difference tools/determinism.sh found (Chapter 4, S-05): for two
// copies of one OCI image layout, the layers that differ and the first entries
// in them that differ; for two plain files, the first differing byte.
// Usage: node determinism-diff.ts <run1 path> <run2 path> [max entries]
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

type Descriptor = { digest: string; mediaType: string };
type Entry = { type: string; mode: string; owner: string; mtime: string; link: string; sha256: string };

const [a, b, maxArg] = process.argv.slice(2);
if (!a || !b) throw new Error("Usage: determinism-diff.ts <run1 path> <run2 path> [max entries]");
const max = Number(maxArg ?? "10");

function blob(layout: string, digest: string): Buffer {
  return readFileSync(join(layout, "blobs", ...digest.split(":")));
}

function json<T>(buffer: Buffer): T {
  return JSON.parse(buffer.toString("utf8")) as T;
}

function layers(layout: string): Descriptor[] {
  const index = json<{ manifests: Descriptor[] }>(readFileSync(join(layout, "index.json")));
  const manifest = index.manifests[0];
  if (!manifest) throw new Error(`${layout}: empty index`);
  const parsed = json<{ config: Descriptor; layers: Descriptor[] }>(blob(layout, manifest.digest));
  return [{ ...parsed.config, mediaType: "config" }, ...parsed.layers];
}

function field(header: Buffer, start: number, length: number): string {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString("utf8");
}

// Plain ustar/pax reader: enough for the layers bsdtar and Docker write.
function entries(data: Buffer): Map<string, Entry> {
  const tar = data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data) : data;
  const result = new Map<string, Entry>();
  let offset = 0;
  let paxPath: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(field(header, 124, 12).trim() || "0", 8);
    const type = field(header, 156, 1) || "0";
    const body = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      const match = /\d+ path=([^\n]*)\n/.exec(body.toString("utf8"));
      paxPath = match?.[1];
      continue;
    }
    if (type === "g") continue;
    const prefix = field(header, 345, 155);
    const name = paxPath ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
    paxPath = undefined;
    result.set(name, {
      type,
      mode: field(header, 100, 8).trim(),
      owner: `${field(header, 108, 8).trim()}:${field(header, 116, 8).trim()}`,
      mtime: field(header, 136, 12).trim(),
      link: field(header, 157, 100),
      sha256: createHash("sha256").update(body).digest("hex"),
    });
  }
  return result;
}

function compareLayer(layout1: string, layout2: string, d1: Descriptor, d2: Descriptor): void {
  if (d1.mediaType === "config") {
    console.log(`  config ${d1.digest} vs ${d2.digest}`);
    return;
  }
  const e1 = entries(blob(layout1, d1.digest));
  const e2 = entries(blob(layout2, d2.digest));
  const differing: string[] = [];
  for (const name of [...new Set([...e1.keys(), ...e2.keys()])].sort()) {
    const x = e1.get(name);
    const y = e2.get(name);
    if (!x || !y) differing.push(`${name}: only in run ${x ? 1 : 2}`);
    else {
      const what = (Object.keys(x) as (keyof Entry)[]).filter((key) => x[key] !== y[key]);
      if (what.length > 0) differing.push(`${name}: ${what.join(",")}`);
    }
  }
  console.log(`  layer ${d1.digest.slice(0, 19)} vs ${d2.digest.slice(0, 19)}: ${differing.length} entries differ`);
  // Same entries, different blob: the tar framing or its compression differs.
  if (differing.length === 0) console.log("    same entries: the tar framing or its gzip compression differs");
  for (const line of differing.slice(0, max)) console.log(`    ${line}`);
}

if (statSync(a).isDirectory() && existsSync(join(a, "index.json"))) {
  const l1 = layers(a);
  const l2 = layers(b);
  if (l1.length !== l2.length) console.log(`  layer count ${l1.length - 1} vs ${l2.length - 1}`);
  for (let i = 0; i < Math.min(l1.length, l2.length); i++) {
    const d1 = l1[i];
    const d2 = l2[i];
    if (d1 && d2 && d1.digest !== d2.digest) compareLayer(a, b, d1, d2);
  }
} else {
  const x = readFileSync(a);
  const y = readFileSync(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  console.log(`  ${x.length} vs ${y.length} bytes, first difference at byte ${i}`);
}
