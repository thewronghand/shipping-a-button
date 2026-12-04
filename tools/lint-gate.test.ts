import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// Runs the real gate (services/eslint.config.js, from the repository root as
// `bun run lint` does) on inline snippets, so a green lint proves the rules
// are loaded and firing rather than silently absent.
const repository = fileURLToPath(new URL("../", import.meta.url));
const eslint = fileURLToPath(new URL("../services/node_modules/.bin/eslint", import.meta.url));

function lint(code: string, filePath = "services/portal-next/app/probe.tsx"): string[] {
  const result = spawnSync(eslint, ["--config", "services/eslint.config.js", "--format", "json", "--stdin", "--stdin-filename", filePath], { cwd: repository, input: code, encoding: "utf8" });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  const [report] = JSON.parse(result.stdout) as { messages: { ruleId: string | null; message: string }[] }[];
  for (const message of report.messages) assert.ok(message.ruleId, `Parse or config failure: ${message.message}`);
  // Distinct rule IDs: one import can be reported once per identifier node.
  return [...new Set(report.messages.map((message) => message.ruleId ?? ""))].sort();
}

test("S-04: every spelling of useEffect and useLayoutEffect fails the gate", () => {
  const cases: [string, string[]][] = [
    ['import { useEffect } from "react";\nuseEffect(() => {});', ["no-restricted-imports", "no-restricted-syntax"]],
    ['import { useLayoutEffect as layout } from "react";\nlayout(() => {});', ["no-restricted-imports", "no-restricted-syntax"]],
    ['import React from "react";\nReact.useEffect(() => {});', ["no-restricted-syntax"]],
    // ESLint also rejects a namespace import of react once importNames is set.
    ['import * as React from "react";\nReact["useLayoutEffect"](() => {});', ["no-restricted-imports", "no-restricted-syntax"]],
    ['import React from "react";\nconst { useEffect: run } = React;\nrun(() => {});', ["no-restricted-syntax"]],
    ['export function Probe(): JSX.Element { const React = require("react"); React.useEffect(() => {}); return <p />; }', ["no-restricted-syntax"]],
  ];
  for (const [code, rules] of cases) assert.deepEqual(lint(code), rules, code);
});

test("S-03: console.log is the only console method the gate admits, in services and tools", () => {
  for (const method of ["error", "warn", "info", "debug"]) {
    assert.deepEqual(lint(`console.${method}("x");`, "services/kernel/src/probe.ts"), ["no-console"], method);
    assert.deepEqual(lint(`console.${method}("x");`, "tools/probe.ts"), ["no-console"], method);
  }
  assert.deepEqual(lint('console.log("x");', "services/kernel/src/probe.ts"), []);
});

test("permitted React hooks and TSX pass the gate", () => {
  assert.deepEqual(lint('import { useState } from "react";\nexport function Probe(): JSX.Element { const [n] = useState(0); return <p>{n}</p>; }'), []);
});
