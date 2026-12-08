#!/usr/bin/env bash
# Chapter 4 (S-05) deterministic build gate. Builds the nine images, the
# HTTP/1 guard Wasm and the manifest that embeds it twice, each time in a new,
# empty Bazel output base (the repository cache stays: downloads are pinned by
# hash), and compares their digests: the image manifest digest, or the file's
# sha256. Exits 1 when any differ, after tools/determinism-diff.ts lists the
# first differing layer entries. Heavy (two cold builds), so it is a command of
# its own and not part of infra/up.sh's gates.
# Usage: tools/determinism.sh [work directory]
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
work=${1:-$(mktemp -d)}
mkdir -p "$work"
cd "$repo"

targets=(
  //services/ingest:image
  //services/hierarchy:image
  //services/settlement:image
  //services/button:image
  //services/counter:image
  //services/interactions:image
  //services/portal-next:image
  //services/api-edge:image
  //services/button-worker:image
  //infra/envoy:http1_guard_wasm
  //infra/envoy:http1_guard_yaml
)

# name <label>: services/x:image -> x, infra/envoy:y -> y
name() {
  case $1 in
    *:image) local package=${1%:image}; echo "${package##*/}" ;;
    *) echo "${1##*:}" ;;
  esac
}

# digest <path>: an OCI layout's manifest digest, or a file's sha256.
digest() {
  if [ -f "$1/index.json" ]; then
    node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).manifests[0].digest)' "$1/index.json"
  else
    echo "sha256:$(shasum -a 256 "$1" | cut -d' ' -f1)"
  fi
}

run() {
  local n=$1 base="$work/base$1" out="$work/run$1"
  mkdir -p "$out"
  local start=$SECONDS
  bazel --output_base="$base" build --symlink_prefix=/ "${targets[@]}"
  echo "run $n: build $((SECONDS - start)) s" >>"$work/times.txt"
  local root
  root=$(bazel --output_base="$base" info execution_root 2>/dev/null)
  : >"$out/digests.txt"
  for target in "${targets[@]}"; do
    local file
    file=$(bazel --output_base="$base" cquery --output=files "$target" 2>/dev/null)
    cp -RL "$root/$file" "$out/$(name "$target")"
    echo "$(name "$target") $(digest "$out/$(name "$target")")" >>"$out/digests.txt"
  done
  # The copies above are all the comparison needs; drop the output base so the
  # second build starts from nothing and the disk holds one at a time.
  bazel --output_base="$base" clean --expunge 2>/dev/null
  bazel --output_base="$base" shutdown 2>/dev/null || true
  rm -f "$base/lock"
  rmdir "$base"
}

run 1
run 2

same=0
while read -r artifact d1; do
  d2=$(awk -v a="$artifact" '$1 == a { print $2 }' "$work/run2/digests.txt")
  if [ "$d1" = "$d2" ]; then
    same=$((same + 1))
    echo "same    $artifact $d1"
  else
    echo "DIFFERS $artifact $d1 $d2"
    node "$repo/tools/determinism-diff.ts" "$work/run1/$artifact" "$work/run2/$artifact"
  fi
done <"$work/run1/digests.txt"
echo "determinism: $same / ${#targets[@]} artifacts with the same digest ($work)"
[ "$same" -eq "${#targets[@]}" ] || exit 1
# Nothing to inspect: keep the digest lists, drop the copies (about 2 GB).
for n in 1 2; do
  mv "$work/run$n/digests.txt" "$work/run$n.digests.txt"
  chmod -R u+w "${work:?}/run$n"
  rm -r "${work:?}/run$n"
done
