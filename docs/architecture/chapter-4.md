# Chapter 4 — Build (S-05)

S-05 asked for a monorepo built with Bazel rather than beginner tooling, an optimised Docker layer cache, and deterministic builds. Chapter 4 accepts all of it on top of Chapter 3: Bazel 9.3.3 builds, tests and packages the whole repository, rules_oci builds the nine images without a Dockerfile, and three builds in empty output bases give the same digests for every image, the Wasm guard and its manifest. The runtime is Chapter 3's, unchanged: the same services, mesh, Knative-served API and contract, [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes) with README C-11–C-15. Chapter 4 registers one new C entry, C-16 (the layer cache read as image layers), and extends C-02 (two lockfiles) and C-06 (no install script under Bazel). `baseline/` and `golden/` are unchanged; `baseline/` has no `BUILD` file and is reached from the root package.

**Status, 2026-12-08.**

- Implementation, in five steps on `feat/chapter-4-build` from Chapter 3's merge (`fec8705`): the lockfiles and the Bazel workspace (`517654f`, `72e979d`), the Next apps, Worker bundle and Storybook (`d0c0eaf`), the Wasm guard (`f86c03f`), the images and `up.sh` (`ca8aed7`, first deployed 12:24), and determinism (`859a31e`, `52140fd`).
- Round 1 of independent review (`fec8705..52140fd`): **FAIL**, 0 blocker / 3 major / 9 minor / 4 nit. Fixed in `6cf60ae`, `d545668` and `b6e7cb0`.
- Round 2 (`fec8705..b6e7cb0`): **FAIL**, 0 blocker / 1 major / 3 minor / 3 nit. The major: `next build`, outside the sandbox, read a deleted route from the output base. Fixed in `020f7d6`.
- Round 3 (`fec8705..020f7d6`): **PASS**, 0 blocker / 0 major / 1 minor / 4 nit, fixed in `3112a02` without a further review.
- At `3112a02`: `bazel test //...` 37 test targets (110 node tests) passed; `tools/determinism.sh` 11 / 11; `tools/next-stale-inputs.sh` equal (1,978 entries); `infra/up.sh` EXIT=0; final parity **256 cases, counter +22**, EXIT=0, with `--static-dir` from the deployed portal-next image. Measurements in README §9 were taken at that commit.

Binding decisions: planning §9, the 2026-12-08 Chapter 4 rows (D1–D8 "as recommended", C-16, the determinism scope, the Next build rule and the lockfile derivation). Measured defaults: the 2026-12-08 T1 defaults spike recorded in the project's working notes (cited as T1 below). The review findings are summarised in [PDR-004](../chapters/04-build.md) §5.2.

## Workspace

| File | Holds |
|---|---|
| `.bazelversion` | `9.3.3`. Bazelisk reads it; `infra/up.sh` requires `bazel --version` to match |
| `MODULE.bazel` | Bzlmod only (Bazel 9 has no `WORKSPACE`). 7 direct modules: aspect_rules_js 3.6.1, bazel_lib 3.9.0, platforms 1.1.0, rules_nodejs 6.7.7, rules_oci 2.3.5, rules_rust 0.75.0, tar.bzl 0.10.4. Also: rules_js's lockfile translation (`services/pnpm-lock.yaml`), the Node 24.11.1 and Rust 1.96.0 toolchains, the two base images by digest, Bun 1.3.5 and shellcheck 0.12.0 for macOS arm64, the kafkajs 2.2.4 tarball, the three `.deb` files and the machine secret (below). rules_js is patched through `single_version_override` (`tools/aspect_rules_js-recursive-readdir.patch`) |
| `MODULE.bazel.lock` | 715 lines, 248 registry hashes. The 7 direct modules resolve to 36 (`bazel mod graph`): 29 transitive, among them rules for Kotlin, Swift, Apple, Android, Java and Python, protobuf, abseil-cpp and googletest, none used here |
| `.bazelrc` | `DO_NOT_TRACK=1` (rules_js brings Aspect's usage-reporting module, which honours it); rules_rust's LTO setting `manual` ([The Wasm guard](#the-wasm-guard)); failing tests print their log; `try-import .bazelrc.user` |
| `.bazelrc.user` | Machine-local settings (`--output_user_root`, a repository cache, `SAB_NEXT_BUILD_SECRET`). Ignored by git |
| `.bazelignore` | The `node_modules` directories Bun installs: rules_js links its own and requires Bun's to be ignored |

Packages: the root (`BUILD.bazel`: `//:images`, the baseline fixtures, the Wasm manifest check), `platforms/` (`linux_arm64`), `infra/envoy/`, `services/` (the shared install, typecheck, lint and the shared runtime layers), one per workspace under `services/`, and `tools/` (tests, scripts and rules: `defs.bzl`, `image.bzl`, `next_app.bzl`, `next_build_secret.bzl`).

## Build graph

```mermaid
flowchart LR
  BUNLOCK[services/bun.lock] -- "tools/pnpm-lock.sh write" --> PNPMLOCK[services/pnpm-lock.yaml]
  PNPMLOCK --> NPM["@npm: rules_js package store"]
  NPM --> TESTS["js_test per file, tsc, ESLint"]
  NPM --> NEXT[":next_build (unsandboxed)"]
  SECRET["~/.config/.../next-build-secret"] --> KEYS[":next_build_keys"]
  INPUTS[":next_build_inputs (digest)"] --> KEYS
  INPUTS --> NEXT
  KEYS --> NEXT
  NEXT --> TREE[":app_tree"]
  NPM --> RTNM["//services:runtime_node_modules_layer"]
  SRC[service sources] --> RTSRC["//services:runtime_sources_layer"]
  TREE --> NEXTIMG["portal-next, api-edge :image"]
  RTNM --> SVCIMG["six Node service :image"]
  RTSRC --> SVCIMG
  BUN["@bun_darwin_aarch64"] --> DIST["button-worker :dist"]
  DEBS["three pinned .deb"] --> WIMG["button-worker :image"]
  DIST --> WIMG
  RS[http1-guard.rs] --> WASM[":http1_guard_wasm (wasm32)"] --> YAML[":http1_guard_yaml"]
  YAML -. "diff test" .-> MESH[infra/k8s/20-mesh.yaml]
  NEXTIMG & SVCIMG & WIMG --> IMAGES["//:images"]
```

| Target | What it is |
|---|---|
| `//services:typecheck`, `//services/{portal-next,api-edge,design-system}:typecheck` | `tsc --noEmit` for the four projects `bun run typecheck` checks. The two Next apps' typechecks depend on `:next_build` (`.next/types`), so a type error there fails `next build` first |
| `//services:lint` | ESLint over the same files as `bun run lint` |
| `//<package>:test` (`node_tests`) | One `js_test` per `*.test.ts`, run as `node --test <file>` (C-02) |
| `//:baseline_fixtures` | Runs `baseline/button.pl generate` and `build` in the output tree, as the tests' pretest does in a working copy; the data's sha256 equals `golden/data.sha256` |
| `//services/{portal-next,api-edge}:next_build`, `:app_tree` | `next build`, and the `/app/services` tree Chapter 3's Dockerfile laid out ([Next builds](#next-builds)) |
| `//services/button-worker:dist` | `bun build` of the Worker, with the pinned Bun |
| `//services/design-system:storybook_static` | The Storybook static build (not deployed; the proof the `glob` override works, SECURITY.md §2.3) |
| `//infra/envoy:http1_guard_wasm`, `:http1_guard_yaml`; `//:http1_guard_yaml_test` | The Wasm guard and the manifest that embeds it ([The Wasm guard](#the-wasm-guard)) |
| `//tools:lockfiles_test`, `:kafkajs_patch_test`, `:next_build_keys_test`, `:shellcheck_test` | The cross-checks Chapter 4 added |
| `//services/<name>:image`, `:image_load`; `//:images` | The nine images, their Docker loaders, and the one list of them ([Image layers](#image-layers)) |

## Two lockfiles

rules_js reads `pnpm-lock.yaml` (or npm's or Yarn's lockfile), not `bun.lock` (T1). Bun stays the package manager (C-02), so `services/bun.lock` stays authoritative and `services/pnpm-lock.yaml` is derived from it:

```
bun.lock --(bun install --frozen-lockfile --yarn --ignore-scripts)--> yarn.lock --(pnpm import)--> pnpm-lock.yaml
```

`tools/pnpm-lock.sh write` does this in a temporary copy of the manifests, with the pnpm that `bun.lock` pins (10.34.9, a development dependency of the `services/` root, so its integrity is recorded and `bun audit` covers it). pnpm resolving the same ranges on its own chose other patch versions: 9 entries only in `bun.lock` and 10 only in its own lockfile (T1). The import keeps Bun's versions and integrity hashes.

pnpm needs settings Bun does not, in `services/pnpm-workspace.yaml`: the package list (pnpm ignores `workspaces`), `linkWorkspacePackages: true` (without it pnpm looked up `@acme/kernel` on the public registry), `patchedDependencies` for kafkajs, `onlyBuiltDependencies: []` (rules_js runs no install script, C-06), and `overrides`, generated from `services/package.json`.

`tools/pnpm-lock.sh check`, an `up.sh` gate, fails unless regenerating gives the committed `pnpm-workspace.yaml` and `pnpm-lock.yaml`, and unless `tools/lockfiles.ts compare` finds the two lockfiles resolving the same:

- **449 packages** by name, version and integrity;
- **614 dependency edges**: for each package and each workspace, the version each dependency and optional dependency resolves to (for `bun.lock`, by Node's lookup through its `node_modules` paths);
- **71 peer edges**, with four known differences pinned with their reasons in `KNOWN_PEER_DIFFERENCES`; a new difference, or a listed one that disappears, fails. `debug@3.2.7` and `debug@4.4.3` find the optional peer `supports-color@7.2.0` only in Bun's hoisted layout (pnpm links an optional peer only when a parent provides it). `@napi-rs/wasm-runtime@1.2.7` is linked by pnpm to the `@emnapi/core` and `@emnapi/runtime@1.11.0` nested under `@oxc-resolver/binding-wasm32-wasi`, while Bun finds the root's 1.9.2; both belong to a wasm32-only optional package that neither the host nor any image installs;
- the **overrides** in `package.json`, `bun.lock`, `pnpm-workspace.yaml` and `pnpm-lock.yaml`.

`bun install` on the host still runs `services/kernel/src/patch-kafkajs.ts`; rules_js applies `services/patches/kafkajs@2.2.4.patch`. `//tools:kafkajs_patch_test` applies the script to the published file (fetched by Bazel with the integrity both lockfiles record) and requires the bytes rules_js produced.

Bun had hidden one dependency: the design system used `@webgpu/types` through a triple-slash reference that only Bun's hoisting resolved for the Next builds that type-check it. Its `package.json` already listed the package; it is now also in the design system targets' `deps` in its `BUILD.bazel`, which is what pnpm's layout needs.

## Next builds

`next build` (Turbopack, as in Chapter 3) runs in a custom rule, `_next_build` in `tools/next_app.bzl`, and **is the only action without Bazel's sandbox** (`execution_requirements = {"no-sandbox": "1"}`, D4). Turbopack fails inside the sandbox ("Invalid symlink: the symlink target leaves the filesystem root"), because rules_js's `node_modules` links point outside it. webpack builds sandboxed, but left 31 files differing between builds (T1) and is not the bundler Chapter 3 shipped.

**A directory of declared inputs.** Outside the sandbox, `next build` ran in the execroot, where the output base keeps every file earlier builds copied into `bazel-out`; Next discovers routes and modules by reading directories, so a route deleted from the sources stayed in the next image (review round 2). `tools/next-build.sh` now builds in a new `mktemp -d` directory (its physical path, so Turbopack's root check does not trip on `/var` → `/private/var`) holding only the action's declared inputs, at their execroot paths: files copied as APFS clones (`cp -c`), rules_js package directories copied whole, `node_modules` links made again with the same relative targets. The inputs are what `js_run_binary` would gather (`copy_to_bin` and `js_info_files`), passed in a parameter file with directories and links as themselves. Then `.next` and `next-env.d.ts` are copied to the declared outputs and the directory is removed. The package layout, and with it Turbopack's chunk names, stayed byte for byte the same. The action can still read absolute paths outside its inputs (the home directory, `/usr`); what it no longer sees is the output base.

`tools/next-stale-inputs.sh` checks it: in a copy of the working tree and a new output base, it builds api-edge's `:app_tree`, adds a route, builds, deletes the route, builds again, and requires the last tree to equal the first (exit 0) and the middle one to contain the route. Exit 1 means a deleted route survived; exit 2, that it could not check. At `3112a02`: 1,978 entries equal, 78 s. On the code before the fix it exits 1.

The random path of that directory is written into a few files of the intermediate `.next` (`required-server-files` and the standalone `server.js`), as the execroot path was before. No image carries it (see the image tree below).

**Pinning Next's random values.** `next build` runs with `NODE_OPTIONS=--import=…/tools/next-build-pins.ts`, a preload that only the build sees, and `NEXT_TELEMETRY_DISABLED=1`. From the input digest and the keys file it pins:

1. **The build ID**, through Next's `generateBuildId`, which both `next.config.ts` files set to `process.env.ACME_NEXT_BUILD_ID ?? null` (a `bun run build` outside Bazel gets Next's random default). Derived from the input digest alone; it is public anyway, in every page.
2. **The server actions encryption key**, through `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`. Neither app has a server action.
3. **The preview (draft mode) ID, signing key and encryption key.** Next has no setting for them; it reuses an unexpired `.next/cache/.previewinfo`, which the preload writes first with `expireAt: Number.MAX_SAFE_INTEGER`. This relies on a Next-internal file.
4. **`Math.random`**, replaced in the build process (and the workers that inherit `NODE_OPTIONS`) by a seeded mulberry32 generator. Next names the parameter placeholders of a prerendered fallback shell `%%drp:<param>:<random hex>%%`, written into portal-next's `[mid]` and `[mid]/[period]` segment files. The deployed server still draws its own at run time.

**The input digest** (`:next_build_inputs`, `tools/next-build-inputs.sh`) is a sha256 over the build's source files (the app, `next.config.ts`, `package.json`, `tsconfig.json`, the kernel and design system sources), `services/pnpm-lock.yaml`, `MODULE.bazel`, `tools/next_app.bzl`, `tools/next-build.sh`, `tools/next-build-pins.ts`, the digest script itself and the Node binary that runs the build. So **any change to `pnpm-lock.yaml` or `MODULE.bazel` gives both apps a new build ID and new keys**, and both images new digests. rules_js's patch is not included (it changes `js_binary`'s launcher, which this action does not use).

**The keys** (`:next_build_keys`, `tools/next-build-keys.ts`, a sandboxed action) are HMAC-SHA256 of `"<purpose>:<input digest>"` keyed by the build machine's secret, read as a declared input from the repository `@next_build_secret` (`tools/next_build_secret.bzl`):

- The secret is 32 random bytes in hex at `$XDG_CONFIG_HOME/shipping-a-button/next-build-secret`, by default `~/.config/shipping-a-button/next-build-secret`, outside the repository and every output base. The first fetch writes it (mode 0600, through a temporary file linked into place so two builds cannot both write one) and prints its path and a reminder to back it up.
- `--repo_env=SAB_NEXT_BUILD_SECRET=<absolute path>` uses a kept copy instead. A relative path, a path that does not exist, or a file that gives group or others any permission (read, write or execute) fails the fetch.
- The repository only links to the file, and Bazel watches it: a new secret re-runs the key derivation and both Next builds.
- The secret is never copied into `bazel-out`; the keys file is, and the keys end up in the image's manifests, where Next puts them. `//tools:next_build_keys_test` checks that the keys in both builds are the keys file's, differ from a derivation without the secret, and that the build ID is the public one.

Before review round 1 the keys came from the input digest alone and could be computed from the repository; [SECURITY.md](../../SECURITY.md) §2.7 states what the keys protect.

**The image tree** (`:app_tree`, `tools/next-app-tree.sh`) lays out `/app/services` as Chapter 3's `next-app` stage did: Next's standalone output with its pnpm-style package store flattened into a hoisted `node_modules` (two versions of one name fail the build), `.next/static`, the kernel as a workspace directory linked from `node_modules/@acme/kernel`, the front server's sources and the packages the image needs beyond Next's trace (kafkajs). Two Chapter 3 conditions no longer hold:

- **Next runs on the macOS host**, so its trace includes `@img/sharp-darwin-arm64` and `@img/sharp-libvips-darwin-arm64`. The tree drops them and adds the four linux arm64 packages (glibc and musl, `sharp` and `libvips`) from the rules_js store, as Chapter 3's Bun install inside the image had. A build for a linux target was tried while the Next builds were written, and fails: Next looks for its SWC compiler next to the target's `next` package. The packages' store labels include their versions, so a lockfile change that moves them fails the build until `tools/defs.bzl` is updated.
- **The build directory is not `/app/services`.** `outputFileTracingRoot`, `turbopack.root`, `appDir` and `repoRoot` in `required-server-files` and `server.js` carry the build's directory; the tree replaces it with `/app/services` and fails if any copy remains. `repoRoot` needed `services/package.json` (the file with `workspaces`) as an input to come out as Chapter 3's `/app/services`.

Against Chapter 3's images, the trees have the same routes, prerendered routes, manifests and `.next/static` count, and the same packages in `node_modules`: the 13 that `next build` traces on the macOS host (as Chapter 3's local build on the host traced), with the two darwin `sharp` packages swapped for the four linux ones, plus kafkajs and the kernel link. The differences are listed in [What changed in the images](#what-changed-in-the-images).

## The Worker

- **The bundle** (`:dist`) is `bun build`, as in Chapters 2 and 3, with Bun 1.3.5 for macOS arm64 fetched by Bazel by sha256 (`@bun_darwin_aarch64`). Bun records the real path of a symlinked input in a comment, and Bazel's inputs are symlinks into the execroot, so the genrule copies the sources into a temporary directory first. `worker.js` and `probes.js` equal Chapter 3's byte for byte.
- **workerd** comes from the locked `@cloudflare/workerd-linux-arm64` package in the rules_js store. rules_js fetches every platform's optional package; the image takes the linux arm64 one by label. Its sha256 equals the binary in Chapter 3's image. Its `postinstall` does not run (`onlyBuiltDependencies: []`); the binary is all the image uses.

*Chapter 5: the TypeScript Worker, its Bun bundle and Bazel's Bun download (`@bun_darwin_aarch64`) are gone. rules_rust and wasm-bindgen build the Rust Worker; workerd still comes from the locked npm package. See [The Worker](chapter-5.md#the-worker).*

## Debian packages without apt

The Worker image adds `ca-certificates` 20250419~deb12u2 and `libssl3` and `openssl` 3.0.22-1~deb12u2, the `bookworm-security` versions Chapter 3 installed with apt, to `debian:bookworm-slim`. A hermetic build cannot run apt, and rules_distroless 0.9.4 could not resolve the pinned `openssl` (T1; cause not found). Instead:

- `http_file` fetches each `.deb` from `snapshot.debian.org/archive/debian-security/20261204T000000Z` by its sha256 from that snapshot's package index. The snapshot keeps superseded security versions, which Chapter 3's Dockerfile could not rely on the live archive for.
- The `deb` operation of `tools/image-layer.sh` unpacks each `data.tar.xz` with bsdtar into the packages layer, applying the base image's dpkg `path-exclude` rules (documentation and manual pages, 306 files) and leaving out directories the base already has (dpkg does not change an existing directory's mode; without this, four `man` directories went from 0775 to 0755).
- The system layer holds what the maintainer scripts and `useradd` would have written: `tools/ca-certificates.ts` writes the certificate bundle, its configuration and the `.pem` and subject-hash links (one certificate name with accented letters is normalised to NFC; macOS reads it decomposed); the `worker` account is appended to the base's `passwd`, `group`, `shadow` and `gshadow`; and `tools/dpkg-status.ts` adds the three packages to the base's `/var/lib/dpkg/status` in dpkg's field order. All of it equals Chapter 3's files byte for byte.

What dpkg would also have written is absent: `/var/lib/dpkg/info/*`, triggers, apt's and dpkg's logs, and `libssl3`'s entry in `/etc/ld.so.cache` (`openssl version` runs; the library is on a default path). [SECURITY.md](../../SECURITY.md) §2.6 has what that means for package tools.

## Storybook

`//services/design-system:storybook_static` builds in the sandbox. Storybook imports its framework package from its own location, so `@storybook/nextjs-vite` is publicly hoisted in rules_js (pnpm's `public-hoist-pattern`). Storybook also wrote a `project.json` with the build time and, read from the user's home directory, a "user since" date: `.storybook/main.ts` sets `core: { disableTelemetry: true, disableProjectJson: true }`, which also applies to `bun run storybook:build`, and the action runs with `HOME` set to its own working directory. `index.json` records each component's path relative to the output base's root (a sandboxed path followed to its real location); it is the same in every output base and is not deployed.

## The Wasm guard

`infra/envoy/http1-guard.rs`, Chapter 1's Envoy network filter, is built by rules_rust (`rust_shared_library`, Rust 1.96.0 downloaded by Bazel, the same compiler commit as before) with the same `rustc` flags `tools/build-http1-guard.ts` used, for a `wasm32` platform through `platform_transition_filegroup`. The library is marked wasm32-only, so `bazel build //...` does not try to link it for the host. rules_rust adds `-Cembed-bitcode=no` unless LTO is set through its own flag, and rustc rejects that next to `-Clto=yes`; `.bazelrc` sets `--@rules_rust//rust/settings:lto=manual`, which leaves LTO to the target's flags. That global flag makes Bazel fetch rules_rust's sources even for an image-only build.

`//infra/envoy:http1_guard_yaml` (`tools/http1-guard-yaml.ts`) writes a copy of `infra/k8s/20-mesh.yaml` with the base64 payload replaced. `//:http1_guard_yaml_test`, part of `bazel test //...`, fails when the committed manifest differs; `bazel run //:http1_guard_yaml` rewrites it. `tools/build-http1-guard.ts` is deleted.

The Wasm is 21,527 bytes, as before, but 223 of them differ: sha256 `78e1b1669fcba1a23a9701d2f90482064388c9a90f164e997b6708fb0ad1a4fa` instead of Chapter 1's `579e517a…`. The binary records its source path, and rules_rust passes it as `infra/envoy/http1-guard.rs` where the old script's remapping produced `./infra/envoy/http1-guard.rs`; the local compiler given the relative path produces Bazel's bytes exactly. The committed manifest was regenerated, and `tools/http1-guard.test.ts` passes on the new bytes.

## Image layers

`tools/image.bzl` defines `image_layer` and the image macros; `tools/image-layer.sh` writes each layer. A layer is staged in a directory and written through a bsdtar mtree: entries sorted by path, owner 0:0, mtime 2000-01-01, directories 0755 and files 0644 unless an `attr` operation sets otherwise (Bazel's outputs are all read-only executables, so the mode cannot be read from them). It is then compressed with the gzip mode of the zstd that bazel_lib pins, at level 6, with no file name and mtime 0 in the header; the header's operating-system byte (0x13) is that of the zlib the pinned zstd links. rules_oci (`oci_image`) stacks the layers on the pinned base and `oci_load` loads the result into Docker as `acme/<name>:chapter-4`.

| Image | Base | Layers above it (gzip size at `3112a02`) |
|---|---|---|
| ingest, hierarchy, settlement, button, counter, interactions | `node:24.11.1-slim` (`48abc13a…`, linux/arm64/v8) | `node_modules` of the runtime packages (2.2 MB), one layer shared by all six; the services' sources (93 KB), shared by all six; ingest adds its generated data at `/app/data` (1.3 MB) |
| portal-next, api-edge | `node:24.11.1-slim` | the standalone `node_modules` (19.3 MB), the same layer in both; the app (`.next`, the kernel, the front server), 401 KB in portal-next and 437 KB in api-edge |
| button-worker | `debian:bookworm-slim` (`e67eeead…`, linux/arm64/v8) | the Debian packages (2.6 MB); the system files (accounts, certificates, dpkg status; 164 KB); workerd (49.8 MB); the app (1.3 KB) |

Dependencies and the application's own files are separate layers, so a change to a service's source rebuilds only the shared source layer, and the six Node service images share it. A change to the patched kafkajs rebuilds both `node_modules` layers and, because the Next input digest covers `pnpm-lock.yaml`, both Next app layers. README §9 has the measurements (C-16). Shared layers are content-addressed, so a node already holding one would not need it again; `infra/up.sh` does not use that ([Deployment flow](#deployment-flow)).

The first Bazel layers were uncompressed (rules_oci accepts plain tar). That shrank what a change rebuilt but raised what `up.sh` sends into kind from Chapter 3's 771.1 MB to 1,028.5 MB; review round 1 asked for compression. bsdtar in tar.bzl is built without zlib, hence the zstd toolchain.

*Chapter 5: ten images. The six Node service images and their two shared layers are gone; each Rust service image is the Debian base and one binary. See [Image layers](chapter-5.md#image-layers).*

## Determinism

`tools/determinism.sh [work directory]` builds the nine images, `//infra/envoy:http1_guard_wasm` and `:http1_guard_yaml` three times, each in a new, empty `--output_base`, with `--disk_cache=` and `--remote_cache=`, and compares the image manifest digests and the files' sha256:

- runs 1 and 2 build only these targets;
- run 3 runs `bazel test //...` first and then the build, `up.sh`'s order, which checks that the bring-up's order gives the same artifacts.

It exits 0 when all 11 agree in both comparisons, 1 when any differs (after `tools/determinism-diff.ts` lists the first differing entries of the differing layers, or reports a difference only in the tar framing or compression), and 2 when it cannot start. A build or test that fails stops it with Bazel's own exit code (1 for a build error, 3 for a failing test), so an exit 1 means a difference only if the comparison lines (`determinism: run 1 vs run 2: …`) were printed. Every run keeps the repository cache (downloads, pinned by hash) and Bazel 9's repo contents cache (the extracted external repositories, which each output base links to), so no run is a build from nothing; `--repo_contents_cache=` would add about 3 GB of disk per output base. At `3112a02`: 11 / 11 in both comparisons, 49, 49 and 167 s. Seeding `Math.random` from the clock instead turned it red, 10 / 11, naming portal-next's two fallback segment files.

The progression: Chapter 3's Dockerfile, built twice with the cache pruned, 0 / 9 (T1); Bazel's images before Next's values were pinned, 7 / 9; after, 11 / 11 in every run since.

**Scope: one build machine and its secret** (D3). Not measured across machines. What would differ elsewhere: the Next keys (another secret), api-edge's `server.js`, which records the building machine's core count in `experimental.cpus` (Next writes it; nothing reads it at run time), the gzip header's operating-system byte if the compressor were built differently, and the `sharp` binaries Next traces on the host.

*Chapter 5: the check compares 13 artifacts (the ten images, the guard, its manifest and the Worker's Wasm) and requires `//:images` to name ten images; `tools/rust-determinism.sh` covers the Rust native code. See [Determinism](chapter-5.md#determinism).*

## Build host

The images are linux arm64, and they build on **macOS arm64 only**:

- Bazel runs the darwin arm64 builds of Bun (the Worker bundle) and shellcheck;
- `next build` runs on the host, and the image tree swaps the host's `sharp` binaries by their darwin arm64 names;
- `next build` runs without a sandbox, which here means the macOS host's file system.

`tools/defs.bzl`'s `MACOS_ARM64` constraint (`@platforms//os:macos`, `@platforms//cpu:aarch64`) is the `exec_compatible_with` of `:dist`, both `:next_build` targets and `//tools:shellcheck_test`, so on another host they find no execution platform: `bazel test //...` stops during analysis instead of running a wrong binary. `infra/up.sh` checks `uname -sm` for `Darwin arm64` before anything else. Chapter 3 built every image inside Docker and checked no host, so any arm64 host with Docker, a Linux one included, could build them; on such a Linux host Chapter 4 stops at that check. The shell scripts assume `shasum`, `perl` and bash; `tools/image-layer.sh` reads modes with Perl's `lstat` rather than BSD `stat`.

*Chapter 5: Bazel no longer runs Bun. It runs zig's compiler driver, CPython 3.11 and the crates' build scripts on the host, and the desktop client is a macOS arm64 app. See [Build host](chapter-5.md#build-host).*

## Deployment flow

`./infra/up.sh`, in order, stopping on the first failure:

1. Tool checks: the tools on `PATH`, Node 24, Bun 1.3.5, Bazel matching `.bazelversion`, `uname -sm` = `Darwin arm64`, istioctl 1.31.2.
2. `perl baseline/button.pl generate`, and the data checked against `golden/data.sha256`.
3. In `services/`: `bun install --frozen-lockfile`, `../tools/pnpm-lock.sh check`, `bun audit`.
4. `bazel test //...`: 37 test targets. A mutation of one character in the committed Wasm payload stops the bring-up here, before the cluster.
5. The kind cluster, Istio and Knative, as in Chapter 3, and the third-party images pulled by digest.
6. `bazel build //:images`; then for each label in `bazel query 'labels(srcs, //:images)'` (nine, checked), `bazel run <label>_load` into Docker as `acme/<name>:chapter-4`, and `docker save | ctr images import` into the kind node.
7. The manifests: image tags `chapter-4`, and the Knative revision `api-edge-r4` (Knative needs a new revision name for a new template; the name is fixed because the ingress routes to it).
8. `Chapter 4 ready`.

The final run at `3112a02` took 280 s over the running cluster. Step 6 sends all nine images, about 767 MB, from the host to Docker and again from Docker to kind, whatever changed: the layer cache shortens the build, not the load. Chapter 3 built the images inside Docker and sent each once, from Docker to kind; building on the host added the first transfer. Each reload of a changed image leaves its previous version untagged in Docker.

*Chapter 5: ten images, tag `chapter-5`, revision `api-edge-r5`, and a transition policy for counter's data port during the rollout. See [Deployment flow](chapter-5.md#deployment-flow).*

## What changed in the images

Compared with Chapter 3's images file by file (type, mode, owner, content or link target; image configuration). Each is described with its condition in [PDR-004 §5.4](../chapters/04-build.md#54-what-changed-in-the-images); in short:

- every file in the layers Bazel writes is dated 2000-01-01; owners are Chapter 3's;
- `node_modules` files are 0644 where Bun had written 0666 (2,948 in each Node service image, 1,411 in each Next image), and some Next files 0664 → 0644; `/app/services/Dockerfile` is gone;
- the Next images' build ID and keys are fixed for the same inputs and secret, and change with `pnpm-lock.yaml` or `MODULE.bazel`; some Turbopack chunk names carry `.aspect_rules_js`; four license and readme files from the linux `sharp` packages are added; api-edge's `server.js` records `experimental.cpus` 9 instead of 5;
- button-worker has a dpkg `status` file equal to Chapter 3's but no `info/*` files, triggers or logs, no `libssl3` in `ld.so.cache`, and workerd 0755 instead of 0777;
- the image configurations (user, working directory, environment, command, entry point, ports) are the same; only Docker's own `ArgsEscaped` field is absent.

## Run and verify

README §11, Chapter 4, has the commands. In brief:

```sh
cd services && bun install --frozen-lockfile && ../tools/pnpm-lock.sh check && bun audit && cd ..
bazel test //...
tools/determinism.sh                 # exit 0: 11 / 11 (heavy; not an up.sh gate)
tools/next-stale-inputs.sh           # exit 0: a deleted route does not survive (not an up.sh gate)
./infra/up.sh
```

Parity is invoked as in Chapter 3, with the `chapter-4` image (README §11). Right after `up.sh` on a loaded machine, the first `/api/` request can be a cold start longer than parity's 15 s fetch timeout: the final run's first attempt failed that way (the pod's first readiness probe answered 500 and the next came 10 s later). Run it again once `/api/` answers. To check the scale to zero before a cold run:

```sh
kubectl --context kind-shipping-a-button -n acme get pods -l serving.knative.dev/revision=api-edge-r4   # no pods 90–95 s after the last /api/ request
```

## Not satisfied literally / open items

1. **The Docker layer cache does not exist** (C-16). The advice is read as image layers built by Bazel.
2. **Determinism is one machine's, with its secret** (D3). Not measured across machines; see [Determinism](#determinism).
3. **No determinism run starts from nothing.** The repository cache and the repo contents cache are kept.
4. **`next build` is unsandboxed.** It builds in a directory of its declared inputs, so it no longer sees the output base, but it can still read the rest of the host's file system.
5. **The determinism and stale-input checks are manual.** Neither is an `up.sh` gate.
6. **The preview keys are pinned through a Next-internal cache file**, and `Math.random` is seeded for the whole build process.
7. **`up.sh` sends all nine images twice on every run**, about 767 MB, and leaves replaced images untagged in Docker.
8. **The build host is macOS arm64 only.**
9. **The Worker image's packages have no dpkg file lists.**
10. **The module graph resolves rules for languages the repository does not use** (29 transitive modules), and an image-only build fetches rules_rust because of a global flag.
11. **Revision objects `api-edge-r1` to `api-edge-r3` remain** and serve no traffic.
