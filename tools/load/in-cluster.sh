#!/usr/bin/env bash
# Runs one load step from a k6 pod inside the cluster, bypassing the laptop's
# VM port forwarder (which collapsed at 1,000 users from the host).
# Usage: tools/load/in-cluster.sh <label> <stages-json> <out-dir>
# Runs with the same label must not overlap: each deletes any Job of its label.
# When it returns, none of its load is left running, unless it said on stderr
# that it could not delete a Job of its label or its pods, or that a create
# which timed out or was interrupted may still start one; or unless it was
# interrupted while deleting an old Job of its label before the create (129,
# 130, 143): that Job may then still run, and nothing is said on stderr.
# Every request kubectl sends gives up after 10 s (one call may send several),
# each wait for a delete after 120 s, and a failed delete is tried once more:
# in all it returns within about 38 minutes. An interrupt after the create
# runs a delete first, and each further one during that delete starts it over,
# up to about 9 minutes more each time (about 48 in all with one): interrupts
# cannot cut a delete short, which matters with the API server unreachable,
# and only SIGKILL stops the script sooner, leaving what it had not deleted.
# Exit codes, and what each leaves behind:
#   0  the Job completed and k6's SUMMARY was read from its log. The Job and
#      its pod are kept.
#   1  the Job failed: k6 failed, or it ran past its 900 s activeDeadlineSeconds
#      (job= gives the reason). The Job is kept, and its ended pod, except at
#      the deadline: then Kubernetes removes the pod and k6's log is lost.
#   2  the Job did neither within 960 s.
#   4  the Job was deleted while waiting, or the last read of it before the
#      960 s ran out failed (failed reads are retried).
#      On 2 and 4 the script saves what log there is, then deletes the Job and
#      its pods.
#   5  the Job completed, but k6's SUMMARY could not be read. The Job is kept.
#   3  the step did not run: an old Job of this label could not be deleted
#      (it may still be running), the namespace or k6's script could not be
#      applied, or the create failed (the stages break the YAML, a Job of this
#      label exists again, or the request failed or timed out). After a failed
#      create it deletes any Job of this label, so a create that timed out but
#      went through has its Job deleted, perhaps after k6 started; or the Job
#      may appear later, as stderr says.
#   64 not three arguments, or the label is not a DNS-1123 label.
#   129, 130, 143  interrupted (HUP, INT, TERM). From the create until the Job
#      has ended or the script has tried to delete it, it first deletes the Job
#      and its pods; otherwise it exits without deleting anything, also while
#      deleting an old Job of this label before the create: that Job may then
#      still run, and nothing is said on stderr. bash acts on a signal once the
#      running command returns. Ctrl-C signals kubectl too, so that is at once;
#      a TERM or HUP sent to the script alone (kill, timeout) waits for the
#      running kubectl call, up to about 130 s while it waits for a delete.
set -uo pipefail
dns1123='^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$'
[[ $# -eq 3 && $1 =~ $dns1123 ]] || { echo "usage: tools/load/in-cluster.sh <label> <stages-json> <out-dir> (label: a DNS-1123 label)" >&2; exit 64; }
label=$1; stages=$2; out=$3
mkdir -p "$out"
kube() { kubectl --request-timeout=10s "$@"; }
# Makes INT, TERM and HUP run the given command with 130, 143 or 129. They are
# trapped throughout: kubectl exits 1 on a signal while it waits for a delete,
# and bash without a trap would then carry on.
# shellcheck disable=SC2064 # expands now on purpose
trap_signals() { trap "$1 130" INT; trap "$1 143" TERM; trap "$1 129" HUP; }
trap_signals exit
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
  echo "in-cluster.sh: could not delete job/$label or its pods, which may still be running" >&2; return 1
}
stop_load || exit 3
apply() { kube "$@" --dry-run=client -o yaml | kube apply -f - >/dev/null; }
if ! { apply create namespace loadtest && apply -n loadtest create configmap k6-script --from-file=users.js=tools/load/users.js; }; then
  echo "in-cluster.sh: could not apply namespace loadtest and configmap k6-script" >&2; exit 3
fi
counter() { curl -s -m 10 http://127.0.0.1:8098/api/counter.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).total)}catch{console.log("NA")}})'; }
restarts() { kube get pods -n acme -n acme-data -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}={range .status.containerStatuses[*]}{.restartCount},{end}{"\n"}{end}' 2>/dev/null | grep -E "^(acme|acme-data|istio-system)/" | sort; }
before=$(counter); restarts > "$out/$label.restarts-before"
# From here until the Job ends or is deleted, an interrupt deletes the Job and
# its pods; one during the create also warns that the Job may still appear.
late="the Job may still appear and start its load: check with kubectl -n loadtest get job $label"
creating=1
# shellcheck disable=SC2329 # run by the traps
interrupted() { [ -z "$creating" ] || echo "in-cluster.sh: interrupted while creating job/$label; $late" >&2; stop_load; exit "$1"; }
trap_signals interrupted
cat <<YAML | kube create -f - >/dev/null || { creating=; echo "in-cluster.sh: could not create job/$label; if the create timed out, $late" >&2; stop_load; exit 3; }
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
creating=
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
case $ended in complete | failed*) trap_signals exit ;; esac
# The pod list and log are read up to three times, 2 s apart, like the wait's
# reads; k6's end reason, only informative, once.
read3() { local try got; for try in 1 2 3; do got=$(kube "$@") && { printf '%s\n' "$got"; return 0; }; [ "$try" = 3 ] || sleep 2; done; return 1; }
if ! pod=$(read3 -n loadtest get pods -l job-name="$label" -o name); then
  reason=unreadable
  echo "in-cluster.sh: could not read the pods of job/$label, so its log is unavailable" | tee "$out/$label.log" >&2
elif [ -z "$pod" ]; then
  reason=no-pod
  echo "in-cluster.sh: found no pod of job/$label (Kubernetes removes it at the 900 s deadline, or with the Job), so its log is unavailable" | tee "$out/$label.log" >&2
else
  pod=${pod%%$'\n'*}
  reason=$(kube -n loadtest get "$pod" -o jsonpath='{.status.containerStatuses[0].state.terminated.reason}') || reason=unreadable
  read3 -n loadtest logs "$pod" > "$out/$label.log" ||
    echo "in-cluster.sh: could not read the log of $pod" | tee "$out/$label.log" >&2
fi
case $ended in complete | failed*) ;; *) stop_load; trap_signals exit ;; esac
sleep 15; after=$(counter); restarts > "$out/$label.restarts-after"
summary=$(grep -o 'SUMMARY .*' "$out/$label.log" | tail -1)
echo "label=$label job=$ended k6_end=$reason counter_before=$before counter_after=$after $summary" | tee "$out/$label.result"
diff "$out/$label.restarts-before" "$out/$label.restarts-after" >/dev/null || { echo "  restarts changed:"; diff "$out/$label.restarts-before" "$out/$label.restarts-after" | grep '^>' ; }
case $ended in
  complete) [ -n "$summary" ] && exit 0
    echo "in-cluster.sh: job/$label completed, but k6's SUMMARY could not be read from its log, so the step's result is lost" >&2; exit 5 ;;
  failed*) exit 1 ;;
  deleted | unreadable) exit 4 ;;
  *) exit 2 ;;
esac
