# Contributing

| Document control | |
|---|---|
| Document ID | `SAB-CONTRIB-001` |
| Status | In force from Chapter 3 |
| Applies to | Every change, however small, which is to say every change |

S-04 requested that this programme be published "for transparency and community". It has been. This document governs the community.

Before contributing, read [README.md](README.md), in particular §3 (Governing Principles), §4 (The Deliverable) and §6 (Compromise Register). Contributions are reviewed against them.

## 1. Running the programme

[README §11, Operating Instructions](README.md#11-operating-instructions), is the single source for setup and run commands. It is expected to grow monotonically and is not repeated here.

In short: the Chapter 0 baseline needs only Perl; every later chapter needs the toolchain listed in §11 and is brought up with `./infra/up.sh`, which runs the gates in §4 below before it builds anything.

## 2. Invariants

A change that breaks any of the following SHALL NOT be merged, whatever else it improves.

**P-3. Fixed features.** The deliverable is the five requirements FR-1 to FR-5 (README §4.1): settlement summary, daily table, the Button (CSV download), the press counter, and the API. Features SHALL NOT be added or removed. A contribution MAY change how the dashboard is built; it MUST NOT change what the dashboard does. Proposals of the form "it would be simpler to drop X" are recorded with gratitude as evidence for the experiment and then declined.

**P-4. Frozen baseline.** `baseline/` (Chapter 0) and `golden/` are frozen. They MUST NOT be modified, refactored, reformatted or instrumented. The only exception is a defect in the baseline itself; such a change MUST say so in its title, and every chapter SHALL then be re-measured.

**P-5. Numerical parity.** Given the same seed, every chapter MUST produce the same figures as the baseline. `node tools/parity.ts` is the arbiter (see README §11 for its invocation). A change that alters a figure, a statement byte or a press count has not shipped the button.

**Compromise.** Departures from stakeholder advice are permitted only on the grounds in P-2 and MUST be entered in the Compromise Register (README §6) in the same change. Reducing scope is not a ground.

**Data.** All data is synthetic and generated from the fixed seed. Real company names, merchants, transactions or settlement policies MUST NOT be committed.

## 3. Code conventions

- TypeScript: `any` is not permitted; use `unknown` or a concrete type. Imports follow the existing workspace conventions (`@acme/kernel/...` across packages, relative paths within one).
- Code comments are in English.
- Diagnostics are written with `console.log` only (S-03). `console.error`, `console.warn`, `console.info` and `console.debug` are rejected by the lint gate.
- `useEffect` and `useLayoutEffect` are not permitted in any form: named or aliased import, `React.useEffect`, `React["useEffect"]`, or destructuring (S-04). A namespace import of `react` (`import * as React from "react"`) is rejected too, because it could reach them. The lint gate rejects all of these.

## 4. Gates

`./infra/up.sh` runs, in `services/`, and stops the bring-up on the first non-zero exit:

```sh
bun install --frozen-lockfile   # the lockfile is authoritative
bun run test                    # node --test (see README C-02)
bun run typecheck               # tsc for services, portal-next and api-edge
bun run lint                    # ESLint: S-04 and S-03 rules only
bun audit                       # dependency CVE gate (C-06)
```

Run them before opening a pull request and judge them by exit code, not by the absence of output.

`bun run lint` lints every TypeScript and TSX file under `services/` and `tools/` with `services/eslint.config.js`. It is not a style guide: it enforces the two stakeholder rules above and nothing else. `tools/lint-gate.test.ts` runs the same configuration on inline snippets, so removing a rule fails `bun run test` as well as weakening the gate.

`bun audit` MUST report no vulnerabilities. Dependency policy, including the treatment of `random-auth-package`, is in [SECURITY.md](SECURITY.md). New dependencies MUST be added with `bun add` so that `bun.lock` records them, and MUST NOT be added to `trustedDependencies` merely to make an install script run.

## 5. Commits and pull requests

- Commit messages are in English and consist of a single title line: no body, no trailers.
- Write the title in the imperative and describe the change, e.g. `Route every diagnostic through console.log per S-03`.
- Branch from `main` (chapters use `feat/chapter-<N>-<slug>`); keep commits in logical steps.
- A pull request that changes runtime behaviour states the parity result it was verified with.

## 6. Conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
