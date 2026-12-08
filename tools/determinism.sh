#!/usr/bin/env bash
# Chapter 4 (S-05) deterministic build gate. Builds the ten images, the
# HTTP/1 guard Wasm and the manifest that embeds it, and (Chapter 5) the
# Worker's Wasm as rustc writes it, three times, each time in a new, empty
# Bazel output base, and compares their digests: the image manifest digest,
# or the file's sha256. Every action runs again in each
# output base, with the disk and remote caches turned off: one set in a
# user's bazelrc would hand runs 2 and 3 the outputs of run 1 (review r3
# minor 1). What stays is the repository cache (downloads, pinned by hash)
# and, under it, Bazel 9's repo contents cache: the external repositories as
# fetched and extracted, which each output base links to. So no run is a
# build from nothing (review r2 minor 1); that would add
# --repo_contents_cache= to every command, for about 3 GB more disk per
# output base.
#   run 1, run 2: a build of only these targets.
#   run 3: `bazel test //...` first, then the build: infra/up.sh's order. The
#          tests build every target, these included (next build among the
#          other actions, in no set order), so the build after them only
#          collects the artifacts: the run checks that the bring-up's order
#          gives the same ones. That next build reads only its declared
#          inputs, whatever else the output base holds, is
#          tools/next-build.sh's doing, checked by tools/next-stale-inputs.sh.
# Exits 1 when any differ, after tools/determinism-diff.ts lists the first
# differing layer entries. Heavy (three builds in empty output bases), so it
# is a command of its own and not part of infra/up.sh's gates. The same
# machine is the scope: next build's keys come from this machine's secret
# (tools/next_build_secret.bzl).
# Usage: tools/determinism.sh [empty or new work directory]
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
if [[ $# -gt 0 ]]; then
  work=$1
  mkdir -p "$work"
  [[ -z $(ls -A "$work") ]] || { echo "determinism.sh: $work is not empty" >&2; exit 2; }
else
  work=$(mktemp -d)
fi
work=$(cd "$work" && pwd)
cd "$repo"

# An interrupted or failed run leaves no output base behind. Bazel writes its
# outputs read-only, hence the chmod before the removal.
current_base=
cleanup() {
  [[ -n "$current_base" && -d "$current_base" ]] || return 0
  bazel --output_base="$current_base" shutdown 2>/dev/null || true
  chmod -R u+w "$current_base" 2>/dev/null || true
  rm -rf "${current_base:?}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The images are //:images' (BUILD.bazel names them once).
targets=()
while IFS= read -r target; do targets+=("$target"); done < <(bazel query 'labels(srcs, //:images)' 2>/dev/null)
[[ ${#targets[@]} -eq 10 ]] || { echo "determinism.sh: expected ten images in //:images, found ${#targets[@]}" >&2; exit 2; }
targets+=(//infra/envoy:http1_guard_wasm //infra/envoy:http1_guard_yaml //rust/button-worker:button_worker_wasm)

# name <label>: services/x:image -> x, infra/envoy:y -> y
name() {
  case $1 in
    *:image) local package=${1%:image}; echo "${package##*/}" ;;
    *) echo "${1##*:}" ;;
  esac
}

# digest <path>: an OCI layout's manifest digest, or a file's sha256.
digest() {
  if [[ -f "$1/index.json" ]]; then
    node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).manifests[0].digest)' "$1/index.json"
  else
    echo "sha256:$(shasum -a 256 "$1" | cut -d' ' -f1)"
  fi
}

# run <n> [test]: run 1 keeps a copy of every artifact; later runs copy only
# what differs from run 1 (for determinism-diff.ts), so the disk holds one
# output base and at most two copies at a time.
run() {
  local n=$1 mode=${2:-} base="$work/base$1" out="$work/run$1"
  mkdir -p "$out"
  current_base=$base
  local start=$SECONDS
  local flags=(--symlink_prefix=/ --disk_cache= --remote_cache=)
  if [[ "$mode" == test ]]; then
    bazel --output_base="$base" test "${flags[@]}" //...
  fi
  bazel --output_base="$base" build "${flags[@]}" "${targets[@]}"
  echo "run $n${mode:+ ($mode first)}: $((SECONDS - start)) s" >>"$work/times.txt"
  local root target file artifact
  root=$(bazel --output_base="$base" info execution_root 2>/dev/null)
  : >"$out/digests.txt"
  for target in "${targets[@]}"; do
    file=$(bazel --output_base="$base" cquery --output=files "$target" 2>/dev/null)
    artifact=$(name "$target")
    if [[ "$n" == 1 ]]; then
      cp -RL "$root/$file" "$out/$artifact"
      echo "$artifact $(digest "$out/$artifact")" >>"$out/digests.txt"
    else
      local d
      d=$(digest "$root/$file")
      echo "$artifact $d" >>"$out/digests.txt"
      if [[ "$d" != $(awk -v a="$artifact" '$1 == a { print $2 }' "$work/run1/digests.txt") ]]; then
        cp -RL "$root/$file" "$out/$artifact"
      fi
    fi
  done
  # The digests (and copies) are all the comparison needs; drop the output
  # base so the next build starts from nothing.
  bazel --output_base="$base" clean --expunge 2>/dev/null
  bazel --output_base="$base" shutdown 2>/dev/null || true
  rm -f "$base/lock"
  rmdir "$base"
  current_base=
}

run 1
run 2
run 3 test

failed=0
for n in 2 3; do
  same=0
  while read -r artifact d1; do
    dn=$(awk -v a="$artifact" '$1 == a { print $2 }' "$work/run$n/digests.txt")
    if [[ "$d1" == "$dn" ]]; then
      same=$((same + 1))
      echo "same    run $n $artifact $d1"
    else
      echo "DIFFERS run $n $artifact $d1 $dn"
      node "$repo/tools/determinism-diff.ts" "$work/run1/$artifact" "$work/run$n/$artifact"
    fi
  done <"$work/run1/digests.txt"
  echo "determinism: run 1 vs run $n: $same / ${#targets[@]} artifacts with the same digest ($work)"
  [[ "$same" -eq "${#targets[@]}" ]] || failed=1
done
[[ "$failed" == 0 ]] || exit 1
# Nothing to inspect: keep the digest lists, drop the copies.
for n in 1 2 3; do
  mv "$work/run$n/digests.txt" "$work/run$n.digests.txt"
  chmod -R u+w "$work/run$n"
  rm -r "${work:?}/run$n"
done
