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

`./infra/up.sh` runs `bun audit` in `services/` after install, test, typecheck and lint, and before any image is built. Any reported vulnerability fails the bring-up. There is no allowlist and no severity threshold: a finding is resolved by upgrading, replacing or removing the dependency, or by an entry in the Compromise Register (README §6) explaining why that is impossible.

`bun install --frozen-lockfile` is used everywhere, including image builds. `bun.lock` records the integrity hash of every package; a change to the dependency set is a reviewed change to that file.

### 2.2 Lifecycle scripts

Bun runs a dependency's install-time lifecycle scripts (`preinstall`, `install`, `postinstall`) only if the package is listed in `trustedDependencies` or appears in Bun's built-in default allow-list of popular packages (`bun pm default-trusted`). This repository declares no `trustedDependencies`. Two locked packages are on Bun's default list: `sharp`, which has no install script in the locked version, and `workerd`, whose `postinstall` runs. That is the workerd runtime behind the statement Worker (C-09); its platform binary is pinned by integrity hash in `bun.lock`. The workspace root's own `postinstall` also runs and applies the KafkaJS timer patch in `services/kernel/src/patch-kafkajs.ts`.

Every other dependency's install script is blocked. `bun pm untrusted` lists the blocked scripts; at the time of writing it lists one, `random-auth-package`'s `postinstall`. A dependency MUST NOT be added to `trustedDependencies` merely to make its script run; doing so requires review of the script and a recorded reason.

### 2.3 `random-auth-package`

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
