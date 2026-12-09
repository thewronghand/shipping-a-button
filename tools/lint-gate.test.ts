import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// Runs the real gate (services/eslint.config.js, from the repository root as
// `bun run lint` does) on inline snippets, so a green lint proves the rules
// are loaded and firing rather than silently absent.
const repository = fileURLToPath(new URL("../", import.meta.url));
const eslint = fileURLToPath(new URL("../services/node_modules/.bin/eslint", import.meta.url));

type Message = { ruleId: string | null; message: string; severity: number; line: number; column: number; fatal?: boolean };

function messages(code: string, filePath: string): Message[] {
  const result = spawnSync(eslint, ["--config", "services/eslint.config.js", "--format", "json", "--stdin", "--stdin-filename", filePath], { cwd: repository, input: code, encoding: "utf8" });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  const [report] = JSON.parse(result.stdout) as { messages: Message[] }[];
  return report.messages;
}

function lint(code: string, filePath = "services/portal-next/app/probe.tsx"): string[] {
  const found = messages(code, filePath);
  for (const message of found) assert.ok(message.ruleId, `Parse or config failure: ${message.message}`);
  // Distinct rule IDs: one import can be reported once per identifier node.
  return [...new Set(found.map((message) => message.ruleId ?? ""))].sort();
}

test("S-04: the ordinary spellings of useEffect, useLayoutEffect and useInsertionEffect fail the gate, in every source extension", () => {
  const cases: [string, string[]][] = [
    ['import { useEffect } from "react";\nuseEffect(() => {});', ["no-restricted-imports", "no-restricted-syntax"]],
    ['import { useLayoutEffect as layout } from "react";\nlayout(() => {});', ["no-restricted-imports", "no-restricted-syntax"]],
    ['import React from "react";\nReact.useEffect(() => {});', ["no-restricted-syntax"]],
    // ESLint also rejects a namespace import of react once importNames is set.
    ['import * as React from "react";\nReact["useLayoutEffect"](() => {});', ["gate/react-computed-access", "no-restricted-imports", "no-restricted-syntax"]],
    ['import React from "react";\nconst { useEffect: run } = React;\nrun(() => {});', ["no-restricted-syntax"]],
    ['export function Probe(): JSX.Element { const React = require("react"); React.useEffect(() => {}); return <p />; }', ["no-restricted-syntax"]],
    ['import { useInsertionEffect } from "react";\nuseInsertionEffect(() => {});', ["no-restricted-imports", "no-restricted-syntax"]],
    // Computed access on the React module object is refused whatever the key.
    ['import React from "react";\nReact[`useEffect`](() => {});', ["gate/react-computed-access"]],
    ['import React from "react";\nReact["use" + "Effect"](() => {});', ["gate/react-computed-access"]],
    ['import * as React from "react";\nconst name = "useLayoutEffect";\nReact[name](() => {});', ["gate/react-computed-access", "no-restricted-imports"]],
    ['const React = require("react");\nReact[["use", "Effect"].join("")](() => {});', ["gate/react-computed-access"]],
    ['import React from "react";\nconst R = React;\nR[`use${"Effect"}`](() => {});', ["gate/react-computed-access"]],
    ['import React from "react";\nconst { ["use" + "Effect"]: run } = React;\nrun(() => {});', ["gate/react-computed-access"]],
    ['import React from "react";\nconst { "useEffect": run } = React;\nrun(() => {});', ["no-restricted-syntax"]],
    // `default` imported by name is the module object too.
    ['import { default as R } from "react";\nR["use" + "Effect"](() => {});', ["gate/react-computed-access"]],
    ['import { "default" as R } from "react";\nconst name = "useEffect";\nR[name](() => {});', ["gate/react-computed-access"]],
    // The module object with no binding in between, or bound from a dynamic import.
    ['require("react")["use" + "Effect"](() => {});', ["gate/react-computed-access"]],
    ['const { ["use" + "Effect"]: run } = require("react");\nrun(() => {});', ["gate/react-computed-access"]],
    ['export async function probe(): Promise<void> { (await import("react"))["use" + "Effect"](() => {}); }', ["gate/react-computed-access"]],
    ['export async function probe(): Promise<void> { const R = await import("react"); R[`useEffect`](() => {}); }', ["gate/react-computed-access"]],
  ];
  for (const [code, rules] of cases) assert.deepEqual(lint(code), rules, code);
  // Every source extension under services/ and tools/ is covered.
  for (const extension of ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]) {
    for (const directory of ["services/portal-next/app", "tools"]) {
      assert.deepEqual(lint('import React from "react";\nReact.useEffect(() => {});', `${directory}/probe.${extension}`), ["no-restricted-syntax"], `${directory}/probe.${extension}`);
    }
  }
});

test("S-03: console.log is the only console method the gate admits, in services and tools", () => {
  for (const method of ["error", "warn", "info", "debug"]) {
    assert.deepEqual(lint(`console.${method}("x");`, "services/kernel/src/probe.ts"), ["no-console"], method);
    assert.deepEqual(lint(`console.${method}("x");`, "tools/probe.ts"), ["no-console"], method);
  }
  // The Rust Worker's JavaScript modules (T5 review).
  for (const method of ["error", "warn"]) assert.deepEqual(lint(`console.${method}("x");`, "rust/button-worker/js/probe.js"), ["no-console"], method);
  assert.deepEqual(lint('console.log("x");', "services/kernel/src/probe.ts"), []);
  // Reaching another method without writing console.<method>.
  const indirect: [string, string[]][] = [
    ['const { error } = console;\nerror("x");', ["gate/console-direct-only"]],
    ['const c = console;\nc.error("x");', ["gate/console-direct-only"]],
    ['globalThis.console.error("x");', ["gate/console-direct-only"]],
    ['globalThis["console"].warn("x");', ["gate/console-direct-only"]],
    ['window.console.info("x");', ["gate/console-direct-only"]],
    ['Reflect.get(console, "error")("x");', ["gate/console-direct-only"]],
    ['console["error"]("x");', ["gate/console-direct-only", "no-console"]],
    ['const name = "error";\nconsole[name]("x");', ["gate/console-direct-only", "no-console"]],
    // The console module, which exports the same methods as the global.
    ['import { error } from "console";\nerror("x");', ["no-restricted-imports"]],
    ['import { Console } from "node:console";\nnew Console(process.stderr).error("x");', ["no-restricted-imports"]],
    ['const { error } = require("node:console");\nerror("x");', ["no-restricted-syntax"]],
    ['export async function probe(): Promise<void> { (await import("console")).error("x"); }', ["no-restricted-syntax"]],
    // console as a destructured key of the global object.
    ['const { console: c } = globalThis;\nc.error("x");', ["gate/console-direct-only"]],
    ['const { "console": c } = window;\nc.error("x");', ["gate/console-direct-only"]],
    ['const { console } = globalThis;\nconsole.error("x");', ["gate/console-direct-only"]],
    // Any computed access on the global object, whatever the key.
    ['globalThis["con" + "sole"].error("x");', ["gate/console-direct-only"]],
    ['const key = "console";\nself[key].info("x");', ["gate/console-direct-only"]],
    ['global[["con", "sole"].join("")].debug("x");', ["gate/console-direct-only"]],
    ['const { ["con" + "sole"]: c } = window;\nc.warn("x");', ["gate/console-direct-only"]],
  ];
  for (const [code, rules] of indirect) {
    for (const filePath of ["services/kernel/src/probe.ts", "tools/probe.js"]) assert.deepEqual(lint(code, filePath), rules, `${filePath}: ${code}`);
  }
  // node:test's console.log mock is the one way console may be passed on.
  assert.deepEqual(lint('import { test } from "node:test";\ntest("t", (context) => { context.mock.method(console, "log", () => {}); });', "services/kernel/src/probe.test.ts"), []);
  assert.deepEqual(lint('import { test } from "node:test";\ntest("t", (context) => { context.mock.method(console, "error", () => {}); });', "services/kernel/src/probe.test.ts"), ["gate/console-direct-only"]);
});

test("inline configuration comments cannot switch the gate off", () => {
  const cases = [
    '/* eslint-disable */\nconsole.error("x");',
    '/* eslint-disable no-console */\nconsole.error("x");',
    '// eslint-disable-next-line no-console\nconsole.error("x");',
    'console.error("x"); // eslint-disable-line',
    '/* eslint no-console: "off" */\nconsole.error("x");',
  ];
  for (const code of cases) {
    const found = messages(code, "services/kernel/src/probe.ts");
    // The rule still fires, and the comment itself is reported (a warning,
    // which --max-warnings 0 fails).
    assert.deepEqual([...new Set(found.map((message) => message.ruleId))].sort(), ["no-console", null].sort(), code);
    // The comment's warning: no rule, severity 1 (warn), at the comment itself.
    const start = Math.max(code.indexOf("/*"), code.indexOf("//"));
    const line = code.slice(0, start).split("\n").length;
    const column = start - code.lastIndexOf("\n", start - 1);
    assert.ok(found.some((message) => message.ruleId === null && !message.fatal && message.severity === 1 && message.line === line && message.column === column), code);
  }
  const effect = messages('import React from "react";\n// eslint-disable-next-line no-restricted-syntax\nReact.useEffect(() => {});', "services/portal-next/app/probe.tsx");
  assert.ok(effect.some((message) => message.ruleId === "no-restricted-syntax"), "S-04 survives eslint-disable-next-line");
});

// The gate filters the ordinary spellings; it is not a barrier against an
// author set on getting round it. These forms are documented as passing
// (services/eslint.config.js, CONTRIBUTING.md §3). If one starts failing,
// the documentation is out of date: update it along with this list.
test("documented limits: reflective and indirect forms still pass the gate", () => {
  const limits: [string, string][] = [
    ['import React from "react";\nlet R: typeof React;\nR = React;\nR["use" + "Effect"](() => {});', "services/portal-next/app/probe.tsx"],
    ['import React from "react";\nconst { ...R } = React;\nR["use" + "Effect"](() => {});', "services/portal-next/app/probe.tsx"],
    ['import React from "react";\nReflect.get(React, "use" + "Effect")(() => {});', "services/portal-next/app/probe.tsx"],
    ['Reflect.get(globalThis, "con" + "sole").error("x");', "services/kernel/src/probe.ts"],
  ];
  for (const [code, filePath] of limits) assert.deepEqual(lint(code, filePath), [], code);
});

test("permitted React hooks and TSX pass the gate", () => {
  assert.deepEqual(lint('import { useState } from "react";\nexport function Probe(): JSX.Element { const [n] = useState(0); return <p>{n}</p>; }'), []);
});
