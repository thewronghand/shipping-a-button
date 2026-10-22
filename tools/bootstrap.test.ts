import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("bootstrap's actual version gate admits only Istio 1.31.2 clients, control planes and every required data-plane proxy", () => {
  const bootstrap = readFileSync(new URL("../infra/up.sh", import.meta.url), "utf8");
  const script = /node --input-type=module -e '([\s\S]*?)' "\$1"/.exec(bootstrap)?.[1];
  assert.ok(script, "Version gate extraction failed");
  const proxyIds = ["kafka-0.acme-data", "neo4j-0.acme-data", "dgraph-0.acme-data", ...["hierarchy", "settlement", "button", "counter", "interactions", "portal"].map((name) => `${name}-pod.acme`), "istio-ingressgateway-pod.istio-system"];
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
});
