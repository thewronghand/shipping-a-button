# Security Policy

| Document control | |
|---|---|
| Document ID | `SAB-SEC-001` |
| Status | In force from Chapter 3 |
| Classification | PUBLIC (necessarily) |

## 1. Scope and supported versions

This repository is an experiment. It has no production deployment and no hosted instance; it runs only in a local kind cluster brought up by `./infra/up.sh`. All data is synthetic (README §4.2). There are no supported releases: only the current `main` branch is maintained, and fixes are made there.

Authentication does not exist yet. Real authentication arrives in Chapter 7 as SAML single sign-on (S-11), with a local Keycloak as the identity provider (C-08). Until then every page and API route is public by design.

## 2. Dependency policy

### 2.1 Audit gate

`./infra/up.sh` runs `bun audit` in `services/` after install, test, typecheck and lint, and before the Storybook build and any image build. Any reported vulnerability fails the bring-up. There is no allowlist and no severity threshold: a finding is resolved by upgrading, replacing or removing the dependency, or by an entry in the Compromise Register (README §6) explaining why that is impossible.

`bun install --frozen-lockfile` is used everywhere, including image builds. `bun.lock` records the integrity hash of every package; a change to the dependency set is a reviewed change to that file.

### 2.2 Lifecycle scripts

Bun runs a dependency's install-time lifecycle scripts (`preinstall`, `install`, `postinstall`) only if the package is listed in `trustedDependencies` or appears in Bun's built-in default allow-list of popular packages (`bun pm default-trusted`). This repository declares no `trustedDependencies`.

Three locked packages are on Bun's default list (Bun 1.3.5, checked against every package in `bun.lock`):

| Package | Locked version | Install script | Pulled in by | Runs |
|---|---|---|---|---|
| `esbuild` | 0.28.2 | `postinstall: node install.js` | `storybook` (dev dependency of `@acme/design-system`) | Yes |
| `workerd` | 1.20261202.1 | `postinstall: node install.js` | `@acme/button-worker` (dev dependency; the statement Worker runtime, C-09) | Yes |
| `sharp` | 0.35.6 | none | `next` (optional) | Nothing to run |

Both scripts run on every full `bun install`: on the host (the `./infra/up.sh` gate) and in the `build` stage of `services/Dockerfile`. The production-only `dependencies` stage installs neither package. Each script checks or links its platform binary, which `bun.lock` pins by integrity hash with the rest of the package. The workspace root's own `postinstall` also runs and applies the KafkaJS timer patch in `services/kernel/src/patch-kafkajs.ts`. No other script runs: no locked package carries a `binding.gyp`, and the platform-specific binary packages that were not installed on the host are not on the default list either, so a script in one of them would be blocked.

Every other dependency's install script is blocked. `bun pm untrusted` lists the blocked scripts; at the time of writing it lists one, `random-auth-package`'s `postinstall`. A dependency MUST NOT be added to `trustedDependencies` merely to make its script run; doing so requires review of the script and a recorded reason. A dependency change that brings in another package from the default list, or adds a script to one already locked, MUST update the table above.

### 2.3 `glob` override

`services/package.json` overrides `glob` to 14.0.7. Its only consumer, `@joshwooding/vite-plugin-react-docgen-typescript@0.7.0` (via Storybook's React/Vite builder, a dev dependency of `@acme/design-system`), declares `glob@^13.0.1`, which resolves to 13.0.7. The audit gate fails that resolution: [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) in `glob` itself (>=13.0.5 <=14.0.5), and [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) in the `minimatch@10.2.6` it brings (<11.0.1). `glob@14.0.7` depends on `minimatch@11.0.10` and clears all three.

The override is outside the consumer's declared range. Storybook is not part of any image, so `./infra/up.sh` runs the Storybook static build (`bun run --cwd design-system storybook:build`) as its last gate, after `bun audit`: if 14.x ever breaks the consumer, the bring-up fails there. The override is removed once the consumer accepts a fixed `glob`.

### 2.4 `random-auth-package`

S-03 advised installing "an authentication package of unspecified provenance". Under P-1 the advice is accepted literally, and under C-06 it is reconciled with S-10's dependency policy and S-11's SAML requirement as follows:

- `random-auth-package@0.2.0` is a declared dependency of `services/`, pinned in `bun.lock` by integrity hash.
- Its `postinstall` script is blocked by Bun's default and the package is not in `trustedDependencies`.
- It is reviewed but **never imported** and **never used for authentication** or for anything else. No code path loads it.
- It must pass the `bun audit` gate like every other dependency. If it ever fails the gate, the bring-up fails.
- Authentication, when it arrives, is SAML (Chapter 7). The package is not part of it.

Its presence is the subject of the experiment, not a recommendation.

## 3. Reporting a vulnerability

Report suspected vulnerabilities to the maintainer, [@thewronghand](https://github.com/thewronghand), on GitHub.

GitHub's private vulnerability reporting is not enabled for this repository. Open an issue titled "Security contact request" that says only that you have a report; do not include details, proof of concept or affected paths. The maintainer will arrange a private channel.

For a dependency vulnerability that `bun audit` already reports, a public issue or pull request is sufficient: it is public knowledge, and the gate already fails.

There is no bounty. Acknowledgement in the relevant chapter record is available on request.
