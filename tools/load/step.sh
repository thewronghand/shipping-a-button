#!/usr/bin/env bash
# Runs one load step with a memory guard and records the outcome.
# Usage: tools/load/step.sh <label> <stages-json> <out-dir>
set -uo pipefail
label=$1; stages=$2; out=$3; limit_kb=${K6_RSS_LIMIT_KB:-6291456}
mkdir -p "$out"
counter() { curl -s -m 10 http://127.0.0.1:8098/api/counter.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).total)}catch{console.log("NA")}})'; }
restarts() { kubectl get pods -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}={range .status.containerStatuses[*]}{.restartCount},{end}{"\n"}{end}' 2>/dev/null | grep -v kube-system; }
before=$(counter); restarts > "$out/$label.restarts-before"
STAGES="$stages" k6 run --quiet --summary-export "$out/$label.summary.json" tools/load/users.js > "$out/$label.log" 2>&1 &
pid=$!; peak=0; killed=""
while kill -0 $pid 2>/dev/null; do
  rss=$(ps -o rss= -p $pid 2>/dev/null | tr -d ' '); [ -n "$rss" ] && [ "$rss" -gt "$peak" ] && peak=$rss
  if [ -n "$rss" ] && [ "$rss" -gt "$limit_kb" ]; then kill -INT $pid; sleep 5; kill -9 $pid 2>/dev/null; killed="k6 RSS ${rss} KB exceeded guard"; break; fi
  sleep 2
done
wait $pid 2>/dev/null; code=$?
sleep 15; after=$(counter); restarts > "$out/$label.restarts-after"
echo "label=$label exit=$code k6_peak_rss_mb=$((peak/1024)) counter_before=$before counter_after=$after ${killed:+guard=\"$killed\"}" | tee "$out/$label.result"
