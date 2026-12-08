#!/usr/bin/env bash
set -Eeuo pipefail

repository_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repository_dir"
context=kind-shipping-a-button
cluster=shipping-a-button
k() { kubectl --context "$context" "$@"; }

# Every timeout (including Istio, PVC migration and Jobs) reaches this trap.
# Show pod identity/status, current/previous logs and scheduling/probe events.
diagnostics() {
  local namespace=$1 pod container
  k --request-timeout=10s -n "$namespace" get pods -o wide >&2 || return 0
  for pod in $(k --request-timeout=10s -n "$namespace" get pods -o name); do
    k --request-timeout=10s -n "$namespace" describe "$pod" >&2 || true
    for container in $(k --request-timeout=10s -n "$namespace" get "$pod" -o 'jsonpath={.spec.initContainers[*].name} {.spec.containers[*].name}'); do
      k --request-timeout=10s -n "$namespace" logs "$pod" -c "$container" --tail=80 --timestamps >&2 || true
      k --request-timeout=10s -n "$namespace" logs "$pod" -c "$container" --previous --tail=80 --timestamps >&2 || true
    done
    k --request-timeout=10s -n "$namespace" get events --field-selector "involvedObject.name=${pod#pod/}" --sort-by=.metadata.creationTimestamp >&2 || true
  done
}
# >>> transition guard (tools/up-transition.test.ts runs this block)
# Set while a transition policy may be applied (24-transition-counter.yaml,
# 35-transition.yaml). No exit path (error, explicit exit,
# SIGINT/SIGTERM/SIGHUP) may leave the gateway allowed to call button directly,
# or portal-next allowed to call counter's data port once no portal-next pod
# of an earlier rollout runs.
transition_applied=false
transition_policies=(chapter-2-transition-button chapter-5-transition-counter)
# The restartedAt annotation of this run's portal-next rollout, set after its
# `rollout restart`; empty until then.
portal_next_rollout=
# The portal-next pods of an earlier rollout that still run, one per line:
# before this run's restart, every running pod. They may run a template that
# reads counter's data port (Chapter 4's). Fails if they cannot be listed.
old_portal_next_pods() {
  local listed name phase restarted
  listed=$(k --request-timeout=30s -n acme get pods -l app=portal-next -o 'jsonpath={range .items[*]}{.metadata.name}{"\t"}{.status.phase}{"\t"}{.metadata.annotations.kubectl\.kubernetes\.io/restartedAt}{"\n"}{end}') || return 1
  while IFS=$'\t' read -r name phase restarted; do
    [[ -n "$name" && "$phase" != Succeeded && "$phase" != Failed ]] || continue
    [[ -n "$portal_next_rollout" && "$restarted" == "$portal_next_rollout" ]] || echo "$name"
  done <<< "$listed"
}
remove_transition() {
  [[ "$transition_applied" == true ]] || return 0
  transition_applied=false
  local policies=(chapter-2-transition-button) old
  # counter's transition stays while an older portal-next may still read
  # counter's data port: 25-authorization.yaml is already narrowed, so those
  # reads would get RBAC 403. The next successful run deletes it once those
  # pods are gone, and its final gate checks that it did.
  if old=$(old_portal_next_pods) && [[ -z "$old" ]]; then
    policies+=(chapter-5-transition-counter)
  else
    echo "Kept authorizationpolicy chapter-5-transition-counter in acme: portal-next pods of an earlier rollout may still read counter's data port (${old:-they could not be listed}). The next successful infra/up.sh deletes it." >&2
  fi
  k --request-timeout=30s -n acme delete authorizationpolicy "${policies[@]}" --ignore-not-found >&2 \
    || echo "Could not delete authorizationpolicy ${policies[*]} in acme; delete them by hand" >&2
}
failed() {
  trap - ERR
  set +e
  # A failing command substitution fails again in its parent; report once.
  (( BASH_SUBSHELL == 0 )) || exit 1
  echo "Bootstrap failed at line $1: $2" >&2
  remove_transition
  for namespace in istio-system acme-data acme; do diagnostics "$namespace"; done
  exit 1
}
trap 'failed "$LINENO" "$BASH_COMMAND"' ERR
# EXIT also covers an explicit exit; signals exit through it.
trap 'remove_transition' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
# <<< transition guard

for tool in perl node bun bazel docker kind kubectl istioctl; do command -v "$tool" >/dev/null; done
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]] || { echo 'Node 24 is required' >&2; exit 1; }
# D6: Bun is the package manager and script runner; services still run on Node.
[[ $(bun --version) == 1.3.5 ]] || { echo 'Bun 1.3.5 is required' >&2; exit 1; }
# Chapter 4: the Bazel .bazelversion names (Bazelisk honours it; a plain bazel
# binary must be that version).
[[ $(bazel --version) == "bazel $(cat .bazelversion)" ]] || { echo "Bazel $(cat .bazelversion) is required" >&2; exit 1; }
# Chapter 4: the images build on macOS arm64 only (review r2 minor 2): Bazel
# runs darwin arm64 binaries of shellcheck and (in a test) workerd, and next
# build runs on the host, whose traced sharp natives the Next trees
# swap for linux arm64 ones by their darwin arm64 names (tools/defs.bzl
# MACOS_ARM64). The images themselves are linux arm64.
[[ $(uname -sm) == "Darwin arm64" ]] || { echo "The images build on macOS arm64 only (darwin arm64 shellcheck and workerd, host-traced sharp natives); this host is $(uname -sm)" >&2; exit 1; }

assert_istio_version() {
  # JavaScript, not shell: its ${...} are template literals.
  # shellcheck disable=SC2016
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import assert from "node:assert/strict";
    const version = JSON.parse(readFileSync(0, "utf8"));
    const supported = (value) => value === "1.31.2";
    assert.ok(supported(version.clientVersion?.version), "istioctl client must be exactly 1.31.2");
    if (["mesh", "proxies"].includes(process.argv[1])) {
      assert.ok(Array.isArray(version.meshVersion) && version.meshVersion.length > 0, "No Istio control plane reported");
      for (const component of version.meshVersion) {
        assert.ok(supported(component.Info?.version), "Every Istio control plane must be exactly 1.31.2");
      }
    }
    if (process.argv[1] === "proxies") {
      assert.ok(Array.isArray(version.dataPlaneVersion) && version.dataPlaneVersion.length >= 14, "Expected ingress, three store, eight application and two Knative proxies");
      for (const proxy of version.dataPlaneVersion) {
        assert.ok(supported(proxy.IstioVersion), `Proxy ${proxy.ID} must be exactly 1.31.2`);
      }
      const ids = version.dataPlaneVersion.map((proxy) => proxy.ID);
      // The Chapter 1 portal was removed; a leftover proxy means a stale pod.
      // Exactly portal-<replicaset hash>-<pod suffix>, so neither portal-next
      // nor the Chapter 5 portal-leptos counts.
      assert.ok(!ids.some((id) => /^portal-[a-z0-9]+-[a-z0-9]+\.acme$/.test(id)), "Chapter 1 portal proxy still present");
      // Chapter 3: api-edge is a Knative revision that may be scaled to zero,
      // so its proxy is optional. A Chapter 2 Deployment pod is stale.
      assert.ok(!ids.some((id) => /^api-edge-[a-z0-9]+-[a-z0-9]+\.acme$/.test(id)), "Chapter 2 api-edge proxy still present");
      for (const store of ["kafka", "neo4j", "dgraph"]) assert.ok(ids.includes(`${store}-0.acme-data`), `Missing ${store} proxy`);
      for (const service of ["hierarchy", "settlement", "button", "counter", "interactions", "portal-leptos", "portal-next", "button-worker", "istio-ingressgateway", "activator", "autoscaler"]) {
        const namespace = service === "istio-ingressgateway" ? "istio-system" : ["activator", "autoscaler"].includes(service) ? "knative-serving" : "acme";
        // Exactly <deployment>-<replicaset hash>-<pod suffix>: button- must not
        // be satisfied by a button-worker pod.
        const pod = new RegExp(`^${service}-[a-z0-9]+-[a-z0-9]+\\.${namespace}$`);
        assert.ok(ids.some((id) => pod.test(id)), `Missing ${service} proxy`);
      }
    }
  ' "$1"
}
istioctl version --remote=false --output=json | assert_istio_version client

perl baseline/button.pl generate
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const actual = ['merchants.csv', 'transactions.csv'].map((file) =>
  `${createHash('sha256').update(readFileSync(`baseline/data/${file}`)).digest('hex')}  data/${file}\n`).join('');
assert.equal(actual, readFileSync('golden/data.sha256', 'utf8'), 'Generated data differs from golden');
JS
# Gates on Bun's graph: the install from bun.lock, the dependency audit
# (C-06) and, from Chapter 4, the lockfile cross-check: Bazel reads
# services/pnpm-lock.yaml, which must resolve exactly what bun.lock does
# (tools/pnpm-lock.sh, tools/lockfiles.ts). Any finding fails the bring-up.
(cd services && bun install --frozen-lockfile && ../tools/pnpm-lock.sh check && bun audit)
# Gates on the graph the images are built from (Chapter 4): `bazel test //...`
# builds every target and runs every test there, which covers Chapter 3's
# other gates on the same sources: the tests (bun run test), the four
# typecheck projects, lint (S-04 no useEffect, S-03 console.log only) and the
# Storybook static build, the proof that its out-of-range glob override still
# works (SECURITY.md 2.3). It adds what only Bazel checks: the committed
# HTTP/1 guard manifest, next-render over the real build, the lockfile and
# kafkajs patch cross-checks and shellcheck.
bazel test //...

# A fresh machine needs only the listed tools and a running Docker daemon.
cluster_present=false
clusters=$(kind get clusters)
while IFS= read -r existing; do
  if [[ "$existing" == "$cluster" ]]; then cluster_present=true; fi
done <<< "$clusters"
if [[ "$cluster_present" == false ]]; then
  kind_node_image=kindest/node:v1.35.8@sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0
  docker pull "$kind_node_image"
  kind create cluster --config infra/kind.yaml --image "$kind_node_image"
fi
# Check an existing control plane before install can mutate it. A fresh cluster
# has none; check the newly installed plane before the first kubectl apply.
control_planes=$(k -n istio-system get deployments -l app=istiod -o name)
if [[ -n "$control_planes" ]]; then
  istioctl version --context "$context" --output=json | assert_istio_version mesh
fi
istioctl install --context "$context" --skip-confirmation -f infra/istio.yaml
k -n istio-system rollout status deployment/istiod --timeout=300s
istioctl version --context "$context" --output=json | assert_istio_version mesh
k apply -f infra/mtls.yaml
# runtimeValues are bootstrap settings; restart an existing gateway to pick up
# fragment rejection as well as any new resource settings.
k -n istio-system rollout restart deployment/istio-ingressgateway
for deployment in istiod istio-ingressgateway; do
  k -n istio-system rollout status "deployment/$deployment" --timeout=300s
done

# >>> Chapter 3: Knative Serving (S-03)
# Vendored release manifests, checked byte for byte before use (pins in
# infra/knative/kustomization.yaml). CRDs first: the main manifest also
# creates custom resources (Image, Certificate) of those kinds.
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const pins = {
  'serving-crds-v1.23.1.yaml': 'cdb7286867246f488cad8c28b523fff74aab0a94726969a908efb26dfd184988',
  'serving-core-v1.23.1.yaml': '63cadf529ca1366453d2c55177e71312c8ce39015303c665f08e774e19453f65',
  'net-istio-v1.23.0.yaml': '74fe1afaf2f7ec714f92d085a4211d54fde87bc6c5502538c07d9cf7cf01751e',
};
for (const [file, digest] of Object.entries(pins)) {
  assert.equal(createHash('sha256').update(readFileSync(`infra/knative/release/${file}`)).digest('hex'), digest, `${file} differs from its release`);
}
JS
k apply -f infra/knative/release/serving-crds-v1.23.1.yaml
k wait --for=condition=Established crd -l knative.dev/crd-install=true --timeout=60s
k apply -k infra/knative
for deployment in controller webhook autoscaler activator net-istio-controller net-istio-webhook; do
  k -n knative-serving rollout status "deployment/$deployment" --timeout=300s
done
# <<< Chapter 3: Knative Serving

# Docker 29's containerd store may hold just the host platform's layers.
# Import without kind load's --all-platforms (O-1).
load_image() {
  docker save "$1" | docker exec --privileged -i "$cluster-control-plane" \
    ctr --namespace=k8s.io images import --snapshotter=overlayfs - >/dev/null
}
for image in docker.io/istio/pilot:1.31.2@sha256:cc1376dfd15b82c2e1a5dae72c3064503391bc20969805c7901ed823dad94e94 docker.io/istio/proxyv2:1.31.2@sha256:de2028fe8f4cd36231f1a903218800f1ea2bdda7b8de49fb602d0bb399598256 docker.io/apache/kafka:3.9.1@sha256:4ceccc577f03f51f6af8dbfda55194d0d892f4fa7913ffbded567ce3895622ed docker.io/library/neo4j:5.26-community@sha256:eaee4488d580749ce332bd028f5be3917edf91f562d76c5443a51c08ec347b1f docker.io/dgraph/standalone:v23.1.1@sha256:6528847c4a9cb94c3329d798ced4da5d5cfd38cd0d39f84ab66f845391456054; do
  docker pull "$image"
  # Pull the original registry manifest into kind too. Docker-save archives
  # can rewrite manifest/index metadata and cannot preserve a registry pin.
  registry_repository=${image%@*}
  registry_pin="${registry_repository%:*}@${image#*@}"
  docker exec --privileged "$cluster-control-plane" ctr --namespace=k8s.io images pull "$registry_pin"
done
# >>> Chapter 4 (S-05): Bazel builds the ten images (rules_oci, on the
# pinned bases it pulls itself); `bazel run` of each oci_load loads it into
# Docker as acme/<name>:chapter-5, and load_image imports it into kind. The
# list is //:images (BUILD.bazel), the only place that names them.
bazel build //:images
images=$(bazel query 'labels(srcs, //:images)')
[[ $(wc -l <<< "$images") -eq 10 ]] || { echo 'Expected ten images in //:images' >&2; false; }
for label in $images; do
  bazel run "${label}_load"
  package=${label%:image}
  load_image "acme/${package##*/}:chapter-5"
done
# <<< Chapter 4

k apply -f infra/k8s/00-namespaces.yaml
k apply -f infra/k8s/05-identities.yaml
# >>> policies (tools/up-transition.test.ts runs this block)
# counter's transition goes first: 25-authorization.yaml narrows what the
# portal-next pods of an earlier deployment still call (see
# 24-transition-counter.yaml).
transition_applied=true
k apply -f infra/k8s/24-transition-counter.yaml
k apply -f infra/k8s/25-authorization.yaml
# <<< policies
# Remove objects that a plain kubectl apply would leave from round 1. Auto
# mTLS plus the mesh-wide STRICT policy now protect both namespaces.
k -n acme delete destinationrule chapter-1-services chapter-1-kafka chapter-1-neo4j chapter-1-dgraph --ignore-not-found
k -n acme delete peerauthentication chapter-1-strict --ignore-not-found
for namespace in acme istio-system; do
  k -n "$namespace" delete envoyfilter chapter-1-raw-paths --ignore-not-found
done
k apply -f infra/k8s/20-mesh.yaml

# StatefulSet claim templates and a Service's clusterIP are immutable. Upgrade
# Kafka without deleting history; kind's local-path provisioner cannot expand
# a bound claim in place. The copy Job is local disk I/O and has no network.
claim=$(k -n acme-data get statefulset kafka --ignore-not-found -o 'jsonpath={.spec.volumeClaimTemplates[0].metadata.name}')
legacy=$(k -n acme-data get pvc data-kafka-0 --ignore-not-found -o name)
if [[ "$claim" != log && -n "$legacy" ]]; then
  if [[ -n "$claim" ]]; then
    k -n acme-data scale statefulset kafka --replicas=0
    if [[ -n $(k -n acme-data get pod kafka-0 --ignore-not-found -o name) ]]; then
      k -n acme-data wait --for=delete pod/kafka-0 --timeout=300s
    fi
  fi
  k -n acme-data delete job kafka-volume-migration --ignore-not-found --wait=true
  k apply -f infra/k8s/15-kafka-volume-migration.yaml
  k -n acme-data wait --for=condition=complete job/kafka-volume-migration --timeout=600s
  k -n acme-data delete job kafka-volume-migration --wait=true
fi
if [[ -n "$claim" && "$claim" != log ]]; then
  k -n acme-data delete statefulset kafka --cascade=orphan --wait=true
fi
cluster_ip=$(k -n acme-data get service kafka --ignore-not-found -o 'jsonpath={.spec.clusterIP}')
if [[ -n "$cluster_ip" && "$cluster_ip" != None ]]; then
  k -n acme-data delete service kafka --wait=true
fi
k apply -f infra/k8s/10-data.yaml
for store in kafka neo4j dgraph; do
  generation=$(k -n acme-data get "statefulset/$store" -o 'jsonpath={.metadata.generation}')
  k -n acme-data wait "statefulset/$store" --for="jsonpath={.status.observedGeneration}=$generation" --timeout=60s
  desired=$(k -n acme-data get "statefulset/$store" -o 'jsonpath={.status.updateRevision}')
  current=$(k -n acme-data get "pod/$store-0" --ignore-not-found -o 'jsonpath={.metadata.labels.controller-revision-hash}')
  if [[ -n "$current" && "$current" != "$desired" ]]; then
    # OrderedReady can wait forever on the old crash-looping revision (O-2).
    k -n acme-data delete "pod/$store-0" --ignore-not-found --wait=true
  fi
  k -n acme-data rollout status "statefulset/$store" --timeout=600s
done
# A StatefulSet's application template may be unchanged while its injected
# proxy image changed. Recreate only pods still running a different proxy pin.
proxy_image=docker.io/istio/proxyv2:1.31.2@sha256:de2028fe8f4cd36231f1a903218800f1ea2bdda7b8de49fb602d0bb399598256
for store in kafka neo4j dgraph; do
  current_proxy=$(k -n acme-data get "pod/$store-0" -o 'jsonpath={.spec.containers[?(@.name=="istio-proxy")].image}{.spec.initContainers[?(@.name=="istio-proxy")].image}')
  if [[ "$current_proxy" != "$proxy_image" ]]; then
    k -n acme-data delete "pod/$store-0" --wait=true
    k -n acme-data rollout status "statefulset/$store" --timeout=600s
  fi
done

# The Job validates existing input counts before writing on every repeat up.
k -n acme delete job ingest --ignore-not-found --wait=true
k apply -f infra/k8s/30-ingest.yaml
k -n acme wait --for=condition=complete job/ingest --timeout=600s
# >>> button transition (tools/up-transition.test.ts runs this block)
# Keep ingress -> button allowed until the ingress routes statements to
# button-worker (see 35-transition.yaml). Not before: until 40-services.yaml
# replaces them, button's pods of a Chapter 1 deployment keep the `public`
# label that 25-authorization.yaml's public-callers admits.
transition_applied=true
k apply -f infra/k8s/35-transition.yaml
# <<< button transition
k apply -f infra/k8s/40-services.yaml
# Fixed local tags require fresh Pods after an image rebuild.
k -n acme rollout restart deployment/hierarchy deployment/settlement deployment/button deployment/counter deployment/interactions deployment/portal-leptos deployment/portal-next deployment/button-worker
# The rollout old_portal_next_pods (transition guard) tells older pods by.
portal_next_rollout=$(k -n acme get deployment portal-next -o 'jsonpath={.spec.template.metadata.annotations.kubectl\.kubernetes\.io/restartedAt}')
[[ -n "$portal_next_rollout" ]] || { echo 'portal-next has no restartedAt annotation after rollout restart' >&2; false; }
for service in hierarchy settlement button counter interactions portal-leptos portal-next button-worker; do
  k -n acme rollout status "deployment/$service" --timeout=600s
done
# >>> counter transition (tools/up-transition.test.ts runs this block)
# Chapter 5: portal-next reads the counter through portal-leptos and keeps
# only counter's probe port. A portal-next of an earlier rollout may still
# call counter's data port while it runs. portal-next's Recreate strategy
# (40-services.yaml) starts the new pod only once the old ones stopped
# running, so after rollout status none should be left. The wait stays as a
# defence: under a RollingUpdate strategy rollout status returns while old
# pods are still terminating, and the policy must outlive them.
old=$(old_portal_next_pods)
for pod in $old; do
  k -n acme wait --for=delete "pod/$pod" --timeout=300s
done
k -n acme delete authorizationpolicy chapter-5-transition-counter --ignore-not-found
# <<< counter transition
# >>> Chapter 3: api-edge as a Knative Service
# The Route needs the name api-edge for its own Service; Chapter 2's
# Deployment and Service go first (apply does not prune). Until 50-ingress.yaml
# is applied below, /api/ answers 503 on a redeploy over Chapter 2.
k -n acme delete deployment/api-edge --ignore-not-found --cascade=foreground --wait=true
if [[ -z $(k -n acme get service/api-edge --ignore-not-found -o 'jsonpath={.metadata.ownerReferences[?(@.kind=="Route")].name}') ]]; then
  k -n acme delete service/api-edge --ignore-not-found --wait=true
fi
k apply -f infra/k8s/45-api-edge.yaml
# A running revision Pod keeps the image it started with; replace it so a
# rebuilt acme/api-edge:chapter-5 is used. A scaled-to-zero revision has none.
k -n acme delete pod -l serving.knative.dev/revision=api-edge-r5 --ignore-not-found --wait=true
k -n acme wait ksvc/api-edge --for=condition=Ready --timeout=300s
# <<< Chapter 3: api-edge as a Knative Service
# >>> ingress switch (tools/up-transition.test.ts runs this block)
k apply -f infra/k8s/50-ingress.yaml
# Tighten only once the gateway's own route table sends statements to
# button-worker; until then it may still route them to button.
for attempt in $(seq 1 60); do
  routes=$(istioctl proxy-config routes --context "$context" deploy/istio-ingressgateway.istio-system -o json)
  if [[ "$routes" == *'outbound|8080||button-worker.acme.svc.cluster.local'* ]]; then break; fi
  [[ "$attempt" != 60 ]] || { echo 'Ingress never received the button-worker route' >&2; false; }
  sleep 1
done
k -n acme delete authorizationpolicy chapter-2-transition-button --ignore-not-found
transition_applied=false
# <<< ingress switch
# Chapter 3: return only once the gateway routes /api/ to the revision.
for attempt in $(seq 1 60); do
  routes=$(istioctl proxy-config routes --context "$context" deploy/istio-ingressgateway.istio-system -o json)
  if [[ "$routes" == *'outbound|80||api-edge-r5.acme.svc.cluster.local'* ]]; then break; fi
  [[ "$attempt" != 60 ]] || { echo 'Ingress never received the api-edge-r5 route' >&2; false; }
  sleep 1
done
# Chapter 2 replaced portal with portal-next/api-edge; apply does not prune.
# Removed only after the ingress stopped routing to it. Foreground deletion
# with --wait returns only after its ReplicaSets and Pods are gone, so the
# proxy gate below cannot still see a portal proxy.
k -n acme delete deployment/portal --ignore-not-found --cascade=foreground --wait=true
k -n acme delete service/portal serviceaccount/portal --ignore-not-found --wait=true
istioctl version --context "$context" --output=json | assert_istio_version proxies
# >>> transition gate (tools/up-transition.test.ts runs this block)
# Final gate: only button-worker may call button, and only portal-leptos and
# api-edge counter's data port. Fails closed: a failing `kubectl get` trips
# errexit on its own assignment.
present=$(k -n acme get authorizationpolicy "${transition_policies[@]}" --ignore-not-found -o name)
[[ -z "$present" ]] || { echo "Transition policies still present: $present" >&2; false; }
# <<< transition gate
echo 'Chapter 5 ready: http://127.0.0.1:8098/'
