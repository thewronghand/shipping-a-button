import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// KafkaJS 2.2.4 schedules an idle request queue at (-1 - Date.now()). Node 24
// warns on that negative delay, then repeatedly runs the idle timer at 1ms.
// Keep this exact, checked patch until the pinned dependency fixes the queue.
// An argument names another copy of the file (tools/kafkajs-patch.test.ts
// compares the result with patches/kafkajs@2.2.4.patch, what rules_js applies).
const file = process.argv[2] ? pathToFileURL(process.argv[2]) : new URL("./src/network/requestQueue/index.js", import.meta.resolve("kafkajs"));
const original = "    let scheduleAt = this.throttledUntil - Date.now()";
const fixed = "    if (this.pending.length === 0) return\n    let scheduleAt = Math.max(0, this.throttledUntil - Date.now())";
const source = await readFile(file, "utf8");
if (!source.includes(fixed)) {
  if (source.split(original).length !== 2) throw new Error("KafkaJS request queue changed: review the Node 24 timer patch");
  await writeFile(file, source.replace(original, fixed));
}
