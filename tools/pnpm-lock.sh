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
# linking, the glob override, the kafkajs patch, no lifecycle scripts) live in
# services/pnpm-workspace.yaml.
#
#   tools/pnpm-lock.sh write   regenerate services/pnpm-lock.yaml
#   tools/pnpm-lock.sh check   derive again and fail if it differs from the committed file
set -Eeuo pipefail

pnpm_version=10.33.0
mode=${1:-}
if [[ "$mode" != write && "$mode" != check ]]; then
  echo "usage: tools/pnpm-lock.sh write|check" >&2
  exit 2
fi

services=$(cd "$(dirname "$0")/../services" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/pnpm-lock.XXXXXX")
trap 'rm -rf "$work"' EXIT

# Copy only what both resolvers read: manifests, lockfile, pnpm settings, patches.
cp "$services/package.json" "$services/bun.lock" "$services/pnpm-workspace.yaml" "$work/"
cp -R "$services/patches" "$work/patches"
while IFS= read -r workspace; do
  mkdir -p "$work/$workspace"
  cp "$services/$workspace/package.json" "$work/$workspace/package.json"
done < <(sed -n 's/^  - //p' "$services/pnpm-workspace.yaml")

# bun writes yarn.lock only alongside a real install. Scripts stay off, as in
# every install of this repository (C-06).
(cd "$work" && bun install --frozen-lockfile --yarn --ignore-scripts > install.log 2>&1) || { cat "$work/install.log" >&2; exit 1; }
rm -rf "$work/node_modules" "$work"/*/node_modules
(cd "$work" && bun x "pnpm@$pnpm_version" import > import.log 2>&1) || { cat "$work/import.log" >&2; exit 1; }

if [[ "$mode" == write ]]; then
  cp "$work/pnpm-lock.yaml" "$services/pnpm-lock.yaml"
  echo "wrote services/pnpm-lock.yaml (pnpm $pnpm_version)"
  exit 0
fi
if ! diff -u "$services/pnpm-lock.yaml" "$work/pnpm-lock.yaml"; then
  echo "services/pnpm-lock.yaml is not derived from services/bun.lock: run tools/pnpm-lock.sh write" >&2
  exit 1
fi
echo "services/pnpm-lock.yaml matches services/bun.lock"
