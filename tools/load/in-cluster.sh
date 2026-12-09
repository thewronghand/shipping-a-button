#!/usr/bin/env bash
# Runs one load step from a k6 pod inside the cluster, bypassing the laptop's
# VM port forwarder (which collapsed at 1,000 users from the host).
# Usage: tools/load/in-cluster.sh <label> <stages-json> <out-dir>
set -uo pipefail
label=$1; stages=$2; out=$3
mkdir -p "$out"
kubectl create namespace loadtest --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl -n loadtest create configmap k6-script --from-file=users.js=tools/load/users.js --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl -n loadtest delete job "$label" --ignore-not-found --wait=true >/dev/null
counter() { curl -s -m 10 http://127.0.0.1:8098/api/counter.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).total)}catch{console.log("NA")}})'; }
restarts() { kubectl get pods -n acme -n acme-data -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}={range .status.containerStatuses[*]}{.restartCount},{end}{"\n"}{end}' 2>/dev/null | grep -E "^(acme|acme-data|istio-system)/" | sort; }
before=$(counter); restarts > "$out/$label.restarts-before"
cat <<YAML | kubectl apply -f - >/dev/null
apiVersion: batch/v1
kind: Job
metadata: { name: $label, namespace: loadtest }
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      containers:
        - name: k6
          image: grafana/k6:2.3.0
          imagePullPolicy: Never
          args: [run, --quiet, /scripts/users.js]
          env:
            - { name: BASE_URL, value: "http://istio-ingressgateway.istio-system.svc.cluster.local" }
            - { name: STAGES, value: '$stages' }
          resources:
            requests: { cpu: "1", memory: 512Mi }
            limits: { cpu: "2", memory: 4Gi }
          volumeMounts: [{ name: script, mountPath: /scripts }]
      volumes: [{ name: script, configMap: { name: k6-script } }]
YAML
# Wait until the Job completes or fails, at most 900 s. kubectl ANDs repeated
# --for flags, so the Job's true conditions are read instead.
ended=unfinished; deadline=$((SECONDS + 900))
while [ "$SECONDS" -lt "$deadline" ]; do
  conditions=" $(kubectl -n loadtest get "job/$label" -o jsonpath='{.status.conditions[?(@.status=="True")].type}' 2>/dev/null) "
  case $conditions in
    *" Complete "*) ended=complete; break ;;
    *" Failed "*) ended=failed; break ;;
  esac
  sleep 2
done
pod=$(kubectl -n loadtest get pods -l job-name="$label" -o name | head -1)
reason=$(kubectl -n loadtest get "$pod" -o jsonpath='{.status.containerStatuses[0].state.terminated.reason}')
kubectl -n loadtest logs "$pod" > "$out/$label.log" 2>&1
sleep 15; after=$(counter); restarts > "$out/$label.restarts-after"
summary=$(grep -o 'SUMMARY .*' "$out/$label.log" | tail -1)
echo "label=$label job=$ended k6_end=$reason counter_before=$before counter_after=$after $summary" | tee "$out/$label.result"
diff "$out/$label.restarts-before" "$out/$label.restarts-after" >/dev/null || { echo "  restarts changed:"; diff "$out/$label.restarts-before" "$out/$label.restarts-after" | grep '^>' ; }
# 0: the Job completed, 1: it failed, 2: it did neither within 900 s.
case $ended in complete) exit 0 ;; failed) exit 1 ;; *) exit 2 ;; esac
