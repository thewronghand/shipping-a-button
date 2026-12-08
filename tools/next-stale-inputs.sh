#!/usr/bin/env bash
# Chapter 4 (S-05) check that next build reads only its declared inputs
# (review r2 major 1). next build runs outside the sandbox (D4), and an output
# base keeps every file earlier builds copied into bazel-out: a route deleted
# from the sources used to stay in the next build that followed.
#
# In a copy of the working tree (the files git tracks or would track, and the
# machine-local .bazelrc.user) and a new, empty output base, it builds
# api-edge's image tree, adds a route, builds, deletes the route and builds
# again. The last tree must equal the first; the middle one must have the
# route, or the check itself is broken. The working tree is not touched.
# Heavy (a fresh output base), so a command of its own like
# tools/determinism.sh and not part of infra/up.sh's gates.
# Exits 0 when the trees match, 1 when they differ, and 2 when it cannot
# check: a failed build or any other failed step, so that neither reads as a
# tree that differs (review r3 nit 2). Without a work directory it uses a
# temporary one and removes it at the end.
# Usage: tools/next-stale-inputs.sh [empty or new work directory]
set -Eeuo pipefail
trap 'exit 2' ERR

repo=$(cd "$(dirname "$0")/.." && pwd)
temporary=
if [[ $# -gt 0 ]]; then
  work=$1
  mkdir -p "$work"
  [[ -z $(ls -A "$work") ]] || { echo "next-stale-inputs.sh: $work is not empty" >&2; exit 2; }
else
  work=$(mktemp -d)
  temporary=1
fi
work=$(cd "$work" && pwd -P)
copy=$work/src
base=$work/base

cleanup() {
  if [[ -d "$base" ]]; then
    (cd "$copy" && bazel --output_base="$base" shutdown) 2>/dev/null || true
    chmod -R u+w "$base" 2>/dev/null || true
    rm -rf "${base:?}"
  fi
  rm -rf "${copy:?}"
  if [[ -n "$temporary" ]]; then rm -rf "${work:?}"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$copy"
cd "$repo"
git ls-files -z --cached --others --exclude-standard \
  | while IFS= read -r -d '' file; do if [[ -e "$file" ]]; then printf '%s\0' "$file"; fi; done \
  | tar --null -T - -cf - | tar -xf - -C "$copy"
if [[ -f .bazelrc.user ]]; then cp .bazelrc.user "$copy/"; fi
cd "$copy"

target=//services/api-edge:app_tree
route_dir=services/api-edge/app/api/zz-stale-probe.json

# No disk or remote cache: the third build must run next build again, not
# fetch the first build's outputs by the same action key.
bzl() { bazel --output_base="$base" "$@"; }
build() { bzl build --symlink_prefix=/ --disk_cache= --remote_cache= "$target"; }

# listing <file>: every entry of the built tree with its type, mode and
# content (sha256) or link target, sorted by path.
listing() {
  local tree
  tree=$(bzl info execution_root 2>/dev/null)/$(bzl cquery --output=files "$target" 2>/dev/null)
  # JavaScript, not shell: its ${...} are template literals.
  # shellcheck disable=SC2016
  node -e '
    const { createHash } = require("node:crypto");
    const fs = require("node:fs");
    const path = require("node:path");
    const root = process.argv[1];
    const lines = [];
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir).sort()) {
        const full = path.join(dir, name);
        const rel = path.relative(root, full);
        const stat = fs.lstatSync(full);
        const mode = (stat.mode & 0o7777).toString(8);
        if (stat.isSymbolicLink()) lines.push(`l ${mode} ${fs.readlinkSync(full)} ${rel}`);
        else if (stat.isDirectory()) { lines.push(`d ${mode} - ${rel}`); walk(full); }
        else lines.push(`f ${mode} ${createHash("sha256").update(fs.readFileSync(full)).digest("hex")} ${rel}`);
      }
    };
    walk(root);
    fs.writeFileSync(process.argv[2], lines.join("\n") + "\n");
  ' "$tree" "$1"
}

build
listing "$work/first.txt"

mkdir -p "$route_dir"
cat >"$route_dir/route.ts" <<'TS'
export function GET(): Response {
  return Response.json({ probe: true });
}
TS
build
listing "$work/added.txt"
if ! grep -q 'zz-stale-probe' "$work/added.txt"; then
  echo "next-stale-inputs.sh: the added route is not in the tree; the check is broken" >&2
  exit 2
fi

rm -r "$route_dir"
build
listing "$work/removed.txt"

if cmp -s "$work/first.txt" "$work/removed.txt"; then
  echo "next-stale-inputs: the tree after adding and deleting a route equals the first build ($(wc -l <"$work/first.txt" | tr -d ' ') entries)"
else
  echo "next-stale-inputs: the tree after adding and deleting a route differs from the first build:" >&2
  diff "$work/first.txt" "$work/removed.txt" >&2 || true
  exit 1
fi
