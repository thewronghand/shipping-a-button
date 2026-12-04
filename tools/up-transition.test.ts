import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const up = readFileSync(new URL("../infra/up.sh", import.meta.url), "utf8");
function block(name: string): string {
  const found = new RegExp(`# >>> ${name}[^\\n]*\\n([\\s\\S]*?)# <<< ${name}`).exec(up)?.[1];
  assert.ok(found, `up.sh block ${name}`);
  return found;
}

// Runs up.sh's own transition blocks with kubectl/istioctl/diagnostics stubbed
// by shell functions that log their calls. Nothing reaches a cluster.
function run(body: string, env: Record<string, string> = {}): { status: number | null; log: string[]; stderr: string } {
  const directory = mkdtempSync(join(tmpdir(), "up-transition-"));
  const log = join(directory, "calls.log");
  try {
    const script = [
      "set -Eeuo pipefail",
      "context=stub",
      `k() { echo "k $*" >> "$CALLS"; if [[ "\${K_GET:-absent}" != absent && "$*" == *" get "* ]]; then [[ "$K_GET" == fail ]] && return 1; echo authorizationpolicy.security.istio.io/chapter-2-transition-button; fi; return 0; }`,
      `istioctl() { echo "istioctl $*" >> "$CALLS"; [[ "\${ISTIOCTL:-}" != fail ]] || return 1; [[ "\${ISTIOCTL:-}" != routed ]] || echo '"outbound|8080||button-worker.acme.svc.cluster.local"'; return 0; }`,
      `diagnostics() { echo "diagnostics $1" >> "$CALLS"; }`,
      "sleep() { :; }",
      block("transition guard"),
      body,
      "echo done >> \"$CALLS\"",
    ].join("\n");
    const result = spawnSync("bash", ["-c", script], { env: { ...process.env, CALLS: log, ...env }, encoding: "utf8" });
    let calls: string[] = [];
    try { calls = readFileSync(log, "utf8").trimEnd().split("\n"); } catch { calls = []; }
    return { status: result.status, log: calls, stderr: result.stderr };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
const deletion = "k --request-timeout=30s -n acme delete authorizationpolicy chapter-2-transition-button --ignore-not-found";
const deletions = (log: string[]): number => log.filter((line) => line.includes("delete authorizationpolicy chapter-2-transition-button")).length;

test("up.sh removes the transition policy on the route-wait timeout, before diagnostics", () => {
  const result = run(`transition_applied=true\n${block("ingress switch")}`);
  assert.notEqual(result.status, 0);
  assert.equal(result.log.filter((line) => line.startsWith("istioctl")).length, 60);
  assert.equal(deletions(result.log), 1);
  assert.ok(result.log.indexOf(deletion) < result.log.findIndex((line) => line.startsWith("diagnostics")), result.log.join("\n"));
  assert.ok(!result.log.includes("done"));
  assert.match(result.stderr, /Ingress never received the button-worker route/);
});

test("up.sh removes the transition policy on SIGINT, SIGTERM and SIGHUP", () => {
  for (const [signal, status] of [["INT", 130], ["TERM", 143], ["HUP", 129]] as const) {
    const result = run(`transition_applied=true\nkill -${signal} $$\n:`);
    assert.equal(result.status, status, signal);
    assert.deepEqual(result.log, [deletion], signal);
  }
});

test("up.sh reports a failing command substitution once and still removes the policy", () => {
  const result = run(`transition_applied=true\n${block("ingress switch")}`, { ISTIOCTL: "fail" });
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr.match(/Bootstrap failed/g)?.length, 1, result.stderr);
  assert.equal(deletions(result.log), 1);
});

test("up.sh switches the ingress and drops the policy exactly once on success", () => {
  const result = run(`transition_applied=true\n${block("ingress switch")}`, { ISTIOCTL: "routed" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(deletions(result.log), 1);
  assert.equal(result.log.at(-1), "done");
});

test("up.sh's final transition gate fails closed", () => {
  assert.equal(run(block("transition gate")).status, 0);
  for (const state of ["present", "fail"]) {
    const result = run(block("transition gate"), { K_GET: state });
    assert.notEqual(result.status, 0, state);
    assert.ok(!result.log.includes("done"), state);
  }
});
