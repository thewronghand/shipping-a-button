// Chapter 5 (S-06): the committed contract golden files (testdata/contract/)
// are what the TypeScript kernel produces now, byte for byte. Their Rust
// counterpart is rust/kernel/tests/contract.rs; `node tools/contract-golden.ts`
// rewrites them.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeEvent, parseJson } from "../services/kernel/src/index.ts";
import type { Topic } from "../services/kernel/src/index.ts";
import { goldenFiles } from "./contract-golden.ts";

const directory = new URL("../testdata/contract/", import.meta.url);
// Paths relative to the directory, as goldenFiles() names them.
const committed = (): string[] => readdirSync(directory, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".json")).sort();

test("the committed golden files are the TypeScript kernel's output", async () => {
  const expected = await goldenFiles();
  assert.deepEqual(committed(), [...expected.keys()].sort());
  for (const [file, content] of expected) assert.equal(readFileSync(new URL(file, directory), "utf8"), content, file);
});

test("every golden event decodes on its topic and every rejected wire fails", () => {
  const events = parseJson(readFileSync(new URL("events.json", directory), "utf8")) as { file: string; topic: Topic }[];
  assert.equal(events.length, 16);
  for (const { file, topic } of events) decodeEvent(topic, readFileSync(new URL(file, directory), "utf8"));
  const rejected = JSON.parse(readFileSync(new URL("rejected.json", directory), "utf8")) as { topic: Topic; wire: string }[];
  assert.ok(rejected.length > 0);
  for (const { topic, wire } of rejected) assert.throws(() => decodeEvent(topic, wire), wire);
});
