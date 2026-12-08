#!/usr/bin/env bash
# Digest of the files one `next build` reads (Chapter 4, S-05), behind each
# Next workspace's :next_build_inputs. tools/next-build-pins.ts derives the
# BUILD_ID and Math.random's seed from it, tools/next-build-keys.ts the keys
# (with this machine's secret). Third-party packages count through
# pnpm-lock.yaml, rules_js through MODULE.bazel; the Node binary, this script
# and the build's rule and script (tools/next_app.bzl, tools/next-build.sh)
# are listed like sources; directories (package links) are skipped, their
# files are listed on their own.
# Usage: next-build-inputs.sh <output> <file>...
set -euo pipefail

out=$1
shift
for f in "$@"; do
  [ -f "$f" ] || continue
  # The output tree's configuration directory is not an input.
  rel=${f#bazel-out/*/bin/}
  printf '%s %s\n' "$(shasum -a 256 <"$f" | cut -d' ' -f1)" "$rel"
done | LC_ALL=C sort -k2 | shasum -a 256 | cut -d' ' -f1 >"$out"
