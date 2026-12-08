#!/usr/bin/env bash
# `next build` of one Next workspace (Chapter 4, S-05), behind each Next
# workspace's :next_build (tools/next_app.bzl).
#
# The action runs outside the sandbox (D4), in the execroot, where an output
# base keeps every file earlier builds copied into bazel-out. Next finds
# routes and modules by reading directories, so it would build a route whose
# source was deleted since (review r2 major 1). So the build runs in a new
# directory that holds only the action's declared inputs, at their execroot
# paths: files are copied (clones on APFS), rules_js package directories are
# copied whole, and node_modules links are made again with the same relative
# targets, so the package layout, and with it Turbopack's chunk names, stays
# the same. Then `.next` and next-env.d.ts are copied to the declared outputs.
#
# Usage: next-build.sh NODE PACKAGE_DIR DOT_NEXT NEXT_ENV INPUTS
#   NODE         the Node binary
#   PACKAGE_DIR  the workspace in the output tree (bazel-out/<config>/bin/services/<app>)
#   DOT_NEXT     the declared .next directory
#   NEXT_ENV     the declared next-env.d.ts
#   INPUTS       a file with the action's inputs, one execroot path per line
#                (directories and symlinks as themselves)
# next build's output is shown only when it fails.
set -euo pipefail

node=$PWD/$1 package=$2 dot_next=$PWD/$3 next_env=$PWD/$4 inputs=$5

tmp=$(mktemp -d "${TMPDIR:-/tmp}/next-build.XXXXXX")
# A physical path: Node reports the config file's real path, and Turbopack
# rejects files outside its root, so the root must not go through /var -> /private/var.
tmp=$(cd "$tmp" && pwd -P)
# This path is random, and next build writes the build's absolute directories
# into a few files of `.next` (required-server-files and the standalone
# server.js), so the declared `.next` differs from build to build in those
# files (review r3 nit 1). No image carries it: tools/next-app-tree.sh moves
# that path to /app/services and fails if any is left, and the image digests
# stay the same (tools/determinism.sh). A fixed path would collide when two
# output bases build at once.
cleanup() {
  chmod -R u+w "$tmp" 2>/dev/null || true
  rm -rf "${tmp:?}"
}
trap cleanup EXIT

root=$tmp/root
while IFS= read -r input; do
  dest=$root/$input
  # rules_js declares some package directories from two targets: the same
  # path, so the same contents.
  [[ -e "$dest" || -L "$dest" ]] && continue
  mkdir -p "${dest%/*}"
  if [[ -L "$input" ]]; then
    ln -s "$(readlink "$input")" "$dest"
  elif [[ -d "$input" ]]; then
    cp -cpRP "$input" "$dest"
  else
    cp -cp "$input" "$dest"
  fi
done <"$inputs"

if ! (cd "$root/$package" && "$node" node_modules/next/dist/bin/next build) >"$tmp/next-build.log" 2>&1; then
  cat "$tmp/next-build.log" >&2
  exit 1
fi

rm -rf "$dot_next"
cp -cpRP "$root/$package/.next" "$dot_next"
cp -cp "$root/$package/next-env.d.ts" "$next_env"
