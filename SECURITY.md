# Security Policy

| Document control | |
|---|---|
| Document ID | `SAB-SEC-001` |
| Status | In force from Chapter 3; revised for Chapters 4 and 5 |
| Classification | PUBLIC (necessarily) |

## 1. Scope and supported versions

This repository is an experiment. It has no production deployment and no hosted instance; it runs only in a local kind cluster brought up by `./infra/up.sh`. All data is synthetic (README §4.2). There are no supported releases: only the current `main` branch is maintained, and fixes are made there.

Authentication does not exist yet. Real authentication arrives in Chapter 7 as SAML single sign-on (S-11), with a local Keycloak as the identity provider (C-08). Until then every page and API route is public by design.

## 2. Dependency policy

### 2.1 Audit gate

`./infra/up.sh` runs `bun audit` in `services/` after `bun install --frozen-lockfile` and the lockfile cross-check, and before `bazel test //...` and any image build. Any reported vulnerability fails the bring-up. There is no allowlist and no severity threshold: a finding is resolved by upgrading, replacing or removing the dependency, or by an entry in the Compromise Register (README §6) explaining why that is impossible.

`services/bun.lock` is authoritative and records the integrity hash of every package; a change to the dependency set is a reviewed change to that file. From Chapter 4 Bazel builds the images and runs the tests from `services/pnpm-lock.yaml`, which `tools/pnpm-lock.sh write` derives from `bun.lock` and `tools/pnpm-lock.sh check` (an `up.sh` gate) cross-checks against it: the same packages, versions and integrity hashes, dependency and peer edges, and overrides (README §6, C-02). `bun audit` reads `bun.lock`, so it covers the npm packages in both lockfiles.

It covers nothing else. What Bazel downloads besides npm packages is pinned by hash and audited by no gate: the Bazel modules, the Node and Rust toolchains, shellcheck and the other helper binaries, the two base images, and the Debian packages of §2.6; from Chapter 5 also the Rust crates (§2.8), the zig C toolchain, CPython 3.11 (for the desktop client's build) and librdkafka's sources. Bun is no longer among them: Chapter 4 fetched it for the Worker bundle, which Chapter 5 removed. The hashes are in `MODULE.bazel` and `MODULE.bazel.lock`, except the Node and Rust toolchains', which are pinned transitively: `MODULE.bazel` names their versions, and the hashes are in the version tables of rules_nodejs and rules_rust, whose own hashes `MODULE.bazel.lock` records. Updating any of them is a reviewed change to those files.

### 2.2 Lifecycle scripts

Bun runs a dependency's install-time lifecycle scripts (`preinstall`, `install`, `postinstall`) only if the package is listed in `trustedDependencies` or appears in Bun's built-in default allow-list of popular packages (`bun pm default-trusted`). This repository declares no `trustedDependencies`.

Three locked packages are on Bun's default list (Bun 1.3.5, checked against every package in `bun.lock`):

| Package | Locked version | Install script | Pulled in by | Runs |
|---|---|---|---|---|
| `esbuild` | 0.28.2 | `postinstall: node install.js` | `storybook` (dev dependency of `@acme/design-system`) | Yes |
| `workerd` | 1.20261202.1 | `postinstall: node install.js` | the `services` workspace root (dev dependency; the statement Worker runtime, C-09; until Chapter 5 `@acme/button-worker`'s, whose TypeScript Worker the Rust one replaced) | Yes |
| `sharp` | 0.35.6 | none | `next` (optional) | Nothing to run |

Both scripts run on every full `bun install` on the host (the `./infra/up.sh` gate). Until Chapter 3 they also ran in the `build` stage of `services/Dockerfile`; from Chapter 4 there is no Dockerfile, and no image is built from Bun's install (see below). Each script checks or links its platform binary, which `bun.lock` pins by integrity hash with the rest of the package. The workspace root's own `postinstall` also runs and applies the KafkaJS timer patch in `services/kernel/src/patch-kafkajs.ts`. No other script runs: no locked package carries a `binding.gyp`, and the platform-specific binary packages that were not installed on the host are not on the default list either, so a script in one of them would be blocked.

Every other dependency's install script is blocked. `bun pm untrusted` lists the blocked scripts; at the time of writing it lists one, `random-auth-package`'s `postinstall`. A dependency MUST NOT be added to `trustedDependencies` merely to make its script run; doing so requires review of the script and a recorded reason. A dependency change that brings in another package from the default list, or adds a script to one already locked, MUST update the table above.

**Under Bazel (from Chapter 4), no install script runs at all.** rules_js installs the tree in `pnpm-lock.yaml` and creates a lifecycle action only for packages named in `onlyBuiltDependencies`, which `services/pnpm-workspace.yaml` sets to `[]`: none, `esbuild`, `workerd` and `random-auth-package` included. The images and every test are built from that tree. The workerd binary in the Worker image is the one in the locked `@cloudflare/workerd-linux-arm64` package, pinned by integrity like the rest. Naming a package in `onlyBuiltDependencies` requires the same review and recorded reason as `trustedDependencies`.

The KafkaJS patch is therefore applied twice, by two routes: Bun's `postinstall` runs `services/kernel/src/patch-kafkajs.ts` on the host's install, and rules_js applies `services/patches/kafkajs@2.2.4.patch` (pnpm's `patchedDependencies`, recorded in `pnpm-lock.yaml` by its hash) to the tree the images use. `tools/kafkajs-patch.test.ts`, run by `bazel test //...`, applies the script to the published `kafkajs@2.2.4` file (downloaded by Bazel with the integrity both lockfiles record) and fails unless the result is byte for byte the file rules_js patched. A change to one route MUST be made to the other.

### 2.3 `glob` override

`services/package.json` overrides `glob` to 14.0.7. It is the override's one source: `tools/pnpm-lock.sh write` generates the same override into `services/pnpm-workspace.yaml`, and `tools/pnpm-lock.sh check` fails unless `package.json`, `bun.lock`, `pnpm-workspace.yaml` and `pnpm-lock.yaml` all carry it. Its only consumer, `@joshwooding/vite-plugin-react-docgen-typescript@0.7.0` (via Storybook's React/Vite builder, a dev dependency of `@acme/design-system`), declares `glob@^13.0.1`, which resolves to 13.0.7. The audit gate fails that resolution: [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) in `glob` itself (>=13.0.5 <=14.0.5), and [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) in the `minimatch@10.2.6` it brings (<11.0.1). `glob@14.0.7` depends on `minimatch@11.0.10` and clears all three.

The override is outside the consumer's declared range. Storybook is not part of any image, so the bring-up builds the Storybook static site to prove the consumer still works: in Chapter 3 `./infra/up.sh` ran `bun run --cwd design-system storybook:build` as its last gate, after `bun audit`; from Chapter 4 the same build is the Bazel target `//services/design-system:storybook_static`, which `bazel test //...` builds after `bun audit`. If 14.x ever breaks the consumer, the bring-up fails there. The override is removed once the consumer accepts a fixed `glob`.

### 2.4 `random-auth-package`

S-03 advised installing "an authentication package of unspecified provenance". Under P-1 the advice is accepted literally, and under C-06 it is reconciled with S-10's dependency policy and S-11's SAML requirement as follows:

- `random-auth-package@0.2.0` is a declared dependency of `services/`, pinned in `bun.lock` by integrity hash.
- Its `postinstall` script is blocked by Bun's default and the package is not in `trustedDependencies`.
- From Chapter 4 it is also in `pnpm-lock.yaml` with the same integrity hash, and rules_js does not run its `postinstall` either (`onlyBuiltDependencies: []`, §2.2).
- It is reviewed but **never imported** and **never used for authentication** or for anything else. No code path loads it.
- It must pass the `bun audit` gate like every other dependency. If it ever fails the gate, the bring-up fails.
- Authentication, when it arrives, is SAML (Chapter 7). The package is not part of it.

Its presence is the subject of the experiment, not a recommendation.

### 2.5 pnpm

From Chapter 4 pnpm derives `pnpm-lock.yaml` (§2.1). It runs only in `tools/pnpm-lock.sh`, in a temporary copy of the manifests, and it is pinned like any other package: `pnpm@10.34.9` is a development dependency of the `services/` root, so `bun.lock` records its integrity hash and `bun audit` audits it. The script runs that installed copy and checks its version; it does not download pnpm by name.

This was not so at first. The first Chapter 4 commits ran `bun x pnpm@10.33.0`, which fetched pnpm on every run, unpinned by hash and outside the audit. When review round 1 had pnpm pinned at 10.33.0, `bun audit` reported 18 advisories against that version (11 high, 7 moderate, all affecting versions below 10.34.5) and the bring-up failed before it touched the cluster; the earlier commits had been running the same vulnerable version unaudited. pnpm was moved to 10.34.9, the latest 10.x patch at the time, and the audit passed.

### 2.6 Debian packages in the Worker image

The `button-worker` image adds three Debian packages to `debian:bookworm-slim`: `ca-certificates` 20250419~deb12u2, and `libssl3` and `openssl` 3.0.22-1~deb12u2, the `bookworm-security` versions Chapter 3 installed with apt. From Chapter 4 no apt or dpkg runs. Bazel downloads the three `.deb` files from Debian's dated snapshot (`snapshot.debian.org/archive/debian-security/20261204T000000Z`), each pinned by its sha256 from that snapshot's package index, and unpacks them into an image layer; `tools/ca-certificates.ts` writes what the `ca-certificates` maintainer scripts would (the bundle, its configuration and the hash links). The snapshot keeps superseded security versions, so the pins keep resolving after Debian moves on. Updating a package means a new snapshot date and new hashes, by hand; nothing tracks Debian's security advisories for these pins.

Behaviour change: **when anything inspects the Worker image's package database**, dpkg's view is thinner than in Chapter 3. `tools/dpkg-status.ts` writes `/var/lib/dpkg/status`, byte for byte Chapter 3's, so `dpkg-query -W` lists the three packages and their versions as before. There are no `/var/lib/dpkg/info/*` files (Chapter 3 had 18: file lists, checksums and maintainer scripts), no dpkg triggers and no apt or dpkg logs, and `/etc/ld.so.cache` has no entry for `libssl3` (`openssl version` still runs; the library is in a default path). So `dpkg -L openssl`, and any tool or scanner that maps files to packages through `info/*.list`, finds nothing for these three packages. A scanner that reads only `status` sees them.

### 2.7 Next.js keys and the build machine's secret

`next build` writes a preview (draft mode) ID, signing key and encryption key into `prerender-manifest.json` and `preview-props.json`, and a server actions encryption key into `server-reference-manifest.json`. By default they are random on every build, which made the Next images non-deterministic. From Chapter 4 they are pinned (README S-05), and derived so that the public repository is not enough to compute them:

- Each key is HMAC-SHA256, keyed by a secret on the build machine, of its purpose and a digest of the Next build's inputs (`tools/next-build-keys.ts`). The same inputs and the same secret give the same keys.
- The secret is 32 random bytes, in hex, at `~/.config/shipping-a-button/next-build-secret` (under `$XDG_CONFIG_HOME` if set), outside the repository and every Bazel output base. The first build on a machine writes it with mode 0600 and prints its path with a reminder to back it up. A file that gives group or others any permission (read, write or execute) fails the build.
- `--repo_env=SAB_NEXT_BUILD_SECRET=<absolute path>` (for example in the git-ignored `.bazelrc.user`) points Bazel at a kept copy instead. A path there that does not exist fails the build rather than writing a new secret.
- Only the sandboxed action that derives the keys reads the secret, as a declared input; Bazel watches the file. Its contents are never copied into `bazel-out` or into an image; the derived keys are.
- **Back the secret up.** A build without it, on another machine or after it is lost, writes a new one: the portal-next and api-edge images then carry other keys and other digests (the other images, seven in Chapter 4 and eight from Chapter 5, do not change), and builds are deterministic only against the same secret.
- The build ID is not secret: it is derived from the input digest alone and appears in every page.

Before review round 1 the keys were derived from the input digest alone, so anyone with the public repository could compute them. As in Chapter 3, anyone with the image can read them from those manifests. Neither app has a server action, so the server actions key protects nothing today; a server action added later would need its key injected at deployment instead. The preview ID is the value of Next's `__prerender_bypass` cookie, which makes a prerendered page render on request; with no draft content, knowing it exposes nothing, but it lets a client force dynamic rendering. Nothing in this repository is deployed beyond a local cluster (§1).

### 2.8 Rust crates and native code (from Chapter 5)

The Rust code depends on crates.io crates locked in four `Cargo.lock` files: the server workspace (`rust/`, 274 crates), the Worker (`rust/button-worker/`, 81), the wasm-bindgen command-line tool that builds the Worker (187) and the desktop client (`desktop/`, 571). Bazel's crate_universe reads those lockfiles as they are and fetches each crate by the checksum `Cargo.lock` records; a change to the dependency set is a reviewed change to a `Cargo.toml` and its lockfile. Direct dependencies are pinned to exact versions (`=x.y.z`).

**No gate audits the crates.** `bun audit` reads only `bun.lock`, and there is no `cargo audit` or `cargo deny` step. A known vulnerability in a crate fails nothing. The same holds for the C code compiled into the services: librdkafka 2.16.0, built by Bazel from its release sources (pinned by integrity in `MODULE.bazel`) with five patches in `third_party/librdkafka/`, with TLS and HTTP turned off, and the compression libraries it links. The librdkafka module also brings boringssl, curl, mbedtls, openssl, lz4 and zstd into the module graph.

**Build scripts and procedural macros run at build time**, on the build host, inside Bazel's sandbox: crate_universe runs every crate's `build.rs` and every procedural macro the build uses. Three are configured by hand in `MODULE.bazel`: rdkafka-sys's build script is turned off (it compiled librdkafka for the wrong platform without saying so), `vello_shaders`'s is told where its sources are, and `stylo`'s runs rules_python's CPython 3.11 instead of the host's `python3`. None of them is reviewed beyond that.

The Rust service images are `debian:bookworm-slim` with one stripped binary added (ingest also its seeded input data) and nothing else; they run it as user 65532:65532, unprivileged, as the Node images ran as `node`. The Worker image keeps Chapter 4's packages (§2.6).

## 3. Reporting a vulnerability

Report suspected vulnerabilities to the maintainer, [@thewronghand](https://github.com/thewronghand), on GitHub.

GitHub's private vulnerability reporting is not enabled for this repository. Open an issue titled "Security contact request" that says only that you have a report; do not include details, proof of concept or affected paths. The maintainer will arrange a private channel.

For a dependency vulnerability that `bun audit` already reports, a public issue or pull request is sufficient: it is public knowledge, and the gate already fails.

There is no bounty. Acknowledgement in the relevant chapter record is available on request.
