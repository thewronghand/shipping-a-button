#!/usr/bin/env bash
# Chapter 4 (S-05 x C-02): Bun stays the package manager and services/bun.lock
# stays authoritative, but rules_js reads only pnpm-lock.yaml. This derives
# services/pnpm-lock.yaml from bun.lock mechanically, so both lockfiles pin the
# same versions and integrity hashes:
#
#   bun.lock --(bun install --yarn)--> yarn.lock --(pnpm import)--> pnpm-lock.yaml
#
# Resolving with pnpm on its own picks newer patch versions than bun.lock; the
# import path keeps every version Bun chose. pnpm-only settings (workspace
# linking, the kafkajs patch, no lifecycle scripts) live in
# services/pnpm-workspace.yaml; its overrides are generated from
# services/package.json, their one source. pnpm itself is the version
# services/package.json pins, installed from bun.lock with its integrity.
#
#   tools/pnpm-lock.sh write   regenerate services/pnpm-workspace.yaml's
#                              overrides and services/pnpm-lock.yaml
#   tools/pnpm-lock.sh check   fail unless both are what write would produce
#                              and the two lockfiles resolve the same packages
#                              (tools/lockfiles.ts)
set -Eeuo pipefail

mode=${1:-}
if [[ "$mode" != write && "$mode" != check ]]; then
  echo "usage: tools/pnpm-lock.sh write|check" >&2
  exit 2
fi

tools=$(cd "$(dirname "$0")" && pwd)
services=$(cd "$tools/../services" && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/pnpm-lock.XXXXXX")
trap 'rm -rf "${tmp:?}"' EXIT
work=$tmp/work
mkdir "$work"

# Copy only what both resolvers read: manifests, lockfile, pnpm settings, patches.
cp "$services/package.json" "$services/bun.lock" "$work/"
node "$tools/lockfiles.ts" workspace "$services" > "$work/pnpm-workspace.yaml"
cp -R "$services/patches" "$work/patches"
while IFS= read -r workspace; do
  mkdir -p "$work/$workspace"
  cp "$services/$workspace/package.json" "$work/$workspace/package.json"
done < <(sed -n 's/^  - //p' "$services/pnpm-workspace.yaml")

# bun writes yarn.lock only alongside a real install. Scripts stay off, as in
# every install of this repository (C-06).
(cd "$work" && bun install --frozen-lockfile --yarn --ignore-scripts > install.log 2>&1) || { cat "$work/install.log" >&2; exit 1; }
# The pnpm that install fetched (its version and integrity are in bun.lock),
# moved out before node_modules goes.
pnpm_version=$(node -p 'require(process.argv[1]).devDependencies.pnpm' "$services/package.json")
mv "$work/node_modules/pnpm" "$tmp/pnpm"
[[ $(node "$tmp/pnpm/bin/pnpm.cjs" --version) == "$pnpm_version" ]] || { echo "pnpm-lock.sh: installed pnpm is not $pnpm_version" >&2; exit 1; }
rm -rf "${work:?}/node_modules" "$work"/*/node_modules
(cd "$work" && node "$tmp/pnpm/bin/pnpm.cjs" import > import.log 2>&1) || { cat "$work/import.log" >&2; exit 1; }
node "$tools/lockfiles.ts" compare "$work"

if [[ "$mode" == write ]]; then
  cp "$work/pnpm-workspace.yaml" "$services/pnpm-workspace.yaml"
  cp "$work/pnpm-lock.yaml" "$services/pnpm-lock.yaml"
  echo "wrote services/pnpm-workspace.yaml and services/pnpm-lock.yaml (pnpm $pnpm_version)"
  exit 0
fi
status=0
for file in pnpm-workspace.yaml pnpm-lock.yaml; do
  if ! diff -u "$services/$file" "$work/$file"; then
    echo "services/$file is not what tools/pnpm-lock.sh write derives: run it" >&2
    status=1
  fi
done
node "$tools/lockfiles.ts" compare "$services" || status=1
[[ $status == 0 ]] && echo "services/pnpm-lock.yaml matches services/bun.lock"
exit "$status"
