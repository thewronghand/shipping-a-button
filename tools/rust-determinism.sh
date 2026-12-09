#!/usr/bin/env bash
# Chapter 5 (S-06) determinism check for the Rust linux binaries. Builds
# //rust/probe:acme_probe_linux_arm64 (acme-kernel with librdkafka, and neo4rs
# with ring: the server images' native code) twice, each time in a new, empty
# output base with the disk and remote caches off, and compares the binaries'
# sha256. tools/determinism.sh covers the images; this covers what T3's
# service images will hold until they join it.
#
# zig (hermetic_cc_toolchain) keeps a cache outside Bazel: /var/tmp/zig-cache
# for compile actions and ~/.cache/zig for the toolchain's own wrapper. Its
# start files and libunwind come from there, so a warm cache can hide a
# difference. --clear-zig-caches removes both before each build; they are
# shared with every zig build on the machine, so it is a flag, not the default.
# Usage: tools/rust-determinism.sh [--clear-zig-caches] [empty or new work directory]
set -euo pipefail

clear_zig=0
if [[ ${1:-} == --clear-zig-caches ]]; then
  clear_zig=1
  shift
fi
repo=$(cd "$(dirname "$0")/.." && pwd)
if [[ $# -gt 0 ]]; then
  work=$1
  mkdir -p "$work"
  [[ -z $(ls -A "$work") ]] || { echo "rust-determinism.sh: $work is not empty" >&2; exit 2; }
else
  work=$(mktemp -d)
fi
work=$(cd "$work" && pwd)
cd "$repo"
target=//rust/probe:acme_probe_linux_arm64

# An interrupted or failed run leaves no output base behind (Bazel writes its
# outputs read-only, hence the chmod).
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

run() {
  local n=$1 base="$work/base$1"
  if [[ "$clear_zig" == 1 ]]; then
    rm -rf /var/tmp/zig-cache "$HOME/.cache/zig"
  fi
  current_base=$base
  local start=$SECONDS
  bazel --output_base="$base" build --symlink_prefix=/ --disk_cache= --remote_cache= "$target"
  local root file
  root=$(bazel --output_base="$base" info execution_root 2>/dev/null)
  file=$(bazel --output_base="$base" cquery --output=files "$target" 2>/dev/null)
  cp "$root/$file" "$work/acme_probe.$n"
  echo "run $n: $((SECONDS - start)) s, sha256:$(shasum -a 256 "$work/acme_probe.$n" | cut -d' ' -f1)" | tee -a "$work/runs.txt"
  bazel --output_base="$base" clean --expunge 2>/dev/null
  bazel --output_base="$base" shutdown 2>/dev/null || true
  rm -f "$base/lock"
  rmdir "$base"
  current_base=
}

run 1
run 2
if cmp -s "$work/acme_probe.1" "$work/acme_probe.2"; then
  echo "rust-determinism: the same binary twice ($work)"
  rm "$work/acme_probe.1" "$work/acme_probe.2"
else
  echo "rust-determinism: the binaries differ ($work/acme_probe.1, $work/acme_probe.2)" >&2
  exit 1
fi
