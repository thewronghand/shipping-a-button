# PDR-004 — Chapter 4: Build

> Post-Delivery Review. *Dashboards deserve deterministic builds too.*

| Document control | |
|---|---|
| Document ID | `SAB-PDR-004` |
| Chapter | 4 — Build |
| Sponsoring stakeholder | S-05 (Build) |
| Status | Delivered |
| Review rounds | 3 independent reviews over 1 implementation round and 3 review-fix passes (FAIL, FAIL, PASS) |
| Parity | 256 cases, counter +22, unchanged from Chapter 3; 11 client assets equal to the deployed build's file list |
| Supersedes | A Dockerfile, a script that called `rustc`, and nine images no two builds agreed on |

---

## 1. Mandate

S-05 recommended a monorepo built not with beginner tooling but with Bazel, an optimised Docker layer cache, and deterministic builds, because dashboards deserve them too.

Chapter 4 accepts all of it (P-1) on top of Chapter 3. It changes how everything is built, tested and packaged, and nothing the dashboard does: no figure, statement byte or press changes (P-3, P-5). The runtime is Chapter 3's: the same nine services, the same mesh and the same Knative-served API.

## 2. What was accepted

| Advice | Delivered as |
|---|---|
| Monorepo with Bazel (S-05) | Bazel 9.3.3 (Bzlmod only) builds, tests and packages the whole repository: the TypeScript services, both Next.js apps, the Worker bundle, the design system's Storybook, the Rust Wasm guard and all nine container images. `bazel test //...` runs every test, typecheck, the lint gate and new cross-checks. Bun stays the package manager; rules_js reads a `pnpm-lock.yaml` derived from `bun.lock` (C-02) |
| Optimise the Docker layer cache (S-05) | There is no Dockerfile: rules_oci builds the images. The advice is read at the level of image layers, base / dependencies / application, and measured as the layers and bytes a one-line change rebuilds (C-16) |
| Deterministic builds (S-05) | Three builds in new, empty output bases give the same digests for all nine images, the Wasm guard and its manifest (11 / 11), checked by `tools/determinism.sh`. Chapter 3's Dockerfile, built twice the same way, gave 0 / 9. The scope is one build machine and its secret (D3) |

The full design is in the [architecture record](../architecture/chapter-4.md).

## 3. Decisions and how they turned out

The decisions below were proposed in the chapter's kickoff plan and approved by the project owner on 2026-12-08, as recommended. Where the build or a review changed one, the change is stated.

| # | Decision | Outcome |
|---|---|---|
| D1 | Bazel builds the images and the Dockerfile is deleted; the layer cache is read as Bazel's image layers and registered as C-16. The alternatives were a Dockerfile around Bazel's outputs (the images would sit outside the graph the determinism check covers) and both build paths side by side (nine images maintained twice) | As planned, with rules_oci 2.3.5 (whose README calls it stable in maintenance mode). `services/Dockerfile` and `.dockerignore` are gone. A source line now rebuilds 1 layer of 93 KB instead of 20 layers of 43.1 MB, but `infra/up.sh` still sends all nine images to the cluster on every run (§6.3) |
| D2 | Two lockfiles: `bun.lock` authoritative, `pnpm-lock.yaml` for rules_js, and a gate that they agree | The method changed after the defaults spike. pnpm resolving the same `package.json` on its own differed from `bun.lock` in 19 entries, so the pnpm lockfile is derived instead: `bun install --yarn`, then `pnpm import`. The gate grew in review: first a regeneration check, then a direct comparison of packages, dependency edges and overrides (round 1), then peer edges with four known differences (round 2) |
| D3 | Determinism means: the same commit on the same machine, built twice in emptied output bases, gives the same digest for all nine images, the Wasm guard and the generated YAML. Measure Chapter 3's Dockerfile the same way first. No second machine (that would need money, P-2) | Chapter 3: 0 / 9. Chapter 4: 11 / 11. Round 1 found that the pinned Next keys could be computed from the public repository, so they are now keyed by a secret on the build machine, and **the scope became the same machine with the same secret**. Every run keeps Bazel's repository cache and repo contents cache, so none is a build from nothing |
| D4 | Build the Next apps inside Bazel; if Next cannot run in the sandbox, take only that action out of it and record the result | Turbopack, Next 16's default bundler, refuses the sandbox; webpack runs in it but left 31 files that differ between builds and is not the bundler Chapter 3 shipped. Turbopack was kept and `next build` is **the one action without a sandbox**. Round 2 found that it read files earlier builds had left in the output base, so it is now a custom rule (`_next_build`) that builds in a new directory holding only its declared inputs. It runs on the macOS host, and the host's `sharp` binaries are swapped for linux arm64 ones in the image |
| D5 | Move tests and gates into Bazel; leave only `bun audit` outside, since an audit reads the network | `bun install --frozen-lockfile` and the lockfile check also stay outside (both read the network). Round 1 found that `up.sh` gated Bun's graph but deployed Bazel's, so `up.sh` now runs `bazel test //...` and dropped Chapter 3's four Bun gates it covers |
| D6 | The Rust Wasm guard with rules_rust (wasm32) and a generated YAML; retire `tools/build-http1-guard.ts` | As planned. The bytes are not Chapter 3's: rules_rust passes the source path relatively, and the path string inside the binary changes 223 of 21,527 bytes. The committed manifest was regenerated, and `bazel test` now fails if it differs from what the source builds |
| D7 | Implementation by Claude Opus subagents; an independent reviewer until PASS | Three reviews: FAIL, FAIL, PASS (§5.2) |
| D8 | Do not re-run the 1,000-user step; the runtime path does not change. Re-measure CSV latency | Not re-run. CSV latency was measured three times because of host load (README §9, ²⁹) |

## 4. How it was verified

- **Defaults first**, as in Chapters 2 and 3: before any build was written, a spike measured whether Bazel 9 resolved the rule sets together, whether pnpm could reproduce `bun.lock`, whether Next built in the sandbox, how workerd and `sharp` crossed from a macOS host to linux images, how the Debian packages could be fetched without apt, and how deterministic Chapter 3's Dockerfile was.
- **Against Chapter 3's images.** Each Bazel image was unpacked and compared with the Chapter 3 image file by file (type, mode, owner, content or link target, timestamps aside). Every difference is listed in §5.4.
- **Determinism**: `tools/determinism.sh`, three builds in empty output bases, the third after `bazel test //...` as `up.sh` runs it. A mutation (seeding `Math.random` from the clock) turned it red, 10 / 11, naming the two portal-next files that changed.
- **Stale inputs**: `tools/next-stale-inputs.sh` adds a route, builds, deletes it and builds again; red on the code before the round 2 fix, green after.
- **Parity**: the final run, against a deployment of `3112a02` with the parity tools at that commit: **256 cases, counter +22**, EXIT=0, with `--static-dir` from the deployed portal-next image. A first attempt failed on a cold `/api/` start (§5.3). It passed again after the cold-start control.
- Three independent reviews, each by a fresh reviewer that had not written the code; rounds 2 and 3 were given the previous round's findings to verify.

## 5. Findings

### 5.1 Found before any build was written

| Default | Consequence |
|---|---|
| Chapter 3's Dockerfile, built twice with the build cache pruned: **0 / 9** images the same, and not one layer the Dockerfile wrote the same | Every file's timestamp differed. Contents differed only in the two Next images (a random build ID, a server actions key, preview keys and a `Math.random` token) and in the Worker image (apt's and dpkg's logs and ldconfig's cache) |
| rules_js reads pnpm's lockfile (or npm's, or Yarn's), not Bun's | Two lockfiles (D2) |
| pnpm cannot take the workspaces as Bun has them: it ignores `workspaces` and top-level `overrides`, and with its default it looked up `@acme/kernel` on the public npm registry (404) | A `pnpm-workspace.yaml` with `linkWorkspacePackages: true` and the override. Had the name been taken on the registry, pnpm would have installed a stranger's package |
| pnpm resolving the same ranges picks other patch versions: 9 entries only in `bun.lock`, 10 only in pnpm's | `bun install --yarn` writes a Yarn lockfile, and `pnpm import` turns it into a pnpm lockfile with exactly Bun's versions and integrity hashes |
| rules_js runs no install script unless the package is listed in `onlyBuiltDependencies`, and fails if the setting is absent | `onlyBuiltDependencies: []`: C-06's "installed, script not run" holds under Bazel too, for every package |
| Turbopack fails in Bazel's sandbox ("Invalid symlink"); webpack builds there, but after normalising the build ID and sandbox paths 31 files still differed between builds | D4: Turbopack outside the sandbox, for that one action |
| `next build` on the macOS host traces macOS `sharp` binaries into the standalone output; building it for a linux target fails, because Next looks for its SWC compiler next to the target's `next` package | Build on the host, swap the four `sharp` packages for linux arm64 ones in the image tree |
| rules_js fetches every platform's optional package and selects by target platform | workerd's linux arm64 binary comes from the locked package; its sha256 equals the one in Chapter 3's image |
| rules_distroless could not resolve the pinned `openssl` version (an error naming amd64 for an arm64 source; cause not found) | The three `.deb` files are fetched from Debian's dated snapshot by sha256 and unpacked without apt |
| The Wasm guard's bytes include its source path string: `./infra/envoy/http1-guard.rs` against `infra/envoy/http1-guard.rs` changes 223 bytes | Byte-equality with Chapter 3's YAML was given up in advance (D6) |
| rules_js brings a telemetry module with it | `.bazelrc` sets `DO_NOT_TRACK=1` |

### 5.2 Review rounds

Implementation was delegated to Claude Opus subagents, as in Chapters 2 and 3; each review was done by a fresh one.

| Round | Verdict | Findings | Principal finding |
|---|---|---|---|
| 1 | FAIL | 0 blocker / 3 major / 9 minor / 4 nit | **The lockfile gate checked only that regenerating gave the committed file**, so the two package managers' settings could disagree (an override changed on pnpm's side alone passed). **`up.sh` gated Bun's graph but deployed Bazel's**: the Wasm manifest check, the typecheck against the Next build and the render test against the real build never ran in the bring-up. **The pinned Next keys were derived from public inputs**, so anyone could compute the preview cookie. Minor: uncompressed layers, the Worker's packages absent from dpkg's database, an unstated macOS-only build host, the unsandboxed `next build` able to see undeclared files, `.DS_Store` not excluded, a genrule writing an undeclared directory, pnpm fetched by name without a hash, the determinism script's cleanup, and no lint for about 470 new lines of shell |
| 2 | FAIL | 0 blocker / 1 major / 3 minor / 3 nit | **A deleted route stayed in the image.** The unsandboxed `next build` found the copy an earlier build had left in the output base, so the same commit built different images depending on the output base's history. Minor: the "cold" builds kept Bazel 9's repo contents cache, nothing stopped a build on a non-macOS host, and the machine secret was written silently. Nit: two scripts outside shellcheck, peer edges not compared, the Next input digest missing its own rule |
| 3 | PASS | 0 blocker / 0 major / 1 minor / 4 nit | The determinism script did not turn off a disk cache a user's bazelrc might set, which could make runs 2 and 3 cache hits. Nit: a random path inside the intermediate `.next`, the stale-input check not telling a failed build from a changed tree, a `SAB_NEXT_BUILD_SECRET` path that did not exist created a new secret, and the rules_js patch in the Next input digest |

Fix round 1 addressed all three major findings, seven of the nine minor ones and the four nits: the lockfiles are compared directly and the overrides generated from one source, `up.sh` runs `bazel test //...`, the Next keys are keyed by a machine secret, layers are gzip, a dpkg status file lists the packages, and shellcheck runs on every script. The build-host finding was addressed in part (the scripts made portable, the host not yet checked), and the undeclared-files finding not at all; round 2 raised it to its major. Pinning pnpm brought a finding of its own (§5.3). Fix round 2 built `next build`'s new input directory and the stale-route check, corrected the "cold" wording rather than emptying the contents cache (about 3 GB more disk per output base), and fixed the rest. Round 3's findings were fixed in `3112a02` without a further review.

### 5.3 Found while building, deploying and measuring

- **Bun had hidden a dependency.** The design system referenced `@webgpu/types` that only Bun's hoisting made visible to the Next builds; under pnpm's layout `next build`'s type check failed until the package was added to the design system targets' Bazel `deps` (its `package.json` already listed it).
- **rules_js's file system patch resolved recursive directory entries against the wrong directory**, so a test that lists the built static files failed under Bazel's runfiles. Fixed by a two-line patch to rules_js (`tools/aspect_rules_js-recursive-readdir.patch`), applied through `single_version_override`.
- **rules_js deletes `*.md` and similar files from every package by default**; Bun installs packages whole, so the default was turned off to keep the images' contents.
- **Bun put the checkout's path into the Worker bundle** in a comment: it followed the sandbox's symlinked inputs to the source files in the working tree. Copying the sources to real files first gives Chapter 3's `worker.js` and `probes.js` byte for byte.
- **Storybook imports its framework from its own location** and needed `@storybook/nextjs-vite` hoisted. It also read the user's home directory: `project.json` carried a creation time and a "user since" date. It is now not written (`disableProjectJson`), and the build runs with `HOME` inside the sandbox.
- **The standalone Next output embeds the directory it was built in** (Chapter 3 built and ran in `/app/services`). The image tree rewrites it to `/app/services` and fails if any copy remains.
- **A glob reads the working tree**, untracked files included: the first image comparison put the then-undeleted Dockerfile into the source layer, as `COPY` would have.
- **Debian's directories and a certificate name.** Unpacking the packages over the base changed four existing `man` directories from 0775 to 0755 until existing directories were left out of the layer, and a certificate whose name has accented letters was read decomposed (NFD) on macOS until it was normalised. The certificates and accounts now equal Chapter 3's byte for byte.
- **rules_rust and LTO.** rules_rust adds `-Cembed-bitcode=no`, which rustc rejects next to `-Clto=yes`; `.bazelrc` sets rules_rust's LTO setting to `manual`. That flag makes even an image-only build fetch rules_rust's sources (about 30 s of a cold build).
- **Uncompressed layers cost transfer.** The first Bazel layers were uncompressed tar, which cut the rebuilt bytes but raised what `up.sh` loads into kind from 771.1 MB to 1,028.5 MB, sent twice. Since round 1 the layers are gzip, compressed deterministically, and the nine images total 766.7 MB.
- **Pinning pnpm exposed what it had been running.** Pinned at 10.33.0 so that `bun audit` would see it, pnpm brought 18 advisories (11 high, 7 moderate), and the bring-up failed before touching the cluster. The first commits had run the same version through `bun x`, unpinned and unaudited. It is now 10.34.9 ([SECURITY.md](../../SECURITY.md) §2.5).
- **A cleanup removed a current image.** A "dangling" image in Docker's list was the current `acme/button-worker:chapter-4` (the containerd store showed it twice); `docker rmi` removed its tag, and `bazel run //services/button-worker:image_load` restored it with the same ID. The cluster's copy was not affected.
- **A mutation that tested nothing.** To prove `up.sh` now checks the Wasm manifest, a comment line was first added to it; the generated manifest is made from the same file, so the check passed and `up.sh` redeployed. Changing one character of the embedded payload failed the bring-up at `bazel test //...`, before the cluster.
- **The API cold start looked 41% slower.** The first set's median was 7.91 s at load average 3.6–21.6. With the running service switched to the Chapter 3 image, a control set gave 5.92 s as the load fell; switched back, a second Chapter 4 set at load 1.7–3.3 gave 6.69 s (+19%). The time went into Istio's init container and proxy start under load, in both images (README §9).
- **The first final parity attempt timed out.** It started about 24 s after `up.sh` finished, at load average 12–20: the first `/api/` request was a cold start, the pod's first readiness probe returned 500 and the next came 10 s later, past parity's 15 s fetch timeout. Run again with the revision up, it passed.

### 5.4 What changed in the images

Compared with Chapter 3's images, file by file. Each item is a before → after and the condition under which anyone would notice.

- **All images: timestamps.** Every file in the layers the build writes has mtime 2000-01-01 (Chapter 3: the time of the build). Owners are Chapter 3's: root (0:0), and root with group `shadow` (0:42) for `/etc/shadow`, `/etc/gshadow` and their backups in button-worker. The base images' layers are unchanged.
- **The six Node service images: file modes.** When something reads the modes in `/app/services/node_modules`, 2,948 files are 0644 instead of Chapter 3's 0666 (Bun wrote them group- and world-writable); the Next images likewise (1,411 files 0666 → 0644, and 60 in portal-next and 48 in api-edge 0664 → 0644). `/app/services/Dockerfile` is gone. Contents are otherwise identical.
- **portal-next and api-edge: build ID, keys and chunk names.** The build ID, preview keys and server actions key are the same on every build of the same inputs with the same machine secret (§6.1), instead of new on every build. **When `MODULE.bazel` or `pnpm-lock.yaml` changes, even unrelatedly, both apps get a new build ID and keys**, and so new image digests. Turbopack names some chunks after the `next` package's path, which is now under `.aspect_rules_js/`, so those names changed; their number and the routes, assets and manifests did not. Four license and readme files from the linux `sharp` packages are added.
- **api-edge: `server.js`.** Its embedded Next configuration records `experimental.cpus` 9 instead of 5: the number of cores of the machine that built it (the Mac instead of the Docker VM). Nothing reads it at run time, but it makes the image depend on the build machine.
- **button-worker: Debian packages.** **When anything inspects the image's package database**, `dpkg-query -W` lists `ca-certificates`, `libssl3` and `openssl` as before (its `status` file is byte for byte Chapter 3's), but `/var/lib/dpkg/info/*` is absent (18 files in Chapter 3: file lists, checksums and maintainer scripts), as are dpkg's triggers and apt's and dpkg's logs. `dpkg -L` and scanners that map files to packages through `info/*.list` find nothing for these packages. `/etc/ld.so.cache` has no `libssl3` entry; `openssl version` still runs. `/usr/local/bin/workerd` is 0755 instead of 0777.
- **api-edge's Knative revision** is `api-edge-r4` instead of `api-edge-r3`, because the image tag changed and Knative needs a new name for a new template. `api-edge-r1` to `api-edge-r3` remain as objects that serve no traffic.

## 6. Analysis

### 6.1 Determinism moved the randomness into a secret

Chapter 3's images differed between builds mostly by timestamps, which a layer writer can fix. What Bazel could not fix by itself were four values Next generates at random on purpose: a build ID, a server actions key, preview keys and a `Math.random` token in two prerendered fallback pages. Two have official settings (`generateBuildId`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`); the preview keys are pinned by writing Next's own cache file before the build (`.next/cache/.previewinfo`), which relies on a format Next does not document; and the token is pinned by replacing `Math.random` in the build process with a seeded generator.

Derived from the inputs alone, the keys were public: anyone with the repository could compute the cookie that makes a prerendered page render on request. So the keys are now an HMAC of the inputs keyed by 32 random bytes kept outside the repository, and determinism holds only for builds that share them. The advice asked for builds anyone could reproduce; Next's design makes two of its outputs secrets, so the build is reproducible by one machine. The build machine's core count also reaches api-edge's image, and the gzip header carries the operating system byte of the zlib the pinned compressor links; neither was tested on a second machine, which this project does not have.

### 6.2 Bazel sat beside Bun, not instead of it

Bun stayed the package manager (C-02), and Bazel's JavaScript rules read only pnpm's lockfile. The result is two lockfiles, one derived from the other through a third format, a settings file only pnpm reads, a 449-package cross-check with four peer edges that differ for documented reasons, and a KafkaJS patch written twice and compared byte for byte. The gates split too: what needs the network (`bun install`, the lockfile derivation, `bun audit`) runs outside Bazel, and everything else inside. Chapter 3's tests, typecheck, lint and Storybook build moved into `bazel test //...`, which also checks things no Chapter 3 gate looked at. The developer still types `bun add`; the next command is now `tools/pnpm-lock.sh write`.

### 6.3 The cache stops at the build

Bazel's layers do what S-05 asked of Docker's: a source line rebuilds one shared 93 KB layer instead of twenty layers of 43.1 MB, and a change to the patched dependency four layers of 22.3 MB instead of twenty-six of 56.2 MB. Warm rebuilds with nothing changed fell from 3.2 s to 0.36 s. None of it reaches the cluster: on every run, whatever changed, `infra/up.sh` loads all nine images, about 767 MB, from the host into Docker and again into kind. Chapter 3 built them inside Docker and sent them once, into kind; building on the host added the first transfer. Getting the saving to the deployment needs a different loader or a registry, which is outside this chapter.

### 6.4 One action outside the sandbox

Bazel's sandbox is what lets it say a build read only its declared inputs. Turbopack would not run in it, and the alternative bundler was neither deterministic nor Chapter 3's, so one action runs outside it. Round 2 showed what that costs: Next found a deleted route in the output base and shipped it. The fix rebuilds, for every Next build, a directory that holds only the declared inputs, and a separate check proves a deleted route stays deleted. The action can still read absolute paths outside its inputs, such as the home directory; the check covers the output base, the hazard that was found.

### 6.5 Cold builds are downloads

A cold build with every download repeated took 152–621 s, and in the fastest of the three runs the actions took about 22 s of the 152. With the downloads kept, a build in an empty output base took 28.3 s. Bazel made the build fast and moved its cost into fetching toolchains, base images and rule sets over the network, which this laptop's connection made vary fourfold.

### 6.6 The module graph brings languages nobody uses

Seven direct Bazel modules resolve to 29 transitive ones, including Kotlin, Swift, Apple, Android, Java, Python, protobuf and abseil. The repository uses none of them. `MODULE.bazel.lock` records 248 registry hashes for them, and Starlark is now the second-largest language in the repository by line count (1,994 lines), after TypeScript.

## 7. Open items

1. **The layer saving does not reach the cluster.** `infra/up.sh` sends all nine images, about 767 MB, twice on every run (§6.3).
2. **Determinism is one machine's.** Not measured across machines; the machine secret, the build machine's core count, the compressor's operating system byte and the host-traced `sharp` binaries would all differ.
3. **The preview key pin relies on an undocumented Next cache file**, and `Math.random` is seeded for the whole build process, not only for the token that needed it. A Next upgrade that changes either turns the determinism check red, not the build.
4. **The two heavy checks are manual.** `tools/determinism.sh` and `tools/next-stale-inputs.sh` are not `up.sh` gates; a regression appears only when someone runs them.
5. **`next build` can read outside its inputs.** It runs without a sandbox; the stale-input check covers the output base, not the rest of the file system.
6. **No determinism run starts from nothing.** Every run keeps the repository cache and Bazel 9's repo contents cache; emptying the latter costs about 3 GB more disk per output base and was not done.
7. **The Worker image's packages are invisible to file-level package tools** (`dpkg -L`, scanners reading `info/*.list`).
8. **Any change to `MODULE.bazel` or `pnpm-lock.yaml` gives the Next images new build IDs, keys and digests**, by design of the input digest.
9. **The build host is macOS arm64 only.** Chapter 3 built every image inside Docker and checked no host, so any arm64 host with Docker, a Linux one included, could build them. Now, on any host but macOS arm64, `up.sh` stops at its host check and `bazel test //...` stops during analysis.
10. **Untagged images accumulate in Docker.** Each `up.sh` that reloads a changed image leaves the previous one untagged (two of about 422 MB each after the final run).
11. **Storybook's `index.json` records component paths relative to Bazel's output base.** It is not deployed.
12. **Revision objects `api-edge-r1` to `api-edge-r3` remain** in the cluster and serve no traffic.

## 8. Cascade observations

| Accepted | Forced, without being asked for |
|---|---|
| Bazel | Two lockfiles and a cross-check (C-02); `pnpm-workspace.yaml`; a declared dependency Bun had hidden; a patch to rules_js; 29 transitive modules for languages the repository does not use; a pinned Bun, shellcheck and Rust toolchain downloaded by Bazel; Starlark, 1,994 lines; a macOS arm64 build host |
| No Dockerfile | The layer cache reinterpreted (C-16); Debian packages unpacked without apt, and a dpkg database written by a script; the Wasm guard's bytes rebuilt |
| Deterministic builds | Next's build ID, keys and `Math.random` pinned; a secret on the build machine; Storybook's project metadata removed; layers written with fixed times, owners and modes, and gzip compressed by a pinned tool |
| Turbopack under Bazel | One action outside the sandbox; a custom rule that rebuilds its inputs in a fresh directory; a stale-input check |
| An audit of everything Bun installs | pnpm pinned, and its 18 advisories found |

The projected edge into Bazel (README §7), from polyglot services, was not observed: Bazel arrived because S-05 asked for it, and the only Rust it found to build was Chapter 1's Wasm guard. The unprojected edges were added to the cascade.

## 9. Measurements

Measured on 2026-12-08 at `3112a02`, on a laptop shared with unrelated workloads (load average 1.7–25, against 1.3–4.2 in Chapter 3). Methods are in the README §9 footnotes; the build time's definition changed (README §9, ²⁷).

| Metric | Chapter 0 | Chapter 1 | Chapter 2 | Chapter 3 | Chapter 4 |
|---|---|---|---|---|---|
| Time until the button worked | 2 min 24 s | 51 min 29 s | 1 h 21 min 51 s | 1 h 22 min 55 s | 2 h 8 min 54 s |
| Lines of code | 724 | 2,337 + 1,176 test lines | 3,622 + 2,082 test lines | 4,342 + 2,562 test lines | 7,811 + 2,742 test lines, of which Starlark 1,994 |
| Languages | 1 | 3 + Perl for data | 3 + Perl for data | 5 + WGSL inside TypeScript + Perl for data | 6 + WGSL inside TypeScript + Perl for data |
| Dependencies | 0 | 2 direct / 22 npm; 22 container images | 5 direct / 98 npm; 24 container images | 6 direct / 464 npm; 31 container images | 6 direct / 465 npm; 7 direct / 29 transitive Bazel modules; 31 container images |
| Build time (cold / warm) | 0.48 s / 0.24 s | 72.1 s / 5.8 s | 513.8 s / 3.6 s | 495.6 s / 3.2 s | 542.1 s / 0.36 s (cold spread 152–621 s; 28.3 s with downloads kept) |
| Memory | 13 MB | 2.9 GiB | 3.89 GiB (`docker stats`) / 2.89 GiB (anon) | 4.55 GiB / 3.36 GiB (anon); at zero 4.46 / 3.25 GiB | 4.57 GiB / 3.44 GiB (anon); at zero 4.42 / 3.30 GiB; Bazel's server outside the VM |
| Button → CSV latency (p50 / p95) | 0.33 ms / 0.41 ms | 3.62 ms / 4.78 ms | 4.54 ms / 5.94 ms | 4.42 ms / 5.27 ms | 4.70 ms / 7.46 ms |
| Processes / containers | 1 / 0 | 21 pods / 29 containers | 23 pods / 33 containers | 29 pods / 42 containers; at zero 28 / 39 | 29 pods / 42 containers; at zero 28 / 39 |
| Configuration lines (YAML) | 1 (0) | 1,015 (1,015) | 1,252 (1,187) | 18,535 (18,470) | 18,541 (18,470), plus 2,044 lines of build configuration |
| Independent review rounds | 7 | 6 | 6 | 2 | 3 |

What runs did not change: the same pods, containers and memory within the noise of a shared machine, and the same API (cold start 6.69 s against 5.62 s, attributed to host load in a control against the Chapter 3 image). What changed is everything around the build. The code grew by 3,366 lines, 1,994 of them Starlark and 750 shell, while the dashboard's own code did not change. Warm builds fell from 3.2 s to 0.36 s, and a one-line change rebuilds one 93 KB layer instead of twenty layers of 43.1 MB; the cold build, now mostly downloads, varied from 152 s to 621 s. The build is deterministic, 11 / 11 against Chapter 3's 0 / 9, on one machine. The CSV p95 rose 42% (p50 6%); the figures approached Chapter 3's as the load fell, and the difference is attributed to contention rather than to the images, but it was not eliminated. The time to the first button grew by 46 minutes, the defaults spike included; to the last commit, after the determinism fixes and three review rounds, it was 4 h 53 min 31 s.

## 10. Disposition

Chapter 4 is delivered. Bazel, the two lockfiles, the image layers, the machine secret and the determinism and stale-input checks carry forward, as does C-16. Chapter 5, Rust (S-06), asks for a rewrite in Rust, with Leptos. It will be built inside this graph, where Rust so far builds one 21,527-byte Wasm filter, and held to the same 256 cases.
