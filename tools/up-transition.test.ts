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
      // K_TERMINATING: portal-next pods `get pods` lists as terminating;
      // K_WAIT=fail: waiting for their deletion times out; K_APPLY_FAIL: the
      // manifest whose apply fails; K_GET: a transition policy is present or
      // `get` fails.
      `k() { echo "k $*" >> "$CALLS";
        if [[ "$*" == *" get pods "* ]]; then for pod in \${K_TERMINATING:-}; do echo "$pod"; done; return 0; fi
        if [[ "$*" == *" wait --for=delete "* && "\${K_WAIT:-}" == fail ]]; then return 1; fi
        if [[ -n "\${K_APPLY_FAIL:-}" && "$*" == *"apply -f $K_APPLY_FAIL"* ]]; then return 1; fi
        if [[ "\${K_GET:-absent}" != absent && "$*" == *" get "* ]]; then [[ "$K_GET" == fail ]] && return 1; echo authorizationpolicy.security.istio.io/chapter-2-transition-button; fi; return 0; }`,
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
// The guard's deletion: both transition policies (24-transition-counter.yaml,
// 35-transition.yaml).
const deletion = "k --request-timeout=30s -n acme delete authorizationpolicy chapter-2-transition-button chapter-5-transition-counter --ignore-not-found";
const deletions = (log: string[]): number => log.filter((line) => line === deletion).length;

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
  assert.equal(result.log.filter((line) => line.includes("delete authorizationpolicy chapter-2-transition-button")).length, 1);
  assert.equal(deletions(result.log), 0);
  assert.equal(result.log.at(-1), "done");
});

// Chapter 5 (T5): a redeploy over Chapter 4 narrows counter-callers while the
// old portal-next pods still read the counter on 8080.
test("up.sh applies counter's transition before it narrows 25-authorization.yaml", () => {
  const result = run(block("policies"));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.log.filter((line) => line.startsWith("k apply")), ["k apply -f infra/k8s/24-transition-counter.yaml", "k apply -f infra/k8s/25-authorization.yaml"]);
  // Applied means guarded: the exit removes both again here.
  assert.equal(deletions(result.log), 1);
  // A failing apply leaves no transition behind either.
  for (const manifest of ["infra/k8s/24-transition-counter.yaml", "infra/k8s/25-authorization.yaml"]) {
    const failed = run(block("policies"), { K_APPLY_FAIL: manifest });
    assert.notEqual(failed.status, 0, manifest);
    assert.equal(deletions(failed.log), 1, manifest);
    assert.ok(failed.log.indexOf(deletion) < failed.log.findIndex((line) => line.startsWith("diagnostics")), failed.log.join("\n"));
  }
});

// Ingress -> button is allowed only from 40-services.yaml, which replaces
// button's public pods of a Chapter 1 deployment, until the ingress switch;
// not across the data stores and ingest (T5 review).
test("up.sh allows ingress -> button only from after ingest, just before 40-services.yaml", () => {
  const lines = up.split("\n");
  const at = (line: string): number[] => lines.flatMap((text, index) => text === line ? [index] : []);
  const button = at("k apply -f infra/k8s/35-transition.yaml");
  assert.equal(button.length, 1);
  assert.ok(at("k -n acme wait --for=condition=complete job/ingest --timeout=600s")[0] < button[0]);
  assert.ok(button[0] < at("k apply -f infra/k8s/40-services.yaml")[0]);
  // Applied means guarded.
  const result = run(block("button transition"));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.log, ["k apply -f infra/k8s/35-transition.yaml", "done", deletion]);
});

test("up.sh narrows counter only after every terminating portal-next pod is gone", () => {
  const result = run(`transition_applied=true\n${block("counter transition")}\ntransition_applied=false`, { K_TERMINATING: "portal-next-old-a portal-next-old-b" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.log.slice(1), [
    "k -n acme wait --for=delete pod/portal-next-old-a --timeout=300s",
    "k -n acme wait --for=delete pod/portal-next-old-b --timeout=300s",
    "k -n acme delete authorizationpolicy chapter-5-transition-counter --ignore-not-found",
    "done",
  ]);
  assert.match(result.log[0], /^k -n acme get pods -l app=portal-next /);
  const none = run(`transition_applied=true\n${block("counter transition")}\ntransition_applied=false`);
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(none.log.slice(1), ["k -n acme delete authorizationpolicy chapter-5-transition-counter --ignore-not-found", "done"]);
});

test("up.sh leaves counter's transition to the guard when an old portal-next pod outlives the wait", () => {
  const result = run(`transition_applied=true\n${block("counter transition")}`, { K_TERMINATING: "portal-next-old-a", K_WAIT: "fail" });
  assert.notEqual(result.status, 0);
  assert.ok(!result.log.includes("k -n acme delete authorizationpolicy chapter-5-transition-counter --ignore-not-found"), result.log.join("\n"));
  assert.equal(deletions(result.log), 1);
  assert.ok(result.log.indexOf(deletion) < result.log.findIndex((line) => line.startsWith("diagnostics")), result.log.join("\n"));
});

test("up.sh's final transition gate fails closed", () => {
  assert.equal(run(block("transition gate")).status, 0);
  for (const state of ["present", "fail"]) {
    const result = run(block("transition gate"), { K_GET: state });
    assert.notEqual(result.status, 0, state);
    assert.ok(!result.log.includes("done"), state);
  }
});
