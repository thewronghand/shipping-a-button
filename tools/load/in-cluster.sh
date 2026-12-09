#!/usr/bin/env bash
# Runs one load step from a k6 pod inside the cluster, bypassing the laptop's
# VM port forwarder (which collapsed at 1,000 users from the host).
# Usage: tools/load/in-cluster.sh <label> <stages-json> <out-dir>
# When it returns, none of its load is left running, unless it said on stderr
# that it could not delete the Job. Each kubectl request gives up after 10 s,
# and each wait for a delete after 120 s.
# Exit codes, and what each leaves behind:
#   0  the Job completed. The Job and its finished pod are kept.
#   1  the Job failed: k6 failed, or it ran past its 900 s activeDeadlineSeconds
#      and Kubernetes stopped it (the result line's job= gives the reason). The
#      Job is kept and its pod has ended. At the deadline Kubernetes removes the
#      pod as well, so k6_end=no-pod and k6's log and SUMMARY are lost.
#   2  the Job did neither within 960 s.
#   4  the Job was deleted while waiting, or the last read of it before the
#      960 s ran out failed (failed reads are retried: the API server shares
#      the node with the load).
#      On 2 and 4 the script saves what log there is, then deletes the Job and
#      its pods and waits until they are gone.
#   3  the Job could not be created: an old Job of this label could not be
#      deleted (it may still be running), the label is no DNS-1123 name, the
#      stages break the YAML, or a Job of this label exists again. Anything
#      the attempt may have created is deleted again.
set -uo pipefail
label=$1; stages=$2; out=$3
mkdir -p "$out"
kube() { kubectl --request-timeout=10s "$@"; }
# Deletes the Job, then any pod of it still there (a Job deleted by hand can
# leave its pod stopping, or orphaned), and waits until they are gone.
stop_load() {
  kube -n loadtest delete job "$label" --ignore-not-found --cascade=foreground --wait=true --timeout=120s >/dev/null &&
    kube -n loadtest delete pods -l job-name="$label" --ignore-not-found --wait=true --timeout=120s >/dev/null && return 0
  echo "in-cluster.sh: could not delete job/$label and its pods, so its load may still be running" >&2; return 1
}
kube create namespace loadtest --dry-run=client -o yaml | kube apply -f - >/dev/null
kube -n loadtest create configmap k6-script --from-file=users.js=tools/load/users.js --dry-run=client -o yaml | kube apply -f - >/dev/null
stop_load || exit 3
counter() { curl -s -m 10 http://127.0.0.1:8098/api/counter.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).total)}catch{console.log("NA")}})'; }
restarts() { kube get pods -n acme -n acme-data -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}={range .status.containerStatuses[*]}{.restartCount},{end}{"\n"}{end}' 2>/dev/null | grep -E "^(acme|acme-data|istio-system)/" | sort; }
before=$(counter); restarts > "$out/$label.restarts-before"
cat <<YAML | kube create -f - >/dev/null || { echo "in-cluster.sh: could not create job/$label" >&2; stop_load; exit 3; }
apiVersion: batch/v1
kind: Job
metadata: { name: $label, namespace: loadtest }
spec:
  backoffLimit: 0
  # Kubernetes stops k6 at 900 s, within the 960 s wait below. If the wait
  # ends any other way than Complete or Failed, the script deletes the Job.
  activeDeadlineSeconds: 900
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
# Wait until the Job completes or fails: by its deadline, plus a minute for
# Kubernetes to stop the pod (it sets Failed once the pod has ended). kubectl
# ANDs repeated --for flags, so the Job's name and true conditions are read
# instead: no answer means the Job is gone, and a failed read is retried.
ended=unfinished; deadline=$((SECONDS + 960))
while [ "$SECONDS" -lt "$deadline" ]; do
  if ! state=$(kube -n loadtest get "job/$label" --ignore-not-found -o jsonpath='{.metadata.name} {.status.conditions[?(@.status=="True")].type}'); then
    ended=unreadable
  elif [ -z "$state" ]; then
    ended=deleted; break
  else
    ended=unfinished
    case " $state " in
      *" Complete "*) ended=complete; break ;;
      *" Failed "*) ended="failed($(kube -n loadtest get "job/$label" -o jsonpath='{.status.conditions[?(@.type=="Failed")].reason}'))"; break ;;
    esac
  fi
  sleep 2
done
pod=$(kube -n loadtest get pods -l job-name="$label" -o name | head -1)
if [ -n "$pod" ]; then
  reason=$(kube -n loadtest get "$pod" -o jsonpath='{.status.containerStatuses[0].state.terminated.reason}')
  kube -n loadtest logs "$pod" > "$out/$label.log" 2>&1
else
  reason="no-pod"
  echo "in-cluster.sh: found no pod of job/$label (Kubernetes removes it at the 900 s deadline, or with the Job), so its log is unavailable" | tee "$out/$label.log" >&2
fi
case $ended in complete | failed*) ;; *) stop_load ;; esac
sleep 15; after=$(counter); restarts > "$out/$label.restarts-after"
summary=$(grep -o 'SUMMARY .*' "$out/$label.log" | tail -1)
echo "label=$label job=$ended k6_end=$reason counter_before=$before counter_after=$after $summary" | tee "$out/$label.result"
diff "$out/$label.restarts-before" "$out/$label.restarts-after" >/dev/null || { echo "  restarts changed:"; diff "$out/$label.restarts-before" "$out/$label.restarts-after" | grep '^>' ; }
case $ended in complete) exit 0 ;; failed*) exit 1 ;; deleted | unreadable) exit 4 ;; *) exit 2 ;; esac
