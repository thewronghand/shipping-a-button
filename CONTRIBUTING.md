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

- TypeScript: `any` is not permitted; use `unknown` or a concrete type. Imports follow the existing workspace conventions: `@acme/<package>/...` across packages, relative paths within one. The one exception is a test that imports a script from `tools/`, which is not a package (`portal-next/src/next-render.test.ts` reads `tools/parity.ts`).
- Code comments are in English.
- Diagnostics are written with `console.log` only (S-03). The lint gate rejects every other console method and the ordinary ways of reaching one without writing `console.<method>`: destructuring (`const { error } = console`, `const { console: c } = globalThis`), aliasing or passing `console` on, computed access (`console[name]`), access through the global object (`globalThis.console`, and any computed key on `globalThis`, `window`, `self` or `global`), and the `console` / `node:console` module (`import`, `require()` or `import()`). The one exception is node:test's `context.mock.method(console, "log", ...)`.
- `useEffect`, `useLayoutEffect` and `useInsertionEffect` are not permitted in any form (S-04). The lint gate rejects the ordinary spellings: named or aliased import, `React.useEffect`, and destructuring. Computed member access on the React module object is rejected whatever the key, so `React["use" + "Effect"]` and ``React[`useEffect`]`` fail too; this covers a default, namespace or `{ default as R }` import, `require("react")` and `await import("react")`, bound or used directly, and an alias declared from one (`const R = React`). A namespace import of `react` (`import * as React from "react"`) is rejected as well, because it could reach them.
- Inline ESLint configuration comments (`eslint-disable`, `eslint-disable-next-line`, `/* eslint rule: off */`) have no effect: the gate sets `noInlineConfig`, and ESLint's warning about each comment fails `--max-warnings 0`.
- What the gate is not: a barrier against an author set on getting round it. Static analysis cannot follow every way a value moves, and some forms still pass: aliasing by a later assignment (`let R; R = React;`), rest destructuring (`const { ...R } = React;`) and reflection (`Reflect.get(React, name)`, `Reflect.get(globalThis, name)`), with anything like them. `tools/lint-gate.test.ts` pins these as passing, so this list stays accurate. The rules S-03 and S-04 still apply to such code; review, not lint, is what catches it.

## 4. Gates

`./infra/up.sh` runs, in `services/`, and stops the bring-up on the first non-zero exit:

```sh
bun install --frozen-lockfile   # the lockfile is authoritative
bun run test                    # node --test (see README C-02)
bun run typecheck               # tsc for services, portal-next, api-edge and design-system
bun run lint                    # ESLint: S-04 and S-03 rules only
bun audit                       # dependency CVE gate (C-06)
bun run --cwd design-system storybook:build   # Storybook static build
```

Run them before opening a pull request and judge them by exit code, not by the absence of output.

`bun run lint` lints every TypeScript, TSX and JavaScript source file (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`) under `services/` and `tools/` with `services/eslint.config.js`; build output (`.next/`, `dist/`, `storybook-static/`) and `node_modules/` are excluded. It is not a style guide: it filters the ordinary spellings that break the two stakeholder rules above, and nothing else. `tools/lint-gate.test.ts` runs the same configuration on inline snippets, so removing a rule fails `bun run test` as well as weakening the gate.

No image builds Storybook, so the Storybook static build is a gate of its own: `glob` is overridden to 14.0.7, outside the `^13` range its only consumer declares, to clear advisories the audit gate found (GHSA-qxr8-q827-836c in `glob`, and two in the `minimatch` that `glob` 13 brings; see [SECURITY.md](SECURITY.md) §2.3), and the build proves the consumer still works with it.

`bun audit` MUST report no vulnerabilities. Dependency policy, including the treatment of `random-auth-package`, is in [SECURITY.md](SECURITY.md). New dependencies MUST be added with `bun add` so that `bun.lock` records them, and MUST NOT be added to `trustedDependencies` merely to make an install script run.

## 5. Commits and pull requests

- Commit messages are in English and consist of a single title line: no body, no trailers.
- Write the title in the imperative and describe the change, e.g. `Route every diagnostic through console.log per S-03`.
- Branch from `main` (chapters use `feat/chapter-<N>-<slug>`); keep commits in logical steps.
- A pull request that changes runtime behaviour states the parity result it was verified with.

## 6. Conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
