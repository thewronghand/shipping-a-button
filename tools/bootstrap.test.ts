import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("bootstrap's actual version gate admits only Istio 1.31.2 clients, control planes and every required data-plane proxy", () => {
  const bootstrap = readFileSync(new URL("../infra/up.sh", import.meta.url), "utf8");
  const script = /node --input-type=module -e '([\s\S]*?)' "\$1"/.exec(bootstrap)?.[1];
  assert.ok(script, "Version gate extraction failed");
  const proxyIds = ["kafka-0.acme-data", "neo4j-0.acme-data", "dgraph-0.acme-data", ...["hierarchy", "settlement", "button", "counter", "interactions", "portal-leptos", "portal-next", "button-worker"].map((name) => `${name}-5d8f9c7b6-x7k2p.acme`), "istio-ingressgateway-6b7c8d9f4-q2w3e.istio-system", "activator-74bf66d98c-4hdqd.knative-serving", "autoscaler-79f4c4c55-8bg9f.knative-serving"];
  const proxies = proxyIds.map((ID) => ({ ID, IstioVersion: "1.31.2" }));
  const status = (client: string, mesh?: string[], mode = "client", dataPlaneVersion?: typeof proxies): number | null => spawnSync(process.execPath, ["--input-type=module", "-e", script, mode], {
    input: JSON.stringify({ clientVersion: { version: client }, ...(mesh === undefined ? {} : { meshVersion: mesh.map((version) => ({ Info: { version } })) }), dataPlaneVersion }),
  }).status;
  assert.equal(status("1.31.2"), 0);
  assert.equal(status("1.31.2", ["1.31.2", "1.31.2"], "mesh"), 0);
  assert.equal(status("1.31.2", ["1.31.2"], "proxies", proxies), 0);
  for (const version of ["1.31.1", "1.31.3", "1.32.0", "1.31.2-dev", "1.31.x", ""]) {
    assert.notEqual(status(version), 0, version);
    assert.notEqual(status("1.31.2", ["1.31.2", version], "mesh"), 0, version);
    assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", [...proxies, { ID: "old-pod.acme", IstioVersion: version }]), 0, version);
  }
  assert.notEqual(status("1.31.2", [], "mesh"), 0);
  assert.notEqual(status("1.31.2", undefined, "mesh"), 0);
  for (let index = 0; index < proxies.length; index++) assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", proxies.filter((_, candidate) => candidate !== index)), 0);
  assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", undefined), 0);
  // A second button-worker pod must not stand in for a missing button proxy.
  assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", proxies.map((proxy) => proxy.ID.startsWith("button-5") ? { ...proxy, ID: "button-worker-7f6e5d4c3-a1b2c.acme" } : proxy)), 0);
  // Chapter 2 removed portal: a leftover Chapter 1 portal proxy fails the gate.
  assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", [...proxies, { ID: "portal-6c9d8f7b5-k2x4q.acme", IstioVersion: "1.31.2" }]), 0);
  // Chapter 5's portal-leptos (in `proxies`, admitted above) is not that portal,
  // and a second portal-leptos pod must not stand in for a missing portal-next.
  assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", proxies.map((proxy) => proxy.ID.startsWith("portal-next-") ? { ...proxy, ID: "portal-leptos-7c6d5e4f3-b2c3d.acme" } : proxy)), 0);
  // Chapter 3: a running api-edge revision is optional and admitted; a
  // leftover Chapter 2 api-edge Deployment pod fails the gate.
  assert.equal(status("1.31.2", ["1.31.2"], "proxies", [...proxies, { ID: "api-edge-r3-deployment-7f575b95cb-zcg57.acme", IstioVersion: "1.31.2" }]), 0);
  assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", [...proxies, { ID: "api-edge-96bd5987c-tml7s.acme", IstioVersion: "1.31.2" }]), 0);
  // An activator in another namespace must not stand in for Knative's.
  assert.notEqual(status("1.31.2", ["1.31.2"], "proxies", proxies.map((proxy) => proxy.ID.startsWith("activator-") ? { ...proxy, ID: "activator-74bf66d98c-4hdqd.acme" } : proxy)), 0);
});
