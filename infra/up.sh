#!/usr/bin/env bash
set -euo pipefail

repository_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repository_dir"
context=kind-shipping-a-button
cluster=shipping-a-button

for tool in perl node npm docker kind kubectl; do command -v "$tool" >/dev/null; done
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]] || { echo 'Node 24 is required' >&2; exit 1; }

perl baseline/button.pl generate
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const actual = ['merchants.csv', 'transactions.csv'].map((file) =>
  `${createHash('sha256').update(readFileSync(`baseline/data/${file}`)).digest('hex')}  data/${file}\n`).join('');
assert.equal(actual, readFileSync('golden/data.sha256', 'utf8'), 'Generated data differs from golden');
JS

(cd services && npm ci --no-audit --no-fund && npm test && npx tsc --noEmit)

# Load images into the kind node. `kind load` imports with --all-platforms, which
# fails when Docker's containerd image store holds only the host platform's
# layers of a multi-arch image; importing without that flag works.
load_image() {
  docker save "$1" | docker exec --privileged -i "$cluster-control-plane" \
    ctr --namespace=k8s.io images import --snapshotter=overlayfs - >/dev/null
}
for image in apache/kafka:3.9.1 neo4j:5.26-community dgraph/standalone:v23.1.1; do
  load_image "$image"
done
for service in ingest hierarchy settlement button counter interactions portal; do
  target=service
  [[ "$service" != ingest ]] || target=ingest
  docker build --build-arg "SERVICE=$service" --target "$target" -f services/Dockerfile -t "acme/$service:chapter-1" .
  load_image "acme/$service:chapter-1"
done

kubectl --context "$context" apply -f infra/k8s/00-namespaces.yaml
kubectl --context "$context" apply -f infra/k8s/10-data.yaml
kubectl --context "$context" apply -f infra/k8s/20-mesh.yaml
for store in kafka neo4j dgraph; do
  kubectl --context "$context" -n acme-data rollout status "statefulset/$store" --timeout=300s
done

# The Job checks existing input counts before writing, including on a repeat up.
kubectl --context "$context" -n acme delete job ingest --ignore-not-found --wait=true
kubectl --context "$context" apply -f infra/k8s/30-ingest.yaml
if ! kubectl --context "$context" -n acme wait --for=condition=complete job/ingest --timeout=600s; then
  kubectl --context "$context" -n acme logs job/ingest -c ingest >&2 || true
  exit 1
fi
kubectl --context "$context" apply -f infra/k8s/40-services.yaml
# The local tag is intentionally fixed; restart running Pods to pick up a rebuilt image.
kubectl --context "$context" -n acme rollout restart deployment/hierarchy deployment/settlement deployment/button deployment/counter deployment/interactions deployment/portal
for service in hierarchy settlement button counter interactions portal; do
  kubectl --context "$context" -n acme rollout status "deployment/$service" --timeout=300s
done
kubectl --context "$context" apply -f infra/k8s/50-ingress.yaml
echo 'Chapter 1 ready: http://127.0.0.1:8098/'
