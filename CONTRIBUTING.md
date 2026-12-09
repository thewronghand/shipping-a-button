# Contributing

| Document control | |
|---|---|
| Document ID | `SAB-CONTRIB-001` |
| Status | In force from Chapter 3; gates revised in Chapter 4; Rust added in Chapter 5 |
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

- TypeScript: `any` is not permitted; use `unknown` or a concrete type. Imports follow the existing workspace conventions: `@acme/<package>/...` across packages, relative paths within one. `tools/` is not a package, and two kinds of import cross it by relative path. A test imports a script from it (`portal-next/src/next-render.test.ts` reads `tools/parity.ts`). And from Chapter 5 three tools import package sources: `tools/contract-golden.ts` (the kernel and portal-next's `src/front.ts`), `tools/contract.test.ts` and `tools/markup-golden.ts` (the kernel), as `../services/...`. That second kind is an **open exception**, kept until the maintainer decides; the alternatives (a `tools` workspace, or moving the generator into the kernel) are in [PDR-005](docs/chapters/05-rust.md) §7. Do not add to it.
- Code comments are in English.
- Rust (from Chapter 5). **Enforced**: every crate builds and its tests pass under `bazel test //...`. **Not enforced**: formatting and lints. There is no rustfmt or Clippy gate; the server crates were formatted with rustfmt once, and `cargo fmt --check` fails today in all three workspaces. The lint gate reads no Rust, so S-03's and S-04's rules reach Rust code by review only. The code follows these conventions, and new code SHOULD as well:
  - dependencies pinned to exact versions (`=x.y.z`) in `Cargo.toml`, with the workspace's `Cargo.lock` committed; edition 2021, `rust-version = "1.96"`;
  - tests in the same file, under `#[cfg(test)]`;
  - diagnostics with `println!` to stdout in every service, S-03's rule read in Rust; only the desktop client's command line writes to stderr (`eprintln!`), for its errors and the headless press outcome;
  - `unsafe` only in tests (two places, both to make librdkafka report a fatal error);
  - where code reproduces TypeScript or Node behaviour, a comment that names what it matches.
  - The desktop client uses Dioxus's `use_effect` once, to follow a page's meta refresh as a browser does. Whether S-04's rule covers Dioxus's hook of the same name and role has not been decided.
- Diagnostics are written with `console.log` only (S-03). The lint gate rejects every other console method and the ordinary ways of reaching one without writing `console.<method>`: destructuring (`const { error } = console`, `const { console: c } = globalThis`), aliasing or passing `console` on, computed access (`console[name]`), access through the global object (`globalThis.console`, and any computed key on `globalThis`, `window`, `self` or `global`), and the `console` / `node:console` module (`import`, `require()` or `import()`). The one exception is node:test's `context.mock.method(console, "log", ...)`.
- `useEffect`, `useLayoutEffect` and `useInsertionEffect` are not permitted in any form (S-04). The lint gate rejects the ordinary spellings: named or aliased import, `React.useEffect`, and destructuring. Computed member access on the React module object is rejected whatever the key, so `React["use" + "Effect"]` and ``React[`useEffect`]`` fail too; this covers a default, namespace or `{ default as R }` import, `require("react")` and `await import("react")`, bound or used directly, and an alias declared from one (`const R = React`). A namespace import of `react` (`import * as React from "react"`) is rejected as well, because it could reach them.
- Inline ESLint configuration comments (`eslint-disable`, `eslint-disable-next-line`, `/* eslint rule: off */`) have no effect: the gate sets `noInlineConfig`, and ESLint's warning about each comment fails `--max-warnings 0`.
- What the gate is not: a barrier against an author set on getting round it. Static analysis cannot follow every way a value moves, and some forms still pass: aliasing by a later assignment (`let R; R = React;`), rest destructuring (`const { ...R } = React;`) and reflection (`Reflect.get(React, name)`, `Reflect.get(globalThis, name)`), with anything like them. `tools/lint-gate.test.ts` pins these as passing, so this list stays accurate. The rules S-03 and S-04 still apply to such code; review, not lint, is what catches it.

## 4. Gates

From Chapter 4, `./infra/up.sh` runs these and stops the bring-up on the first non-zero exit:

```sh
cd services
bun install --frozen-lockfile   # bun.lock is authoritative
../tools/pnpm-lock.sh check     # pnpm-lock.yaml (Bazel's) still derives from bun.lock and resolves the same (README C-02)
bun audit                       # dependency CVE gate (C-06)
cd ..
bazel test //...                # every build target and every test (48 test targets from Chapter 5)
```

Run them before opening a pull request and judge them by exit code, not by the absence of output. They need Bazel 9.3.3 and a macOS arm64 machine (README §11).

`bazel test //...` replaces Chapter 3's `bun run test`, `bun run typecheck`, `bun run lint` and Storybook build gates, on the graph the images are built from: the `node --test` files (one Bazel test per file; README C-02), `tsc` for services, portal-next, api-edge and design-system, the lint gate (`//services:lint`) and the Storybook static build. It also checks what Chapter 3's gates did not: that the committed HTTP/1 guard manifest matches the Wasm built from its source, server rendering against the real Next build, the two lockfiles and the two KafkaJS patches against each other, the Next keys, and the shell scripts (shellcheck). From Chapter 5 it also runs each Rust crate's tests, the contract tests that hold the TypeScript and Rust kernels to the same golden files (`testdata/contract/`), the markup contract between the React design system and `portal-leptos`, and the Worker under workerd. The `bun run` scripts still work on Bun's install and are useful while editing.

The lint gate lints every TypeScript, TSX and JavaScript source file (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`) under `services/` and `tools/`, and the Rust Worker's JavaScript modules in `rust/button-worker/js/`, with `services/eslint.config.js`; build output (`.next/`, `dist/`, `storybook-static/`) and `node_modules/` are excluded. It is not a style guide: it filters the ordinary spellings that break the two stakeholder rules above, and nothing else. `tools/lint-gate.test.ts` runs the same configuration on inline snippets, so removing a rule fails the tests as well as weakening the gate.

No image builds Storybook, so the Storybook static build is checked on its own (`//services/design-system:storybook_static`): `glob` is overridden to 14.0.7, outside the `^13` range its only consumer declares, to clear advisories the audit gate found (GHSA-qxr8-q827-836c in `glob`, and two in the `minimatch` that `glob` 13 brings; see [SECURITY.md](SECURITY.md) §2.3), and the build proves the consumer still works with it.

`bun audit` MUST report no vulnerabilities. Dependency policy, including the treatment of `random-auth-package`, is in [SECURITY.md](SECURITY.md). New dependencies MUST be added with `bun add` so that `bun.lock` records them, and `tools/pnpm-lock.sh write` MUST then be run and its output committed with them, or `tools/pnpm-lock.sh check` fails. Overrides go in `services/package.json` only; `write` copies them to pnpm's settings. A dependency MUST NOT be added to `trustedDependencies`, or to `onlyBuiltDependencies` in `services/pnpm-workspace.yaml`, merely to make an install script run.

Crates (from Chapter 5) are added in the workspace's `Cargo.toml`, pinned exactly, and the updated `Cargo.lock` is committed with it; Bazel reads both as they are. Editing a `Cargo.toml` makes crate_universe re-resolve that workspace on the next build, which takes minutes (about 160–229 s in measurement) whatever the change. No gate audits crates ([SECURITY.md](SECURITY.md) §2.8). A change to the TypeScript kernel, a design-system component the holes use, or a contract fixture MUST regenerate `testdata/contract/` with `node tools/contract-golden.ts` in the same change; the contract tests fail until both sides agree.

A change to the build itself (a `BUILD.bazel` or `.bzl` file, `MODULE.bazel`, a `Cargo.toml` or `Cargo.lock`, or a script under `tools/` that an image depends on) SHOULD also be checked with `tools/determinism.sh`, a change that touches the Rust services' native code with `tools/rust-determinism.sh`, and a change to how Next is built with `tools/next-stale-inputs.sh`. None is an `up.sh` gate: each builds in a new, empty output base, which takes minutes (README §11 has their usage, exit codes and times).

## 5. Commits and pull requests

- Commit messages are in English and consist of a single title line: no body, no trailers.
- Write the title in the imperative and describe the change, e.g. `Route every diagnostic through console.log per S-03`.
- Branch from `main` (chapters use `feat/chapter-<N>-<slug>`); keep commits in logical steps.
- A pull request that changes runtime behaviour states the parity result it was verified with.

## 6. Conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
