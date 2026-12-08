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
      // K_PODS: the portal-next pods `get pods` lists, each as
      // name,phase,image, or "fail"; K_WAIT=fail: waiting for a
      // deletion times out; K_APPLY_FAIL: the manifest whose apply fails;
      // K_GET: the transition policies present, or "fail".
      `k() { echo "k $*" >> "$CALLS";
        if [[ "$*" == *" get pods "* ]]; then [[ "\${K_PODS:-}" != fail ]] || return 1
          for pod in \${K_PODS:-}; do IFS=, read -r name phase image <<< "$pod"; printf '%s\\t%s\\t%s\\n' "$name" "$phase" "$image"; done; return 0; fi
        if [[ "$*" == *" wait --for=delete "* && "\${K_WAIT:-}" == fail ]]; then return 1; fi
        if [[ -n "\${K_APPLY_FAIL:-}" && "$*" == *"apply -f $K_APPLY_FAIL"* ]]; then return 1; fi
        if [[ "\${K_GET:-}" != "" && "$*" == *" get authorizationpolicy "* ]]; then [[ "$K_GET" == fail ]] && return 1
          for policy in $K_GET; do [[ " $* " != *" $policy "* ]] || echo "authorizationpolicy.security.istio.io/$policy"; done; fi; return 0; }`,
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
// The guard's deletion while a portal-next pod of an earlier image runs.
const buttonDeletion = "k --request-timeout=30s -n acme delete authorizationpolicy chapter-2-transition-button --ignore-not-found";
// old_portal_next_pods's listing, which precedes the guard's deletion.
const listing = (line: string): boolean => line.startsWith("k --request-timeout=30s -n acme get pods -l app=portal-next ");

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
    assert.ok(listing(result.log[0]), signal);
    assert.deepEqual(result.log.slice(1), [deletion], signal);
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
  assert.deepEqual(result.log.filter((line) => !listing(line)), ["k apply -f infra/k8s/35-transition.yaml", "done", deletion]);
});

// Chapter 4's image reads counter's data port, Chapter 5's does not.
const chapter4 = "acme/portal-next:chapter-4";
const chapter5 = "acme/portal-next:chapter-5";
// Running pods of any image but Chapter 5's (one whose image could not be
// read included) are waited for; finished ones and Chapter 5's are not.
const pods = `portal-next-old-a,Running,${chapter4} portal-next-old-b,Running, portal-next-new,Running,${chapter5} portal-next-evicted,Failed,${chapter4} portal-next-done,Succeeded,`;
test("up.sh narrows counter only after every running portal-next pod of an earlier image is gone", () => {
  const result = run(`transition_applied=true\n${block("counter transition")}\ntransition_applied=false`, { K_PODS: pods });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(listing(result.log[0]), result.log[0]);
  assert.deepEqual(result.log.slice(1), [
    "k -n acme wait --for=delete pod/portal-next-old-a --timeout=300s",
    "k -n acme wait --for=delete pod/portal-next-old-b --timeout=300s",
    "k -n acme delete authorizationpolicy chapter-5-transition-counter --ignore-not-found",
    "done",
  ]);
  const none = run(`transition_applied=true\n${block("counter transition")}\ntransition_applied=false`, { K_PODS: `portal-next-new,Running,${chapter5}` });
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(none.log.slice(1), ["k -n acme delete authorizationpolicy chapter-5-transition-counter --ignore-not-found", "done"]);
});

// T5 review: a failure before portal-next is replaced must not take counter's
// data port from the old portal-next, as 25-authorization.yaml is already
// narrowed.
test("up.sh's guard keeps counter's transition while a portal-next pod of an earlier image may run", () => {
  for (const pods of [
    `portal-next-old,Running,${chapter4}`,
    `portal-next-old,Pending,${chapter4}`,
    `portal-next-old,Running,${chapter4} portal-next-new,Running,${chapter5}`,
    // An image that could not be read may be an earlier one.
    "portal-next-old,Running,",
    // Pods that cannot be listed may be older.
    "fail",
  ]) {
    const result = run("transition_applied=true\nfalse", { K_PODS: pods });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.log.filter((line) => line.includes(" delete ")), [buttonDeletion], pods);
    assert.match(result.stderr, /Kept authorizationpolicy chapter-5-transition-counter in acme: .* The next successful infra\/up\.sh deletes it\./, pods);
  }
  // An old pod that outlived the wait still runs.
  const outlived = run(`transition_applied=true\n${block("counter transition")}`, { K_PODS: `portal-next-old,Running,${chapter4}`, K_WAIT: "fail" });
  assert.notEqual(outlived.status, 0);
  assert.deepEqual(outlived.log.filter((line) => line.includes(" delete ")), [buttonDeletion]);
  assert.ok(outlived.log.indexOf(buttonDeletion) < outlived.log.findIndex((line) => line.startsWith("diagnostics")), outlived.log.join("\n"));
});

// T6 review: on a redeploy over Chapter 5 itself, a failure between
// 24-transition-counter.yaml and portal-next's restart found every running
// pod "of an earlier rollout" and kept the transition until the next run.
// Those pods already run Chapter 5's image, which never calls counter's data
// port, so the transition goes, before the restart as after it.
test("up.sh's guard deletes both transitions once only Chapter 5's portal-next runs", () => {
  for (const pods of [
    `portal-next-a,Running,${chapter5}`,
    `portal-next-a,Running,${chapter5} portal-next-b,Pending,${chapter5} portal-next-evicted,Failed,${chapter4} portal-next-done,Succeeded,`,
    "",
  ]) {
    const result = run("transition_applied=true\nfalse", { K_PODS: pods });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.log.filter((line) => line.includes(" delete ")), [deletion], pods);
    assert.doesNotMatch(result.stderr, /Kept/, pods);
  }
});

// The counter's transition closes only once portal-next's new rollout is
// known and has finished (T5 review).
test("up.sh closes counter's transition only after portal-next's rollout", () => {
  const counter = up.indexOf("# >>> counter transition");
  const loop = /\nfor service in ([^;\n]*); do\n {2}k -n acme rollout status "deployment\/\$service" --timeout=600s\ndone\n/.exec(up);
  assert.ok(loop && loop[1].split(" ").includes("portal-next"), "the rollout status loop covers portal-next");
  assert.ok(loop.index < counter, "the counter transition follows the rollout status loop");
});

// The image the guard tells Chapter 5's pods by is the one 40-services.yaml
// deploys.
test("up.sh's portal-next image is 40-services.yaml's", () => {
  const services = readFileSync(new URL("../infra/k8s/40-services.yaml", import.meta.url), "utf8");
  assert.match(block("transition guard"), new RegExp(`^portal_next_image=${chapter5}$`, "m"));
  assert.ok(services.includes(`        - name: portal-next\n          image: ${chapter5}\n`), "40-services.yaml's portal-next container");
});

// Each policy on its own: a gate that missed one would pass here (T5 review).
test("up.sh's final transition gate fails closed", () => {
  assert.equal(run(block("transition gate")).status, 0);
  for (const state of ["chapter-2-transition-button", "chapter-5-transition-counter", "fail"]) {
    const result = run(block("transition gate"), { K_GET: state });
    assert.notEqual(result.status, 0, state);
    assert.ok(!result.log.includes("done"), state);
  }
});
