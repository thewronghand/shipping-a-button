#!/usr/bin/env bash
# Runs one load step from a k6 pod inside the cluster, bypassing the laptop's
# VM port forwarder (which collapsed at 1,000 users from the host).
# Usage: tools/load/in-cluster.sh <label> <stages-json> <out-dir>
# Runs with the same label must not overlap: each deletes any Job of its
# label, whichever run created it.
# When it returns, none of its load is left running, unless it said on stderr
# that it could not delete the Job or its pods. Every request kubectl sends
# gives up after 10 s (one call may send several), each wait for a delete
# after 120 s, and a failed delete is tried once more. In all the script
# returns within about 38 minutes: the 960 s wait for the Job, up to about
# 9 minutes of deletes before it and 9 after it, and about 4 minutes of other
# reads and pauses.
# Exit codes, and what each leaves behind:
#   0  the Job completed and k6's SUMMARY was read from its log. The Job and
#      its finished pod are kept.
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
#      Also 4 when the Job completed but k6's SUMMARY could not be read from
#      its log (stderr says so). Then nothing is deleted.
#   3  the Job could not be created: an old Job of this label could not be
#      deleted (it may still be running), the namespace or k6's script could not
#      be applied, the label is no DNS-1123 name, the stages break the YAML, or
#      a Job of this label exists again. Any Job of this label is deleted
#      again, whichever run created it.
#   64 it was not given three arguments.
#   130, 143  it was interrupted (INT, TERM). From the Job's creation until
#      the Job completes or fails, it first deletes the Job and its pods (as
#      above, it says on stderr if it could not). At any other time it stops
#      at once: before the Job's creation nothing of its load runs, and after
#      the Job has ended the Job is kept.
set -uo pipefail
[ $# -eq 3 ] || { echo "usage: tools/load/in-cluster.sh <label> <stages-json> <out-dir>" >&2; exit 64; }
label=$1; stages=$2; out=$3
mkdir -p "$out"
kube() { kubectl --request-timeout=10s "$@"; }
# Deletes the Job, then any pod of it still there (a Job deleted by hand can
# leave its pod stopping, or orphaned, and a Job the garbage collector cannot
# remove keeps its pod), and waits until they are gone. Both deletes run each
# time; backoffLimit is 0, so a pod deleted directly is not replaced. The 10 s
# request limit does not cut the wait: a pod ignoring SIGTERM was waited for
# through its 30 s grace period.
stop_load() {
  local try job pods
  for try in 1 2; do
    kube -n loadtest delete job "$label" --ignore-not-found --cascade=foreground --wait=true --timeout=120s >/dev/null; job=$?
    kube -n loadtest delete pods -l job-name="$label" --ignore-not-found --wait=true --timeout=120s >/dev/null; pods=$?
    [ "$job$pods" = 00 ] && return 0
    [ "$try" = 2 ] || sleep 5
  done
  echo "in-cluster.sh: could not delete job/$label or its pods, so its load may still be running" >&2; return 1
}
stop_load || exit 3
apply() { kube "$@" --dry-run=client -o yaml | kube apply -f - >/dev/null; }
if ! { apply create namespace loadtest && apply -n loadtest create configmap k6-script --from-file=users.js=tools/load/users.js; }; then
  echo "in-cluster.sh: could not apply namespace loadtest and configmap k6-script" >&2; exit 3
fi
counter() { curl -s -m 10 http://127.0.0.1:8098/api/counter.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).total)}catch{console.log("NA")}})'; }
restarts() { kube get pods -n acme -n acme-data -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}={range .status.containerStatuses[*]}{.restartCount},{end}{"\n"}{end}' 2>/dev/null | grep -E "^(acme|acme-data|istio-system)/" | sort; }
before=$(counter); restarts > "$out/$label.restarts-before"
# From here until the Job ends, an interrupt deletes the Job and its pods.
trap 'stop_load; exit 130' INT
trap 'stop_load; exit 143' TERM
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
# ANDs repeated --for flags, so the Job's name, true conditions and failure
# reason are read instead: no answer means the Job is gone, and a failed read
# is retried.
ended=unfinished; deadline=$((SECONDS + 960))
while [ "$SECONDS" -lt "$deadline" ]; do
  if ! state=$(kube -n loadtest get "job/$label" --ignore-not-found -o jsonpath='{.metadata.name} {.status.conditions[?(@.status=="True")].type};{.status.conditions[?(@.type=="Failed")].reason}'); then
    ended=unreadable
  elif [ -z "$state" ]; then
    ended=deleted; break
  else
    ended=unfinished
    case " ${state%%;*} " in
      *" Complete "*) ended=complete; break ;;
      *" Failed "*) ended="failed(${state#*;})"; break ;;
    esac
  fi
  sleep 2
done
# An ended Job has no load left, so an interrupt from here keeps it.
case $ended in complete | failed*) trap - INT TERM ;; esac
# Reads after the wait are tried three times, 2 s apart, like the wait's.
read3() { local try got; for try in 1 2 3; do got=$(kube "$@") && { printf '%s\n' "$got"; return 0; }; [ "$try" = 3 ] || sleep 2; done; return 1; }
if ! pod=$(read3 -n loadtest get pods -l job-name="$label" -o name); then
  reason=unreadable
  echo "in-cluster.sh: could not read the pods of job/$label, so its log is unavailable" | tee "$out/$label.log" >&2
elif [ -z "$pod" ]; then
  reason=no-pod
  echo "in-cluster.sh: found no pod of job/$label (Kubernetes removes it at the 900 s deadline, or with the Job), so its log is unavailable" | tee "$out/$label.log" >&2
else
  pod=${pod%%$'\n'*}
  reason=$(read3 -n loadtest get "$pod" -o jsonpath='{.status.containerStatuses[0].state.terminated.reason}') || reason=unreadable
  read3 -n loadtest logs "$pod" > "$out/$label.log" ||
    echo "in-cluster.sh: could not read the log of $pod" | tee "$out/$label.log" >&2
fi
case $ended in complete | failed*) ;; *) stop_load ;; esac
sleep 15; after=$(counter); restarts > "$out/$label.restarts-after"
summary=$(grep -o 'SUMMARY .*' "$out/$label.log" | tail -1)
echo "label=$label job=$ended k6_end=$reason counter_before=$before counter_after=$after $summary" | tee "$out/$label.result"
diff "$out/$label.restarts-before" "$out/$label.restarts-after" >/dev/null || { echo "  restarts changed:"; diff "$out/$label.restarts-before" "$out/$label.restarts-after" | grep '^>' ; }
case $ended in
  complete) [ -n "$summary" ] && exit 0
    echo "in-cluster.sh: job/$label completed, but k6's SUMMARY could not be read from its log, so the step's result is lost" >&2; exit 4 ;;
  failed*) exit 1 ;;
  deleted | unreadable) exit 4 ;;
  *) exit 2 ;;
esac
