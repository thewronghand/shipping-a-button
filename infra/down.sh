#!/usr/bin/env bash
set -euo pipefail
repository_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repository_dir"
context=kind-shipping-a-button

# Delete only Chapter 1 resources. Keep the kind cluster, Istio and mesh-wide policy.
kubectl --context "$context" delete -f infra/k8s/50-ingress.yaml --ignore-not-found
kubectl --context "$context" delete -f infra/k8s/40-services.yaml --ignore-not-found
kubectl --context "$context" delete -f infra/k8s/30-ingest.yaml --ignore-not-found
kubectl --context "$context" delete -f infra/k8s/20-mesh.yaml --ignore-not-found
kubectl --context "$context" delete -f infra/k8s/10-data.yaml --ignore-not-found --wait=true
# All application history is local to these three claims; down resets the experiment.
kubectl --context "$context" -n acme-data delete job kafka-volume-migration --ignore-not-found --wait=true
kubectl --context "$context" -n acme-data delete pvc log-kafka-0 data-kafka-0 data-neo4j-0 data-dgraph-0 --ignore-not-found --wait=true
kubectl --context "$context" delete -f infra/k8s/25-authorization.yaml --ignore-not-found
kubectl --context "$context" delete -f infra/k8s/05-identities.yaml --ignore-not-found
kubectl --context "$context" delete namespace acme-data --ignore-not-found
