#!/usr/bin/env bash
# Chapter 4 (S-05): lays out a Next app's /app/services tree as the Chapter 3
# Dockerfile's next-app stage does, from Bazel outputs.
#
#   next-app-tree.sh OUT APP NEXT_DIR -- KERNEL_FILES... -- APP_SRC_FILES... -- PACKAGE_DIRS...
#
# OUT       the tree to write (becomes /app/services)
# APP       the workspace name (portal-next, api-edge)
# NEXT_DIR  that workspace's `.next` (next build output)
# KERNEL_FILES / APP_SRC_FILES  services/kernel and services/APP/src files,
#           given as paths that contain services/kernel/ or services/APP/src/
# PACKAGE_DIRS  rules_js package store directories (…/node_modules/<name>)
#           added at node_modules/<name>; a package of the same name that
#           standalone traced is replaced (the build host's native variants
#           are dropped by DROP below).
#
# DROP (environment, space separated): package names to remove from the
# traced standalone tree, the build host's platform-specific packages.
# DEPLOY_ROOT (environment): where OUT is deployed (/app/services).
set -euo pipefail

out=$1 app=$2 next=$3
shift 3
[ "$1" = "--" ] && shift

kernel=()
while [ "$1" != "--" ]; do kernel+=("$1"); shift; done
shift
srcs=()
while [ "$1" != "--" ]; do srcs+=("$1"); shift; done
shift
packages=("$@")

mkdir -p "$out/node_modules"

# The app directory of the standalone output: server.js (unused, as in
# Chapter 3), package.json and the server half of .next. Its node_modules
# holds only links into the pnpm-style store and is not part of the
# hoisted layout below.
cp -RL "$next/standalone/$app" "$out/$app"
chmod -R u+w "$out"
rm -rf "${out:?}/$app/node_modules"

# Standalone traces packages into rules_js's pnpm-style store
# (node_modules/.aspect_rules_js/<key>/node_modules/<name>, dependencies as
# symlinks beside it). Chapter 3's Bun install was hoisted
# (node_modules/<name>); every traced package has one version, so hoisting
# keeps resolution the same. A second version of a name fails the build
# instead of picking one. The package is named by its store key
# (<name with / as +>@<version>[_<peer hash>]), not by telling directories
# from symlinks: a sandbox presents the dependency links as directories.
store="$next/standalone/node_modules/.aspect_rules_js"
for key in "$store"/*; do
  base=${key##*/}
  case $base in
    @*) rest=${base#@}; name=@${rest%%@*} ;;
    *) name=${base%%@*} ;;
  esac
  name=${name/+//}
  if [ -e "$out/node_modules/$name" ]; then
    echo "next-app-tree: $name is traced twice" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$out/node_modules/$name")"
  cp -RL "$key/node_modules/$name" "$out/node_modules/$name"
done
chmod -R u+w "$out/node_modules"

for name in ${DROP:-}; do
  if [ ! -d "$out/node_modules/$name" ]; then
    echo "next-app-tree: $name to drop was not traced" >&2
    exit 1
  fi
  rm -rf "${out:?}/node_modules/$name"
done

for dir in "${packages[@]}"; do
  name=${dir##*/.aspect_rules_js/}
  name=${name#*/node_modules/}
  rm -rf "${out:?}/node_modules/$name"
  mkdir -p "$(dirname "$out/node_modules/$name")"
  cp -RL "$dir" "$out/node_modules/$name"
done

# Next writes the absolute directories of the build into the runtime config
# (outputFileTracingRoot, turbopack.root, appDir, repoRoot). Chapter 3 built
# in /app/services, where the image runs it; this build ran in a temporary
# directory (tools/next-build.sh), so those paths are moved to where the tree
# is deployed.
built=$(sed -n 's/.*"outputFileTracingRoot": *"\([^"]*\)".*/\1/p' "$out/$app/.next/required-server-files.json" | head -n 1)
[ -n "$built" ] || { echo "next-app-tree: no outputFileTracingRoot" >&2; exit 1; }
grep -rlF "${built%/}" "$out/$app" | while read -r file; do
  FROM=${built%/} TO=${DEPLOY_ROOT%/} perl -pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/g' "$file"
done
if grep -rqF "${built%/}" "$out"; then
  echo "next-app-tree: build path left in the tree" >&2
  exit 1
fi

# Standalone leaves out the client assets (README C-15).
cp -RL "$next/static" "$out/$app/.next/static"

# Node strips types only outside node_modules, so the kernel is a workspace
# directory with a link to it, not a traced copy.
for file in "${kernel[@]}"; do
  rel=kernel/${file#*services/kernel/}
  mkdir -p "$(dirname "$out/$rel")"
  cp "$file" "$out/$rel"
done
mkdir -p "$out/node_modules/@acme"
ln -s ../../kernel "$out/node_modules/@acme/kernel"

for file in "${srcs[@]}"; do
  rel=$app/src/${file#*services/"$app"/src/}
  mkdir -p "$(dirname "$out/$rel")"
  cp "$file" "$out/$rel"
done

chmod -R u+w,go-w "$out"
