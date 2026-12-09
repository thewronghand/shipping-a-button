# shipping-a-button

> **One button. Every stakeholder. Total alignment.**

| Document control | |
|---|---|
| Document ID | `SAB-README-001` |
| Classification | PUBLIC (regrettably) |
| Version | 0.1.0-draft |
| Status | Pre-Alignment |
| Owner | Office of the Chief Button Officer |
| Executive Sponsor | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=524s"><img src="docs/assets/stakeholders/ceo.png" width="48" height="48" alt="Executive Sponsor"></a> Initiated the programme after reading a tweet |
| Review cadence | Whenever someone has an opinion |
| Supersedes | A two-day estimate |

---

## Table of Contents

0. [Executive Summary](#0-executive-summary)
1. [Provenance](#1-provenance)
2. [Normative Language](#2-normative-language)
3. [Governing Principles](#3-governing-principles)
4. [The Deliverable](#4-the-deliverable)
5. [Stakeholder Advisory Register](#5-stakeholder-advisory-register)
6. [Compromise Register](#6-compromise-register)
7. [Projected Complexity Cascade](#7-projected-complexity-cascade)
8. [Delivery Roadmap](#8-delivery-roadmap)
9. [Quarterly Button Delivery Metrics](#9-quarterly-button-delivery-metrics)
10. [Long-Range Strategic Horizon](#10-long-range-strategic-horizon)
11. [Operating Instructions](#11-operating-instructions)
- [Appendix A — Glossary](#appendix-a--glossary)
- [Appendix B — Disclaimers](#appendix-b--disclaimers)

---

## 0. Executive Summary

A chief executive requested a simple dashboard with one button and allotted two days.

This repository delivers that dashboard while **accepting, without exception, every piece of architectural, operational and regulatory guidance** offered to the developer in the source material — graph databases, a message topic per user interaction, a service mesh, three JavaScript runtimes, two Rust UI frameworks, a Java money service, a Bazel monorepo, SAML single sign-on, per-button access control, hover-level audit logging, and, ultimately, a Lisp DSL that compiles to YAML.

The functional scope never changes. Only the architecture does.

The dashboard is therefore not the product. **The product is the measurement of what each piece of advice cost** — and, more importantly, the record of how each over-engineered decision went on to justify the next one.

## 1. Provenance

This programme was initiated in response to the following stakeholder communication:

[![Shipping a button in 2026… by Kai Lentit](https://i.ytimg.com/vi/xE9W9Ghe4Jk/hqdefault.jpg)](https://www.youtube.com/watch?v=xE9W9Ghe4Jk)

*"Shipping a button in 2026…"* by **Kai Lentit** ([programmers are also human](https://www.youtube.com/@programmersarealsohuman5909)). Watch it first; this document assumes you have.

This project is an independent homage. It is not affiliated with, endorsed by, or reviewed by the creator. All advice below is paraphrased; for the original delivery, timing and costumes, see the video.

## 2. Normative Language

The key words **MUST**, **MUST NOT**, **SHALL**, **SHOULD** and **MAY** in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

In addition, the following key words are defined for the purposes of this programme:

| Key word | Meaning |
|---|---|
| **AT SCALE** | Applicable to at least 200,001 users, irrespective of how many users exist. |
| **OBVIOUSLY** | Asserted by a stakeholder without supporting evidence. Binding. |
| **LATER** | A commitment that SHALL be recorded in the roadmap and MAY be honoured. |

## 3. Governing Principles

**P-1. Principle of Total Acceptance.**
Every piece of advice in scope MUST be implemented as stated. A desire to reduce scope, however reasonable, is not a ground for compromise; it is the phenomenon under observation.

**P-2. Permissible Grounds for Compromise.**
A piece of advice MAY be adapted if, and only if:
1. it cannot be satisfied simultaneously with another piece of advice when both are read literally; or
2. satisfying it requires money or a third-party account.

Every adaptation SHALL be entered in the [Compromise Register](#6-compromise-register).

**P-3. Invariance of Functional Scope.**
The deliverable defined in §4 MUST remain identical across all chapters. Features SHALL NOT be added or removed. Only architecture changes, so that measurements remain comparable.

**P-4. Frozen Baseline.**
Chapter 0 is the control group. After its completion it MUST NOT be modified or instrumented, save to correct a defect in the baseline itself — in which event all chapters SHALL be re-measured.

**P-5. Numerical Fidelity.**
A chapter is complete only when, given the same seed, it produces the **same figures** as the baseline. A chapter that produces different numbers has not shipped the button; it has shipped an opinion.

## 4. The Deliverable

A merchant-facing settlement reporting portal for **Acme Payments**, a fictional payment service provider.

### 4.1 Functional requirements (invariant)

| ID | Requirement |
|---|---|
| FR-1 | Settlement summary for a selected period: transaction total, fee total, expected payout. |
| FR-2 | Daily table: transaction count, amount, fees and payout per day. |
| FR-3 | **The Button.** Download the settlement statement as CSV. |
| FR-4 | A panel reporting how many times FR-3 has been pressed. The infrastructure built for the button SHALL be used to count the button. |
| FR-5 | An API serving FR-1 to FR-4. |

### 4.2 Data

All data is synthetic, generated deterministically from a fixed seed. No real company, merchant or transaction is represented.

```
Distributor
 └─ Agency
     └─ Merchant                 ← tenant; unit of portal login
         ├─ Transaction          amount, method, approved/cancelled, timestamp
         │   └─ Fee              rate (basis points), amount
         └─ Settlement           date, transaction total, fee total, payout
```

Monetary amounts are integers in the minor unit. Rates are integers in basis points. Floating point is not permitted anywhere money is concerned, a position on which every stakeholder, unusually, agrees.

### 4.3 Reference rendering

As delivered by Chapter 0. Later chapters SHALL render the same figures; they MAY render them less legibly.

<img src="docs/assets/screenshots/ch0-baseline.png" width="720" alt="Chapter 0: settlement summary, the Button, the press counter and the daily breakdown for a fictional merchant">

## 5. Stakeholder Advisory Register

*Also known internally as "this guy".*

Stakeholders are identified by register number. Select a portrait to view the stakeholder in the source material (see §5.2).

| Ref | Portrait | Domain | Advice (paraphrased) | Chapter | Status |
|---|---|---|---|---|---|
| S-01 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=30s"><img src="docs/assets/stakeholders/s-01.png" width="48" height="48" alt="S-01"></a> | Architecture | Ask whether it scales before anything exists. Adopt graph databases (Neo4j **and** Dgraph), microservices, a bounded context for the button, a Kafka topic per interaction, event-sourced edges, and a service mesh with mTLS. Plan for user 200,001. | 1 | ✅ Accepted |
| S-02 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=66s"><img src="docs/assets/stakeholders/s-02.png" width="48" height="48" alt="S-02"></a> | Stack & runtime | Question the choice of plain Next.js. Expect every choice to be obsolete within weeks. Use streaming SSR, partial pre-rendering and the edge runtime. Node is fine; Bun is recommended; Cloudflare Workers are what they actually use. | 2 | ✅ Accepted |
| S-03 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=124s"><img src="docs/assets/stakeholders/s-03.png" width="48" height="48" alt="S-03"></a> | Growth | Serverless. Design system. WebGPU. `console.log()`. Install an authentication package of unspecified provenance. Later: A/B testing, targeting rules, global rollout, kill switch, feature flags. | 3, 8 | ✅ Accepted *(Chapter 3 part shipped; the later part is Chapter 8's)* |
| S-04 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=149s"><img src="docs/assets/stakeholders/s-04.png" width="48" height="48" alt="S-04"></a> | Open source | Publish it for transparency and community. Remove all `useEffect`. Provide documentation and a README. | 3 | ✅ Accepted *(you are reading it; see also [LICENSE](LICENSE), [CONTRIBUTING](CONTRIBUTING.md), [SECURITY](SECURITY.md) and the [API reference](docs/api.md))* |
| S-05 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=172s"><img src="docs/assets/stakeholders/s-05.png" width="48" height="48" alt="S-05"></a> | Build | Monorepo, but not with beginner tooling: Bazel. Optimise the Docker layer cache. Dashboards deserve deterministic builds too. | 4 | ✅ Accepted *(shipped in Chapter 4; with Bazel there is no Dockerfile, so the layer cache is read as Bazel's image layers (C-16), and builds are deterministic on one build machine with its secret; see [PDR-004](docs/chapters/04-build.md))* |
| S-06 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=191s"><img src="docs/assets/stakeholders/s-06.png" width="48" height="48" alt="S-06"></a> | Rust | Rewrite in Rust before starting. Use Leptos. No — Dioxus Native, on the GPU. Nightly broke; back to Leptos. Write your own framework, then your own operating system. Do not look at the benchmarks. | 5 | ✅ Accepted *(shipped in Chapter 5: the services and the statement Worker rewritten in Rust, Leptos rendering the portal's page holes inside Next.js, and a Dioxus Native desktop client; see [PDR-005](docs/chapters/05-rust.md))* · 🗂 Own framework excluded · 📅 OS deferred to 2030 |
| S-07 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=241s"><img src="docs/assets/stakeholders/s-07.png" width="48" height="48" alt="S-07"></a> | Heritage | One Perl script and a cron job would have sufficed in 1997. No containers. No YAML. Regular expressions. | 0 | ✅ Accepted *(as the control group)* |
| S-08 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=262s"><img src="docs/assets/stakeholders/s-08.png" width="48" height="48" alt="S-08"></a> | AI tooling | Concerns the choice of coding tools rather than the system built. | — | ⛔ Out of scope |
| S-09 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=293s"><img src="docs/assets/stakeholders/s-09.png" width="48" height="48" alt="S-09"></a> | Editor & input | Concerns editors, keyboard firmware and layouts rather than the system built. *Identity reconciliation: appears to be S-05, who holds equally strong views on build systems and keyboards.* | — | ⛔ Out of scope |
| S-10 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=334s"><img src="docs/assets/stakeholders/s-10.png" width="48" height="48" alt="S-10"></a> | Observability | Logs, metrics, traces, profiles, synthetics, RUM and APM. Paging. An alert for when the CPU considers spiking, and an alert for that alert. End-to-end tracing. OpenTelemetry. A load balancer. Later: a dependency policy violation. *Identity reconciliation: appears to be S-01, attending a different meeting.* | 6 | ✅ Accepted |
| S-11 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=403s"><img src="docs/assets/stakeholders/s-11.png" width="48" height="48" alt="S-11"></a> | Compliance | SAML SSO, not social login. SCIM provisioning. RBAC per button. Audit logs of who viewed, who exported and who hovered. Retention: 90 days, 7 years, forever. Acceptance criteria. A roadmap. | 7 | ✅ Accepted *(see §8 and §10)* |
| S-12 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=435s"><img src="docs/assets/stakeholders/s-12.png" width="48" height="48" alt="S-12"></a> | Delivery process | Concerns ticketing, estimation and ceremonies rather than the system built. | — | ⛔ Out of scope |
| S-13 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=463s"><img src="docs/assets/stakeholders/s-13.png" width="48" height="48" alt="S-13"></a> | Enterprise | Tenant allowlists. Java, for serious money movement. `BigDecimal`. Annotations. One application YAML. Factories that provide factories. A test suite. | 8 | ✅ Accepted |
| S-14 | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk&t=508s"><img src="docs/assets/stakeholders/s-14.png" width="48" height="48" alt="S-14"></a> | Portfolio strategy | Concerns the programme's continued existence rather than the system built. | — | ⛔ Out of scope |
| D | <a href="https://www.youtube.com/watch?v=xE9W9Ghe4Jk"><img src="docs/assets/stakeholders/d.png" width="48" height="48" alt="D"></a> | The developer | Having rejected all opinions, write a Lisp DSL that compiles to YAML. | 9 | ✅ Accepted |

**Status legend** — ✅ Accepted · 🔀 Compromised (see §6) · ⛔ Out of scope · 🗂 Excluded by programme decision · 📅 Deferred to the Long-Range Strategic Horizon

### 5.1 Scope exclusions

Advice concerning *how the system is built* (tools, input devices, process) or *whether it continues to exist* is excluded. This register governs *what is built*.

### 5.2 Portraits

Portraits are small stills from the source material, cropped to identify each stakeholder and linked back to the video. Where one individual appears under more than one register number, the register records this as an identity reconciliation rather than merging the entries; each entry corresponds to a distinct body of advice and a distinct chapter.

## 6. Compromise Register

Under P-2, most apparent conflicts resolve into acceptance: S-01 mandated microservices, so stakeholders competing for the same slot each receive a service of their own.

| ID | Conflict | Resolution | Ground |
|---|---|---|---|
| C-01 | Rust vs Java vs TypeScript backends | Separate services; all three are used. *(From Chapter 5 the six services and the statement Worker are Rust; TypeScript remains in the two Next.js apps, the design system and the tools; Java is Chapter 8's.)* | Resolved by acceptance (S-01) |
| C-02 | Node vs Bun vs Workers; partial prerendering vs the edge runtime | All three runtimes are used. Bun is the package manager and script runner (`bun install`, `bun.lock`, `bun run`); the test suite still runs under `node --test`, because Bun's own runner passed only 7 of 23 (16 failed, 10 errors). Node 24 runs the server-side rendering of both Next.js apps and every Chapter 1 service. A Worker under workerd sits in front of statement downloads (the button's CSV route), not the JSON API. Next.js 16.5.0 refuses a route `runtime` setting in an app with partial prerendering (`cacheComponents`), so each gets its own app: `portal-next` (partial prerendering and streaming SSR) and `api-edge` (every FR-5 route handler on `runtime = 'edge'`, which self-hosted Next runs in a `vm` sandbox inside the Node process). See [Chapter 2](docs/architecture/chapter-2.md). From Chapter 3 `api-edge` is also serverless (S-03): the same app and runtimes, deployed as a Knative Service that scales to zero. See [Chapter 3](docs/architecture/chapter-3.md). From Chapter 4 Bazel builds and tests everything (S-05), and its JavaScript rules (rules_js) read pnpm's lockfile, not Bun's. Bun stays the package manager and `services/bun.lock` stays authoritative; `services/pnpm-lock.yaml` is derived from it by `tools/pnpm-lock.sh write` (`bun install --yarn`, then `pnpm import` with pnpm 10.34.9, which `bun.lock` itself pins by integrity). pnpm resolving on its own chose other patch versions within range (9 entries only in `bun.lock`, 10 only in its lockfile); the import path keeps every version Bun chose. `infra/up.sh` runs `tools/pnpm-lock.sh check` before any build: regenerating must give the committed files, and `tools/lockfiles.ts` compares the two lockfiles directly: the same 449 packages by name, version and integrity, the same 614 dependency edges, the same overrides in `package.json`, `bun.lock`, `pnpm-workspace.yaml` (generated from `package.json`) and `pnpm-lock.yaml`, and the same 71 peer edges but four known differences, pinned with their reasons: `debug@3.2.7` and `debug@4.4.3` find the optional peer `supports-color@7.2.0` only in Bun's hoisted layout, and pnpm links a second copy of `@napi-rs/wasm-runtime@1.2.7` to the nested `@emnapi/core` and `@emnapi/runtime@1.11.0` for a wasm32-only optional package that neither the host nor any image installs. The tests still run under `node --test`, now as one Bazel `js_test` per file. See [Chapter 4](docs/architecture/chapter-4.md#two-lockfiles). From Chapter 5 the Chapter 1 services are Rust binaries and the Worker is Rust compiled to WebAssembly, so Node runs only the two Next.js apps, and Bazel no longer fetches Bun (the Worker has no bundle); Bun remains the package manager of what is still TypeScript. See [Chapter 5](docs/architecture/chapter-5.md). | Resolved by acceptance (S-02) |
| C-03 | Neo4j vs Dgraph | Both. | Resolved by acceptance (S-01) |
| C-04 | Leptos vs Dioxus Native | They do not compete: Leptos serves the web portal; Dioxus Native serves a desktop client of the same dashboard. From Chapter 5, Leptos renders the web portal's three page holes (summary, daily table, counter) on the server, inside Next.js, which keeps partial prerendering and streaming (S-02). The Dioxus Native client runs on macOS arm64 and reads only the public API (FR-5); its button asks where to save before it requests the statement, so a cancelled dialog is not a press. The API has no fee rate, so the client derives the rate from a period's figures and shows it only when exactly one whole number of basis points fits; for a period with no transactions it says the rate cannot be derived, where Chapter 0 shows the merchant's rate. The seeded data has no such period. See [Chapter 5](docs/architecture/chapter-5.md#the-desktop-client). | Resolved by acceptance (S-06) |
| C-05 | "No containers, no YAML" vs Docker, Kubernetes and an application YAML | The Perl batch runs on the host under cron, outside any container, with no YAML. | P-2 (1) |
| C-06 | Unvetted auth package vs dependency policy vs SAML | The package is installed, MUST pass a CVE audit gate, and SAML is layered on top. From Chapter 3: `random-auth-package@0.2.0` is a dependency pinned by integrity in `bun.lock`, read as source before installation, **never imported**, and its `postinstall` is blocked by Bun's default; `bun audit` runs in `infra/up.sh` with no allowlist and fails the bring-up on any advisory. From Chapter 4 Bazel's rules_js installs the same tree from `pnpm-lock.yaml` with `onlyBuiltDependencies: []`, so it runs no install script either, this package's included. SAML arrives in Chapter 7. See [SECURITY.md](SECURITY.md) §2. | Resolved by acceptance (S-03, S-10, S-11) |
| C-07 | Paging service | Free webhook-based alerting. Alert rules are implemented in full. | P-2 (2) |
| C-08 | Commercial identity provider | Local Keycloak as SAML IdP. | P-2 (2) |
| C-09 | Cloudflare Workers deployment | The Worker is not deployed to Cloudflare. It runs under `workerd serve` (workerd 1.20261202.1, the open-source runtime behind Cloudflare Workers, pinned by integrity in `bun.lock`) in a pod in the local cluster, behind the mesh like every other workload. `wrangler dev` is not used either: it adds `CF-Worker` and `Accept-Encoding` to upstream requests, which `workerd serve` does not. Deployment to Cloudflare remains optional and is not measured. From Chapter 5 the Worker is Rust (workers-rs 0.9.0) compiled to WebAssembly; the same workerd runs it. | P-2 (2) |
| C-10 | Commercial APM | Open-source stack fed by OpenTelemetry. | P-2 (2) |
| C-11 | S-01's button-hover interaction is observable only in the browser; S-07's Chapter 0 rejects every non-GET before routing. | Add only `POST /i/button-hovered` (204 for valid beacons; 400/413 for invalid payloads). GET on every `/i/*` remains 404; other methods and POST on every other `/i/*`, including `/i/page-viewed`, `/i/period-selected` and `/i/button-pressed`, remain 405 when accepted by the ingress codec (C-13). Portal derives page views and period selections from successful HTML GETs. None of these events count as presses. | P-2 (1): S-01 and S-07 cannot both be satisfied literally for hover |
| C-12 | S-01's service mesh and S-07's baseline semantics cannot both be satisfied literally for rejected fragment-bearing request targets. | Raw `GET /m/M001/2026-07.html#frag` and `GET /m/M001/2026-07.csv#frag` return gateway 400 instead of Chapter 0's 404; both have press delta 0. The gateway rejects every literal `#` in a target, including `/m/M001/2026-07.{html,csv}?q=x#frag`: Chapter 0 discards that query and returns 200 (CSV +1 press), whereas Chapter 1 returns 400, +0. Absolute-form `GET http://127.0.0.1:8098/m/M001/2026-07.{html,csv}` and `GET http://evil.example/m/M001/2026-07.{html,csv}` are rejected with 404 and delta 0, preserving Chapter 0; dot segments, repeated slashes and escaped slashes also retain 404. See [the mesh contract](docs/architecture/chapter-1.md#where-the-mesh-changed-the-contract). | P-2 (1) |
| C-13 | S-01's Istio mesh HTTP/1 codec and S-07's permissive request parser differ for Host-less HTTP/1.1, unrecognized method tokens and a client that half-closes its connection. | With Istio 1.31.2 (Envoy 1.39), raw `GET /api/periods.json HTTP/1.1` and `GET /m/M001/2026-07.html HTTP/1.1` without Host: Chapter 0 **200/+0**, Chapter 1 **400/+0**. Raw `GET /m/M001/2026-07.csv HTTP/1.1` without Host: Chapter 0 **200/+1**, Chapter 1 **400/+0**. Each of `FOO` and lowercase `get`, targeting either `/m/M001/2026-07.csv` or `/missing`, over either HTTP/1.0 or HTTP/1.1 with Host: Chapter 0 **405/+0**, Chapter 1 **400/+0**. Envoy's supported HTTP/1 options provide no HTTP/1.1 default authority or custom-method admission; its `allow_custom_methods` field is hidden and marked work in progress. See [version-specific evidence](docs/architecture/chapter-1.md#where-the-mesh-changed-the-contract). HTTP/1.0 GETs with or without Host are enabled and preserve Chapter 0's status and press delta. **Half-close (registered in Chapter 3; present since Chapter 1).** A client that half-closes its connection (sends FIN) immediately after a complete request gets no response: the ingress Envoy has no downstream half-close support and closes the connection with zero bytes, counting nothing (**closed/+0**), where Chapter 0 answers normally (**200/+0**; **200/+1** for a CSV), over HTTP/1.0 and HTTP/1.1 alike. Only this immediate FIN is pinned. A FIN after the gateway has finished the response gets the normal response, and a FIN in between can close with zero bytes after the request was already forwarded upstream, so a CSV could count +1 with no bytes received (inferred, not probed). In Envoy v1.39.0, `ConnectionImpl::onReadReady` turns a downstream end of stream into a close unless a network filter enables half-close; the HTTP connection manager never does, and neither Istio nor the Wasm ABI can. Only a native dynamic module could, which was rejected: unsandboxed native code at the edge, an ABI pinned to one Envoy commit, and a new toolchain download. The gateway configuration is unchanged since Chapter 1's round 6; the behaviour was found during Chapter 3's review. See [Chapter 3](docs/architecture/chapter-3.md#what-changed-in-the-contract). | P-2 (1): S-01 and S-07 cannot both be satisfied literally for these request forms |
| C-14 | S-01's mesh parser and S-07's deliberately lenient parser cannot both be reproduced literally for malformed or non-origin-form input. | Chapter 0's parser is deliberately lenient (it reads only the request line and never parses headers); malformed input and request forms other than origin-form (asterisk-form, authority-form) are outside the reproduced contract. Known cases are listed below. Well-formed oversized headers and unsupported HTTP versions are contract cases, not C-14 exceptions. | P-2 (1) |
| C-15 | S-02's streaming SSR with Next.js and S-07's Chapter 0 framing and route contract cannot both be satisfied literally. | Streamed HTML pages (200 `text/html`) are framed `Transfer-Encoding: chunked` to HTTP/1.1 clients and close-delimited to HTTP/1.0 clients instead of `Content-Length`; JSON, CSV, redirects and every error response keep `Content-Length`. A page hole (settlement or counter read) that fails **after** the 200 head was flushed yields a truncated 200 instead of Chapter 1's 502: an HTTP/1.1 client can detect it (no terminating chunk), an HTTP/1.0 client cannot (clean close). Measured through Envoy on the round 2 deployment with settlement's daily read aborted: HTTP/1.0 **200**, close-delimited, no `</html>`, FIN; HTTP/1.1 **200**, chunked, no terminating chunk, FIN. A hole that fails before the head was committed (Node's `headersSent`; Next 16.5.0 commits it with `flushHeaders()` on its first body chunk) still gets Chapter 1's 502. The hover beacon script sits at the end of the page content instead of just before `</body>`: React writes only `</body></html>` after the last Suspense boundary, and a beacon placed after the footer ran at byte 1,903, before `class="button"` at byte 10,984, so it found no button ([byte positions](docs/architecture/chapter-2.md#what-is-prerendered-and-what-streams)). GET of Next's client assets returns **200** where Chapter 0 answers 404, because S-02's Next.js App Router needs its client runtime to hydrate. The allow-list is exactly the files the build wrote under `portal-next/.next/static`, read at start and matched on the raw path: `/_next/static/chunks/<hash>.{js,css}` and `/_next/static/<build id>/{_buildManifest,_clientMiddlewareManifest,_ssgManifest}.js` (11 files in the Chapter 3 build, 9 in Chapter 2's; Chapter 3 added the design system's style sheet and the chunk of Next's built-in `_global-error` page). They carry `Content-Type`, `Content-Length` (the file size), `Cache-Control: public, max-age=31536000, immutable` and `Connection: close`; the query is ignored as on every route. Every other `/_next/*` path (unknown hashes, `/_next/data`, `/_next/image`, dot segments, encoded variants, case-changed file names or prefix, trailing slash) stays 404, and every non-GET method stays 405. Parity fetches through the ingress every file a page references plus the three manifests (by the build ID the pages carry), 10 of the 11 today. With `--static-dir` (the deployed image's files) it also requires exactly one more build file that no page or manifest references, identifies it by content as the `_global-error` chunk, fetches it like the rest, and asserts that the fetched set equals the build's file list; any other unreferenced output fails until it is registered here. All 11 are served 200, because the allow-list is the build's file list (final Chapter 3 run: deployed at `ec35f1c`, parity tools at that commit, cold and warm, 256 cases). It measures press delta 0 across these requests. See [Chapter 2](docs/architecture/chapter-2.md#not-satisfied-literally--open-items). From Chapter 5 the holes' HTML comes from `portal-leptos`, one hop further: settlement or counter failing for `portal-leptos`, or `portal-leptos` failing or answering after portal-next's 10 s, also ends a page as a truncated 200, and with no ready `portal-leptos` a period page answers 503 before its head. Each hole's markup sits inside a `<div style="display:contents">`. `tools/fault-probe.ts --expect truncated` and `--expect 503` check these ([Chapter 5](docs/architecture/chapter-5.md#the-leptos-holes)). | P-2 (1): S-02 and S-07 cannot both be satisfied literally for streamed pages and the client runtime |
| C-16 | S-05's Bazel monorepo and S-05's "optimise the Docker layer cache" cannot both be satisfied literally: Bazel's image rules build OCI images without a Dockerfile, which leaves no Docker layer cache to optimise. | Bazel (rules_oci) builds all nine images on the bases Chapters 1–3 pinned, and `services/Dockerfile` and `.dockerignore` are deleted. The advice is read at the level of the image layers: each image is its base, then a dependency layer (`node_modules`, the Worker's Debian packages, the workerd binary), then the application's own files, and what is measured is how many layers, and how many bytes, a one-line change rebuilds, against Chapter 3's Dockerfile. A comment line in one service's source: 1 new layer of 93,318 B, shared by the six Node service images (Chapter 3: 20 new layers, 43.1 MB). A comment in the patched kafkajs line: 4 new layers, 22.3 MB (Chapter 3: 26, 56.2 MB). The saving stops at the build: on every run, whatever changed, `infra/up.sh` loads all nine images, about 767 MB, from the host into Docker and again into kind; Chapter 3 built them inside Docker and sent them once, into kind. See [Chapter 4](docs/architecture/chapter-4.md#image-layers). From Chapter 5 there are ten images, and the six service images and `portal-leptos` are the Debian base and one Rust binary (ingest also its seeded input data), with no dependency layer to keep apart: a comment line appended to a service's source rebuilt the binary to the same bytes and changed no layer, and a feature added to `serde_json` in `Cargo.toml` gave seven images a new layer (14.1 MB) after minutes of crate re-resolution. `up.sh` now sends ten images, 490 MB, twice ([Chapter 5](docs/architecture/chapter-5.md#image-layers)). | P-2 (1): Bazel's images have no Dockerfile |

The required boundary is well-formed HTTP/1.x requests (RFC 9112 origin-form with a version): reproduce Chapter 0's status, statement bytes and press delta. Malformed input is not chased byte by byte; it is registered once. Existing C-11–C-13 remain registered. **Round 5 was deployed and verified on 2026-10-22: parity passed 174 cases with +22 presses; independent review PASS (0 CRITICAL / 0 HIGH).** Round-3 soak: **35 minutes, 0 non-200 / 1,236 requests, 0 Kafka evictions, 0 unmatched responses and 0 restarts**. A fresh soak, measured resources/latency and the 200,001-user run remain outstanding.

Round 5 rejects versions other than 1.0/1.1 before the ingress HTTP codec, ignores every upgrade token at ingress/inbound, suppresses interim 100 responses and restores the raw 8,192-byte header limit. The ingress uses 8 KiB; only inbound sidecars (24 KiB) and Node (32 KiB) reserve forwarding overhead. Deployed parity confirmed 8,191/8,192 (200; CSV +1) and 8,193/8,194/12,000/32,768 (400/+0), with no residual oversized-admission band. **Round 6 is deployed and verified (2026-10-22):** it rejects a leading empty line, isolates guard host-call failures to one connection and makes the embedded Wasm build independent of the checkout path (SHA-256 `579e517a…`, identical from any checkout path). Deployed parity passes 190 cases / +22 with `--downloads 3`; delta review PASS. See [version-specific evidence and implementation](docs/architecture/chapter-1.md#round-5-ingress-envelope). *(Chapter 4 builds the guard with Bazel's rules_rust, the same Rust 1.96.0: SHA-256 `78e1b166…`, the same size and 223 bytes different, because the binary now records its source path as `infra/envoy/http1-guard.rs` instead of `./infra/envoy/http1-guard.rs`. See [Chapter 4](docs/architecture/chapter-4.md#the-wasm-guard).)*

**Chapter 2 keeps the same boundary and every case.** Its final commit (`4772343`) passed deployed parity on 2026-12-04: **190 cases, +22 presses**, with `--static-dir` taken from the deployed portal-next image. The 9 client assets equalled the build's file list; 15 unlisted `/_next` paths returned 404; POST, HEAD and PUT on an asset returned 405; the counter did not move across the asset block. C-15 is Chapter 2's only new entry. See [PDR-002](docs/chapters/02-stack-runtime.md).

**Chapter 3 keeps the same boundary and every case, and adds 66.** Its final parity ran on 2026-12-05 against a deployment of `ec35f1c` with the parity tools at that commit, which include the content-identified `_global-error` chunk check from `bdcd41d`. It passed twice, once with the Knative-served API scaled to zero, so that its first `/api/` request was a cold start, and once with it running: **256 cases, +22 presses** each time, with `--static-dir` from the deployed portal-next image. The measurements in §9 remain those taken at `27d8791`; between the two commits services and infrastructure did not change except `.dockerignore`, which changes only image contents. The new cases are 28 path variants of the two JSON routes (404, as Chapter 0), because `/api/` now passes Knative's activator and queue-proxy, and 38 raw fixtures: 6 half-closes (C-13), and 14 invalid percent-encodings, 12 invalid `Host` characters and 6 `Transfer-Encoding: identity` requests (C-14). The 11 client assets equalled the build's file list. Chapter 3 registers no new entry: it extends C-13, adds three rows to C-14 and updates C-15's file count. See [PDR-003](docs/chapters/03-maintenance.md).

**Chapter 4 keeps the same boundary and every case.** It changes how the images are built, not what they serve. Its final parity ran on 2026-12-08 against a deployment of `3112a02` with the parity tools at that commit: **256 cases, +22 presses**, with `--static-dir` from the deployed portal-next image; the 11 client assets equalled the build's file list. A first attempt, started about 24 s after `infra/up.sh` finished and at load average 12–20, failed on parity's 15 s fetch timeout: its first `/api/` request was a cold start. It was run again with the API revision up. Parity passed again (256 / +22) after the cold-start control described in §9. C-16 is Chapter 4's only new entry. See [PDR-004](docs/chapters/04-build.md).

**Chapter 5 keeps the same boundary and every case.** It changes the language of the services, not what they serve; a period page's holes now sit inside a `display: contents` element, through which parity's extractor reads the same figures. Its final parity ran on 2026-12-09 against a deployment of `78bfc96`: **256 cases, +22 presses**. The run that closed the measurements, on the `5cc7cb2` deployment, had failed: after a build starved the host, hierarchy began answering Neo4j queries with other queries' results ([PDR-005](docs/chapters/05-rust.md) §5.4). The fix was deployed and parity passed. The desktop client is held to the same baseline by `tools/desktop-check.ts`: its 73 screens give the baseline's figures, and each press saves the baseline's statement and is counted once. C-15 gained a hop; Chapter 5 adds no entry.

### C-14 known cases

All GET rows cover `/api/periods.json`, `/m/M001/2026-07.html` and `/m/M001/2026-07.csv` unless stated otherwise. Each cell is **status / press delta**; API and HTML have the same result unless the cell says otherwise. Chapter 0 expectations are checked against an unmodified temporary copy of its parser. The Chapter 1 rows passed deployed parity on 2026-10-22 (round 6), and every row passed Chapter 3's on 2026-12-05. Leading-empty-line rows are listed for completeness: Chapter 1 now **matches** Chapter 0 there (400/+0); only the error body differs. The last three rows were registered in Chapter 3 and measured only there; for Chapters 1 and 2 their cells are inferred from configuration Chapter 3 did not change. The gateway has answered the `Host` and `Transfer-Encoding` rows this way since Chapter 1; the percent-encoding row differs only on `/api/`, where Chapter 3's Knative activator (Go's URL parser) answers before `api-edge`, with a chunked `text/plain; charset=utf-8` body `400 Bad Request`, the only response parity accepts chunked outside a 200 page. Every row is represented by raw socket fixtures in `tools/raw-http.ts`, run by `tools/parity.ts`. Chapter 4 changed no gateway or service configuration beyond image tags, the API's revision name, the bytes of the rebuilt Wasm guard (the same source) and a `generateBuildId` setting in both `next.config.ts` files (it fixes the build ID under Bazel), and every row passed its parity on 2026-12-08; the "Chapters 1–3" columns hold for it too. Chapter 5 changed no gateway configuration beyond image tags and the API's revision name, and every row passed its parity on 2026-12-09; the columns hold for it as well.

| Request form | Chapter 0 API / HTML | Chapter 0 CSV | Chapters 1–3 API / HTML | Chapters 1–3 CSV |
|---|---|---|---|---|
| Version-less `GET <target>\r\n\r\n` | 400 / +0 | 400 / +0 | 200 / +0 | 200 / +1 |
| Leading `\r\n` before `GET <target> HTTP/2.0` (error bodies may differ) | 400 / +0 | 400 / +0 | 400 / +0 | 400 / +0 |
| Query contains byte `0x80`, `0xff` or DEL (`0x7f`) | 200 / +0 | 200 / +1 | 400 / +0 | 400 / +0 |
| Path contains byte `0x80`, `0xff` or DEL (`0x7f`) | 404 / +0 | 404 / +0 | 400 / +0 | 400 / +0 |
| Header line without a colon | 200 / +0 | 200 / +1 | 400 / +0 | 400 / +0 |
| Header value contains NUL (`0x00`), SOH (`0x01`) or DEL (`0x7f`) | 200 / +0 | 200 / +1 | 400 / +0 | 400 / +0 |
| `Content-Length: 0` with `Transfer-Encoding: chunked` | 200 / +0 | 200 / +1 | 400 / +0 | 400 / +0 |
| Target without a leading slash | 404 / +0 | 404 / +0 | 400 / +0 | 400 / +0 |
| Path contains invalid percent-encoding (`%zz`, `%`, `%ZZ`, `%4` appended to each target; also `/api/%` and `/api/%ZZ`) | 404 / +0 | 404 / +0 | 404 / +0; **Chapter 3 API: 400 / +0** (activator) | 404 / +0 |
| `Host` contains `{`, `^`, `"` or `\` (HTTP/1.1) | 200 / +0 | 200 / +1 | 400 / +0 | 400 / +0 |
| `Transfer-Encoding: identity` (HTTP/1.0 and HTTP/1.1) | 200 / +0 | 200 / +1 | 501 / +0 | 501 / +0 |

| Other request form | Chapter 0 | Chapters 1–3 |
|---|---|---|
| `CONNECT /missing HTTP/1.1` | 405 / +0 | 400 / +0 |
| `CONNECT /m/M001/2026-07.csv HTTP/1.1` | 405 / +0 | 400 / +0 |
| `CONNECT host.example:443 HTTP/1.1` | 405 / +0 | 404 / +0 |
| Asterisk-form `OPTIONS * HTTP/1.1` | 405 / +0 | 404 / +0 |

Envoy's supported [`accept_http_10`](https://www.envoyproxy.io/docs/envoy/v1.39.0/api-v3/config/core/v3/protocol.proto#config-core-v3-http1protocoloptions) accepts HTTP/1.0 and version-less input together. Round 5's raw guard rejects explicit unsupported versions while leaving the registered version-less form unchanged. Its CSV remains a press, as recorded above. The round-4 oversized-header rows were misclassified and are removed from C-14: they are well-formed contract inputs returning 400/+0 above 8,192 bytes. Round-5 deployed parity verified these size and version expectations; no new P-2 exception is registered for them.

## 7. Projected Complexity Cascade

The working hypothesis: once a few over-engineered decisions are accepted, the rest stop being optional.

Edges are **projected** (dashed) until a chapter observes them, at which point they are redrawn as **observed** (solid). Nodes nobody projected are added when they appear.

Chapter 1 observed five projected edges and one that nobody had projected: to make the service mesh reproduce Chapter 0's HTTP behaviour exactly, the gateway needed a filter that Envoy's configuration could not express — written in Rust (S-06's chapter, four chapters early), compiled to WebAssembly, and stored as base64 inside YAML (D's chapter, eight chapters early).

Chapter 2 observed none of the projected edges and five that nobody had projected:

- Partial prerendering and the edge runtime cannot share one Next.js app, so the JSON API became a **second Next.js app**, `api-edge`.
- Next's defaults normalise dot segments, `//` and trailing slashes before its `proxy` hook (formerly middleware) sees the path, so both apps gained a **front server that judges the raw request target** against Chapter 0's allow-list before Next sees it.
- The Worker added **another HTTP hop** in front of the button, and with it a ServiceAccount and an AuthorizationPolicy: only `button-worker` may now call `button`.
- Streaming cannot know its length before the first byte, so the HTML contract changed (**C-15**): chunked or close-delimited framing, and a **truncated 200** where Chapter 1 answered 502.
- Hydration needs Next's client runtime, so `/_next/static` returned to the contract as an **exact allow-list** of the files the build wrote.

Chapter 3 observed none of the projected edges and eight that nobody had projected:

- The unvetted package justified a **CVE audit gate**, which failed on something else: the `glob` that Storybook brought. The override that cleared it is outside its consumer's declared range, so the **Storybook build became a bring-up gate**.
- WebGPU computes in `f32` and money may not touch floating point, so payouts pass through an **integer pixel layer** (BigInt division on the server) before anything reaches the GPU.
- WebGPU made the chart the app's **first client component**. Its asynchronous initialisation is the textbook use of `useEffect`, which the lint gate forbids, so it runs in a **ref callback** with an `AbortController`.
- S-04's "remove all `useEffect`" became a **lint gate**. One inline comment switched it off, and static analysis cannot catch every indirect spelling: it is a filter, not a barrier.
- `console.log()` only means **errors on stdout**. Chapter 6 inherits the job of telling them apart (projected).
- Serverless put Knative's activator and queue-proxy, written in Go, on the API path: a **third HTTP implementation**. It answers probe headers itself (**stripped at the gateway**), forwards every client header (**a header-count limit** on its sidecar) and rejects invalid percent-encoding with its own 400 (**a C-14 row**). It also brought another hop, another set of AuthorizationPolicies and 16,950 lines of vendored YAML.
- Parity reads class names literally, so the design system's styles are **global CSS**, and its style sheet is one more `/_next/static` asset.
- Chapter 1's ingress turned out to close a **half-closed request** with no response (C-13). Found in Chapter 3, dating from Chapter 1.

Chapter 4 did not observe the projected edge into Bazel either: Bazel arrived because S-05 asked for it, not because the services had become polyglot (the only Rust it found to build was Chapter 1's Wasm guard). It observed eight edges that nobody had projected:

- rules_js reads only pnpm's lockfile and Bun is the package manager (C-02), so the repository keeps **two lockfiles**, one derived from the other, and a **cross-check gate** over packages, edges, peers and overrides.
- Bazel builds images without a Dockerfile, so S-05's Docker layer cache became **image layers measured by what a one-line change rebuilds** (C-16). The rebuild shrank; the deployment did not: `up.sh` ships all nine images on every run, and now twice (host to Docker, Docker to kind), where Chapter 3, building inside Docker, shipped them once.
- Deterministic builds meant pinning **four values Next draws at random** (the build ID, the server actions key, the preview keys and a `Math.random` placeholder). Derived from the repository alone, the keys would have been public, so they are keyed by **a secret on the build machine**, and the build is deterministic on that machine, with that secret.
- Turbopack, Next's default bundler and Chapter 3's, refuses Bazel's sandbox, so `next build` is **the one unsandboxed action**. Outside the sandbox it built a route deleted from the sources, so it now runs in **a directory of its declared inputs**, with a separate check for stale inputs.
- `next build` runs on the build host and traces the host's native `sharp`, and Bazel runs darwin builds of Bun and shellcheck: the images build on **macOS arm64 only**.
- A hermetic build cannot run apt, so the Worker's three Debian packages are **unpacked from pinned snapshot `.deb` files**, with a dpkg status written by a script.
- The module graph brought **29 transitive Bazel modules**, among them rules for Kotlin, Swift, Apple, Android, Java and Python, and protobuf, none of which the repository uses.
- Rebuilt by rules_rust, Chapter 1's **Wasm guard changed 223 bytes**: the source path it records lost its leading `./`.

Chapter 5 did not observe the projected edges either: the services became Rust because S-06 asked for a rewrite, not because microservices left room for a language each, and Bazel was already there to build them. Java is Chapter 8's. It observed seven edges that nobody had projected:

- Linux images built on a Mac, with C inside them, needed **a hermetic C cross-toolchain** (zig). librdkafka's own build script silently compiled for the host instead, so **Bazel builds librdkafka** from a registry module and five patches; and zig wrote sandbox paths into the C objects' debug information, so the binaries are **stripped** to be deterministic.
- Two implementations of one kernel need **golden contract files** that both are tested against, and the Rust one had to reproduce **JavaScript's semantics**: `trim` keeps U+0085, `JSON.parse` accepts lone surrogates, strings sort by UTF-16 unit. Node's HTTP answers were rebuilt on hyper where hyper allowed it, and documented where it did not.
- Leptos inside Next brought **a new service and hop**, **a markup contract** holding the Leptos holes to the React design system's bytes, a wrapper element per hole, and **a deployment-order transition policy**: mid-rollout, the new authorization would have cut old portal-next pods off from the counter.
- Cargo unifies features across a workspace, so the server, the Worker (wasm32) and the desktop client got **three Cargo workspaces**, with four lockfiles and four crate hubs; `MODULE.bazel.lock` grew from 715 lines to 15,413.
- Dioxus Native compiles only with its hot-reload feature, so the app is built optimised to leave out **a development-server client**; its CSS engine's build script needed **a Python interpreter**; its save dialog needed **a test seam**; and as the public API's first consumer other than the portal, it found **no fee rate in the API**, so it derives one; and Blitz ignores an inline element's margin and sets an inline-block on the line by its bottom, so the client needed **one rule of its own**, on top of the shared style sheet, to keep the period links apart and on the line.
- In Rust a future can be dropped at any `.await`. A Neo4j client dropped mid-answer went back to its pool, and **later queries read earlier queries' results**. It took **a cold build starving the laptop's cluster** to make it happen, after every gate had passed.
- The services' own memory fell by 90%, and **the sidecars became the system**: most of each pod's memory and, in the first load run that sampled them, the limit under 1,000 users.

```mermaid
flowchart LR
  B([The Button])

  MS[Microservices]
  POLY[Rust + Java + TypeScript]
  BAZEL[Bazel]
  KAFKA[Kafka topic per interaction]
  TRACE[Distributed tracing]
  MESH[Istio + mTLS]
  PAGE[Paging + meta-alerts]
  K8S[Kubernetes]
  YAML[YAML]
  DSL[Lisp DSL → YAML]
  RBAC[Per-button RBAC]
  GRAPH[Neo4j + Dgraph]
  AUDIT[Hover audit log]
  WASM[Rust Wasm HTTP/1 guard]
  NEXT[Next.js: streaming SSR + PPR]
  EDGE[Edge runtime]
  API2[Second Next.js app: api-edge]
  FRONT[Raw allow-list front server]
  WORKER[workerd button-worker]
  HOP[Another HTTP hop + AuthorizationPolicy]
  C15["C-15: chunked framing, truncated 200"]
  ASSETS["/_next/static allow-list"]
  AUTHPKG[Unvetted auth package]
  CVE[CVE audit gate]
  DS[Design system + Storybook]
  GLOB["glob override outside its range"]
  SBGATE[Storybook build as a gate]
  GLOBALCSS["Global CSS: parity reads class names"]
  GPU[WebGPU chart]
  INTPX[Integer pixel layer]
  CLIENT[First client component]
  LINT["Lint gate: no effects, console.log only"]
  REF[Ref callback instead of an effect]
  STDERR[Errors on stdout]
  SLS[Serverless: Knative]
  GO["Third HTTP implementation: Go activator + queue-proxy"]
  PROBE[Probe headers stripped at the gateway]
  HDRS[Header-count limit on the activator]
  C14A["C-14: activator 400"]
  HALF["C-13: half-close gets no response"]
  LOCK2["Two lockfiles + cross-check gate"]
  C16["C-16: layers without a Dockerfile"]
  MODS[29 transitive Bazel modules]
  DET[Deterministic builds]
  PINS["Next's random values pinned"]
  SECRET[Build-machine secret for Next's keys]
  NOSBX["next build outside the sandbox"]
  INPUTS[Declared-input directory + stale-input check]
  MAC[macOS arm64-only build host]
  DEBS["Debian packages without apt"]
  RUSTSVC[Rust services and Worker]
  ZIG["Hermetic C cross-toolchain (zig)"]
  RDK["librdkafka built by Bazel; stripped binaries"]
  CONTRACT["Golden contract: two kernels, JavaScript semantics in Rust"]
  LEPTOS[Leptos holes inside Next]
  MARKUP["Markup contract: React and Leptos"]
  TRANS[Deployment-order transition policy]
  WS3["Three Cargo workspaces, four lockfiles"]
  DESK[Dioxus Native desktop client]
  SEAM[Save-dialog test seam]
  FEE[Fee rate derived from the public API]
  PY["Python for a CSS engine's build script"]
  STARVE[Cold builds starve the local cluster]
  CANCEL[Dropped futures poison a connection pool]
  SIDECAR[Sidecars set the memory floor and the load limit]

  B --> MS
  MS -.-> POLY
  POLY -.-> BAZEL
  MS --> KAFKA
  MS -.-> TRACE
  MS --> MESH
  MESH --> K8S
  K8S --> YAML
  YAML -.-> DSL
  TRACE -.-> PAGE
  B -.-> RBAC
  RBAC -.-> GRAPH
  B -.-> AUDIT
  AUDIT -.-> KAFKA
  MESH --> WASM
  WASM --> YAML
  B --> NEXT
  B --> WORKER
  NEXT --> API2
  EDGE --> API2
  NEXT --> FRONT
  NEXT --> C15
  NEXT --> ASSETS
  WORKER --> HOP
  HOP --> MESH
  B --> AUTHPKG
  AUTHPKG --> CVE
  B --> DS
  DS --> GLOB
  CVE --> GLOB
  GLOB --> SBGATE
  DS --> GLOBALCSS
  DS --> ASSETS
  B --> GPU
  GPU --> INTPX
  GPU --> CLIENT
  B --> LINT
  CLIENT --> REF
  LINT --> REF
  LINT --> STDERR
  STDERR -.-> TRACE
  B --> SLS
  SLS --> GO
  SLS --> HOP
  SLS --> YAML
  GO --> PROBE
  GO --> HDRS
  GO --> C14A
  MESH --> HALF
  B --> BAZEL
  B --> DET
  BAZEL --> LOCK2
  BAZEL --> C16
  BAZEL --> MODS
  BAZEL --> WASM
  DET --> PINS
  PINS --> SECRET
  NEXT --> NOSBX
  BAZEL --> NOSBX
  NOSBX --> INPUTS
  NOSBX --> MAC
  DET --> DEBS
  B --> RUSTSVC
  RUSTSVC --> ZIG
  BAZEL --> ZIG
  ZIG --> RDK
  DET --> RDK
  RUSTSVC --> CONTRACT
  B --> LEPTOS
  NEXT --> LEPTOS
  LEPTOS --> MARKUP
  DS --> MARKUP
  LEPTOS --> HOP
  LEPTOS --> C15
  LEPTOS --> TRANS
  MESH --> TRANS
  RUSTSVC --> WS3
  BAZEL --> WS3
  B --> DESK
  DESK --> WS3
  DESK --> SEAM
  DESK --> FEE
  DESK --> PY
  DESK --> MAC
  RUSTSVC --> STARVE
  BAZEL --> STARVE
  STARVE --> CANCEL
  RUSTSVC --> CANCEL
  RUSTSVC --> SIDECAR
  MESH --> SIDECAR
```

## 8. Delivery Roadmap

Chapters are delivered sequentially; each builds on the last. Each chapter is time-boxed. A chapter that exceeds its time-box SHALL ship incomplete, and its incompleteness SHALL be reported as a finding.

| Ch | Title | Stakeholders | Status | Report |
|---|---|---|---|---|
| 0 | Baseline | S-07 | ✅ Shipped (frozen) | [PDR-000](docs/chapters/00-baseline.md) |
| 1 | Architecture | S-01 | ✅ Shipped | [PDR-001](docs/chapters/01-architecture.md) · [Architecture record](docs/architecture/chapter-1.md) |
| 2 | Stack & Runtime | S-02 | ✅ Shipped | [PDR-002](docs/chapters/02-stack-runtime.md) · [Architecture record](docs/architecture/chapter-2.md) |
| 3 | Maintenance | S-03, S-04 | ✅ Shipped | [PDR-003](docs/chapters/03-maintenance.md) · [Architecture record](docs/architecture/chapter-3.md) |
| 4 | Build | S-05 | ✅ Shipped | [PDR-004](docs/chapters/04-build.md) · [Architecture record](docs/architecture/chapter-4.md) |
| 5 | Rust | S-06 | ✅ Shipped | [PDR-005](docs/chapters/05-rust.md) · [Architecture record](docs/architecture/chapter-5.md) |
| 6 | Observability | S-10 | Not started | — |
| 7 | Compliance | S-11 | Not started | — |
| 8 | Enterprise | S-03, S-13 | Not started | — |
| 9 | Resolution | D | Not started | — |

Chapter reports will be published under [`docs/chapters/`](docs/chapters/). Each answers one question: *having accepted this advice, what did it force us to accept next?*

**Acceptance criteria** (per S-11): all FR-1 to FR-5 operate, and figures match the baseline for the same seed (P-5).

## 9. Quarterly Button Delivery Metrics

Measured after every chapter, against Chapter 0, on the same machine with the same seed.

| Metric | Ch 0 | Ch 1 | Ch 2 | Ch 3 | Ch 4 | Ch 5 | Ch 6 | Ch 7 | Ch 8 | Ch 9 |
|---|---|---|---|---|---|---|---|---|---|---|
| Time until the button worked | 2 min 24 s | 51 min 29 s² | 1 h 21 min 51 s⁶ | 1 h 22 min 55 s¹⁴ | 2 h 8 min 54 s²⁴ | 5 h 3 min 24 s³² | | | | |
| Lines of code | 724 (513 excl. blanks and comments) | 2,337 + 1,176 test lines³ | 3,622 + 2,082 test lines⁷ | 4,342 + 2,562 test lines¹⁵ | 7,811 + 2,742 test lines²⁵ | 20,340 + 2,786 test lines³³ | | | | |
| Languages | 1 (Perl) | 3 (TypeScript, Rust, Bash) + Perl for data | 3 (TypeScript, Rust, Bash) + Perl for data | 5 (TypeScript, Rust, Bash, CSS, JavaScript) + WGSL inside TypeScript + Perl for data¹⁵ | 6 (TypeScript, Rust, Bash, CSS, JavaScript, Starlark) + WGSL inside TypeScript + Perl for data²⁵ | 7 (TypeScript, Rust, Bash, CSS, JavaScript, Starlark, TOML) + WGSL inside TypeScript + Perl for data³³ | | | | |
| Dependencies (direct / transitive) | 0 / 0 | 2 / 22 npm; 22 container images⁸ | 5 / 98 npm; 24 container images⁸ | 6 / 464 npm; 31 container images¹⁶ | 6 / 465 npm; 7 / 29 Bazel modules; 31 container images²⁶ | 5 / 449 npm; 12 / 274 crates; 12 / 33 Bazel modules; 32 container images³⁴ | | | | |
| Build time (cold / warm) | 0.48 s / 0.24 s¹ | 72.1 s / 5.8 s⁴ | 513.8 s / 3.6 s⁹ | 495.6 s / 3.2 s¹⁷ | 542.1 s / 0.36 s²⁷ | 1,011.8 s / 0.36 s³⁵ | | | | |
| Memory, full stack running | 13 MB | 2.9 GiB¹⁰ | 3.89 GiB (anon 2.89 GiB)¹⁰ | 4.55 GiB (anon 3.36 GiB)¹⁸ | 4.57 GiB (anon 3.44 GiB)²⁸ | 4.32 GiB (anon 3.26 GiB)³⁶ | | | | |
| Button → CSV latency (p50 / p95) | 0.33 ms / 0.41 ms¹ | 3.62 ms / 4.78 ms | 4.54 ms / 5.94 ms¹¹ | 4.42 ms / 5.27 ms¹⁹ | 4.70 ms / 7.46 ms²⁹ | 4.02 ms / 5.00 ms³⁷ | | | | |
| Processes / containers | 1 / 0 | 21 pods / 29 containers | 23 pods / 33 containers¹² | 29 pods / 42 containers²⁰ | 29 pods / 42 containers³⁰ | 30 pods / 44 containers³⁸ | | | | |
| Configuration lines (of which YAML) | 1 (0) | 1,015 (1,015)⁵ | 1,252 (1,187)¹³ | 18,535 (18,470)²¹ | 18,541 (18,470)³¹ | 18,658 (18,571)³⁹ | | | | |

¹ Medians: cold = `generate` + `build` from an empty tree (7 runs), warm = `build` alone (11 runs), latency = 500 sequential downloads after 30 warm-up requests, all on a 10-core Apple Silicon laptop. A first attempt was discarded because unrelated workloads had pushed the load average to about 40; timings taken under contention would have flattered later chapters. These were taken with no process using more than 35% of a core.

Chapter 0 notes:
- *Time until the button worked* is the interval from branch creation to the first successful CSV download. The baseline then went through **seven rounds of independent review** before it was frozen. The first six each found a real defect, and fixing them turned up more. Among them: CLI options that were silently ignored, case-insensitive routing on macOS, aborted downloads counted as presses, and a log-truncation bug that silently stopped counting long requests. One Perl script and a cron job is less simple than it sounds once its numbers have to be trusted.
- *Configuration lines* counts the single crontab entry. There is no YAML, as S-07 required.

Chapter 1 notes:
- ² From branch creation to the first CSV served through the mesh, including the implementation and the debugging of Neo4j, Dgraph and Istio on first deployment. A **cold bootstrap** of the finished chapter, from no cluster to a working button with images already pulled, takes **7 min 10 s** (`infra/up.sh`). Chapter 1 went through **six rounds of independent review**; see [PDR-001](docs/chapters/01-architecture.md).
- ³ TypeScript 1,979 (services and tools), Rust 113 (an Envoy Wasm filter), shell 215, Dockerfile 30. Excluding tests.
- ⁴ All seven service images; cold with the build cache pruned and `--no-cache` (median of 3), warm with the cache (median of 5).
- ⁵ Twelve YAML files. The longest line is **28,754 characters**: a Rust program, compiled to WebAssembly and base64-encoded, embedded in the gateway configuration.

Chapter 2 notes (measured on 2026-12-04, on the same laptop and cluster):
- ⁶ From branch creation (10:07:07) to the first statement downloaded through the Chapter 2 stack, timed by its `ButtonPressed` event in Kafka (11:28:58, through `button-worker`). It includes the defaults spike that came before any feature work. Chapter 2 went through **five implementation rounds and two review-fix passes, with six independent reviews**; see [PDR-002](docs/chapters/02-stack-runtime.md). Each redeploy over the running cluster took 75–141 s (`infra/up.sh`); a cold bootstrap was not re-timed.
- ⁷ TypeScript 3,132 (2,991 `.ts` and 141 `.tsx`: services, both Next.js apps, the Worker and tools), Rust 113 (the unchanged Envoy Wasm filter), shell 277, Dockerfile 100. Excluding tests. **Method, for both chapters:** `tokei` 15.0.0 on a `git archive` of the chapter's commit, physical lines (code, comments and blanks), excluding `baseline/`, `golden/`, `docs/`, `tools/load/`, Markdown, JSON, YAML and the Bun lockfile; files named `*.test.ts` or `*.test.tsx` are the test lines. Chapter 2 is counted at `4772343`. Chapter 1, recounted this way at `origin/main` (`2e983d7`), gives exactly 2,337 + 1,176.
- ⁸ **Container images, for both chapters:** the distinct images run by the deployed cluster's pods (containers and init containers, including Istio's proxy, kind's system pods and the ingest job), plus the kind node image (`kindest/node`) and the in-cluster load generator (`grafana/k6`). Chapter 2: 22 + 2 = 24, from the running cluster. Chapter 1: 20 + 2 = 22, recomputed from its manifests at `origin/main` plus the same kind system images; this matches its published figure, whose method was not recorded. Counting pod images only, the figures are 20 (Chapter 1) and 22 (Chapter 2). Build-stage base images are not counted in either chapter (`node:24.11.1-slim`; Chapter 2 adds `oven/bun` and `debian:bookworm-slim`). npm: direct = runtime dependencies outside the workspace (Chapter 2: `kafkajs`, `neo4j-driver`, `next`, `react`, `react-dom`); transitive = package entries in the lockfile, workspace entries included (Chapter 1: 22 in `package-lock.json`, of which 8 workspace links; Chapter 2: 98 in `bun.lock`, of which 10 workspace entries).
- ⁹ All nine images (seven in Chapter 1); cold with the build cache pruned and `--no-cache` (median of 3: 473.7, 513.8 and 565.4 s), warm with the cache (median of 5). Measured at `b781bcd`; round 5 later added three Dockerfile lines (copying the client assets into the Next.js image stage), and the build was not re-timed. Both Next.js apps share that stage, so the `api-edge` image also carries a copy of its own `.next/static` (about 0.6 MB) that it never serves.
- ¹⁰ **Two readings.** Chapter 1's 2.9 GiB was published without its method, and it could not be reproduced. For Chapter 2, `docker stats` on the kind node container reads **3.89 GiB**, which includes page cache; the node's cgroup `anon` memory (page cache excluded) reads **2.89 GiB**; the per-pod working sets add up to 3.29 GiB. Measured on the `b781bcd` deployment. Which Chapter 2 reading corresponds to Chapter 1's figure is unknown, so the two chapters are not compared on this row.
- ¹¹ 500 sequential CSV downloads through the ingress, `curl` `time_total`, on the `b781bcd` deployment; Chapter 1's client was not recorded. The extra hop through `button-worker` is the only change on this path. Not re-taken after round 5: a statement download goes ingress → `button-worker` → `button` and never reaches `portal-next`, and nothing on that path (`button`, `button-worker`, the kernel, `infra/`) changed after the measurement.
- ¹² Pods in every namespace, including the completed ingest job, and containers running at the time, Istio sidecars included. Chapter 2 replaces `portal` with `portal-next` and adds `api-edge` and `button-worker`.
- ¹³ Thirteen YAML files (1,187 lines), plus the two `next.config.ts` (38 lines) and the workerd `config.capnp` (27 lines). `package.json` and `tsconfig.json` are not counted, as in Chapter 1. The longest line is still the 28,754-character Wasm filter.

Chapter 3 notes (measured on 2026-12-05 at `27d8791`, on the same laptop and cluster; later commits change only docs, `tools/`, the lint configuration and `.dockerignore` (image contents only), whose 142 lines at `27d8791` are what ¹⁵ and ²¹ count):
- ¹⁴ From branch creation (2026-12-04 15:51:58) to the first statement downloaded through the Chapter 3 stack, timed by its `ButtonPressed` event in Kafka (17:14:52, four minutes after the first deployment of the integrated `:chapter-3` images at 17:10:51). This is Chapter 2's definition, the full stack. A lower bound is **51 min 33 s**: the first press (16:43:30) on images rebuilt at 16:35–16:38 under the old `:chapter-2` tag, which by their timestamps were the serverless branch alone (`random-auth-package` and Knative); there is no build log, so that provenance is inferred from image build times, ReplicaSet and Revision creation times and the reflog. Earlier presses are not counted: those at 15:55 came from `main` before any Chapter 3 commit, and the one at 16:22:48 from Chapter 2's application under a hand-applied Knative. It includes the defaults spike that came before any feature work. Chapter 3 went through **one implementation round and two review-fix passes, with two independent reviews**; see [PDR-003](docs/chapters/03-maintenance.md). Redeploy time over the running cluster was not recorded, and a cold bootstrap was not re-timed.
- ¹⁵ TypeScript 3,591 (3,215 `.ts` and 376 `.tsx`: services, both Next.js apps, the design system and its Storybook stories, the Worker and tools), Rust 113 (the unchanged Envoy Wasm filter), shell 331, Dockerfile 101, CSS 64 (the design system's three stylesheets), JavaScript 142 (`services/eslint.config.js`). Excluding tests (27 test files). Same method as Chapter 2. There is no `.wgsl` file: the WebGPU shader (about 19 lines) is a string in `services/design-system/components/gpu.ts` and is counted as TypeScript. The method's YAML exclusion leaves out the 16,950 vendored Knative lines and the kustomization; `storybook-static/` is ignored by git and so absent from the archive.
- ¹⁶ npm: 6 direct (Chapter 2's five plus `random-auth-package`, installed and never imported) / 464 lockfile entries, of which 11 workspace entries. The 453 others, assigned exclusively by dependency closure in the order runtime, ESLint, Storybook, other: runtime 77 (Chapter 2: 76; the one added is `random-auth-package`), ESLint 108, Storybook 261, other development tools 7. Of the 366 entries Chapter 3 added, 365 are development tooling. Container images, as in Chapter 2: 29 pod images, Chapter 2's 22 plus Knative's 7 (controller, webhook, autoscaler, activator, queue-proxy, and net-istio's controller and webhook), + 2 = 31. With api-edge scaled to zero, queue-proxy's image is not running: 27 + 2 = 29.
- ¹⁷ All nine images, with Chapter 2's `build.sh`; cold with the build cache pruned and `--no-cache` (median of 3: 474.9, 495.6 and 501.7 s), warm with the cache (median of 5: 3.235 s). Load average 1.8–4.2. The measured build context and images included `services/design-system/storybook-static/` (8.5 MB in the context, 6.9 MB in each of the six images built from the `runtime` stage: ingest, hierarchy, settlement, button, counter and interactions): `infra/up.sh` builds Storybook before the images, `COPY services` took the output, and `.dockerignore` did not exclude it. Nothing serves it. It was excluded afterwards (`**/storybook-static` in `.dockerignore`, `e9dff35`); the build was not re-timed. After the change, button, settlement, counter, interactions and hierarchy went from 377 MB to 367 MB (Chapter 2's `button`: 367 MB) and ingest from 384 MB to 375 MB; api-edge, portal-next (423 MB) and button-worker (360 MB) were unchanged. Since `e9dff35` no image contains the Storybook static build, and no image has ever shipped the Storybook packages. Building Storybook is a separate gate: 0.78 s (median of 3: 1.318, 0.784 and 0.766 s; its cache may have been warm).
- ¹⁸ Same two readings as Chapter 2 (`docker stats` is the node cgroup's `memory.current` minus `inactive_file`, which reproduces Chapter 2's 3.89 GiB). api-edge running: **4.55 GiB**, `anon` **3.36 GiB**, per-pod working sets 3.72 GiB. api-edge scaled to zero: 4.46 GiB, `anon` 3.25 GiB, per-pod 3.61 GiB. Scaling to zero saves about 0.1 GiB (the api-edge pod's 124 MiB), while Knative's six control-plane pods use 164 MiB at all times. Against Chapter 2, with api-edge running: +0.67 GiB by `docker stats`, +0.47 GiB `anon`.
- ¹⁹ 500 sequential CSV downloads of `/m/M001/2026-07.csv` through the ingress after 30 warm-up requests, `curl` `time_total`, nearest-rank percentiles; all 200, maximum 46.2 ms. Chapter 2 did not record its URL; Kafka shows that all 530 presses at its measurement time were `M001 2026-07`, so the URL is the same. The CSV path (ingress → `button-worker` → `button`) does not pass Knative. The API, warm (not a §9 row): 200 requests to `/api/periods.json`, p50 5.15 ms / p95 6.90 ms.
- ²⁰ Counted as in Chapter 2 (every namespace, the completed ingest job, sidecars and Istio's native-sidecar init containers), which reproduces Chapter 2's 33 containers. api-edge running: 29 pods / 42 containers; scaled to zero: 28 / 39. `knative-serving` accounts for 6 pods and 8 containers. The `loadtest` namespace (Chapter 2's completed k6 job) is excluded.
- ²¹ Chapter 2's method: 18,470 YAML lines in 18 files, plus the two `next.config.ts` (38 lines) and the workerd `config.capnp` (27 lines) = 18,535. Of the YAML, the vendored Knative release manifests are 16,950 lines (CRDs 6,719, core 9,564, net-istio 667); the 15 hand-written files are 1,520, including the kustomization (149) and the api-edge Knative Service (68). Hand-written configuration alone, by Chapter 2's method: 1,585 (1,520). New non-YAML configuration, not in the figure: `services/eslint.config.js` (142 lines) and the Storybook configuration (`.storybook/main.ts` 10, `preview.ts` 8); with them the hand-written total is 1,745. Those files are also counted in ¹⁵, as `next.config.ts` was in Chapter 2. The longest line is still the 28,754-character Wasm filter; the longest vendored line is 505 characters.
- API cold start (not a §9 row): after the revision had scaled to zero, the first `/api/periods.json` request took a median of **5.62 s** (range 5.20–6.81 s, n=5); the next request took 21–74 ms. Each time the revision reached zero 90–95 s after its last request.

Chapter 4 notes (measured on 2026-12-08 at `3112a02`, on the same laptop, on a cluster redeployed by that commit's `infra/up.sh`; methods as in Chapter 3 unless stated). Unrelated workloads shared the laptop and the VM throughout: the load average ranged 1.7–25, against 1.3–4.2 during Chapter 3's measurements, so each measurement records its load, and the two rows most exposed to contention (CSV latency and the API cold start) were taken again.
- ²⁴ From branch creation (10:15:50) to the first statement downloaded through the Chapter 4 stack, timed by its `ButtonPressed` event in Kafka (12:24:43.718), about 34 s after the first Bazel-built `:chapter-4` images were deployed (button's ReplicaSet at 12:24:10, the `api-edge-r4` revision at 12:24:22). This is Chapter 2's definition, the full stack. The 22 presses at 10:18–10:20 are excluded: they were the opening parity run against the Chapter 3 stack. As in Chapter 3, the work after the first integrated deployment is not included (here the determinism fixes and three review rounds, 12:46–15:09); to the last commit it is 4 h 53 min 31 s. It includes the defaults spike that came before any feature work. Chapter 4 went through **one implementation round and three review-fix passes, with three independent reviews**; see [PDR-004](docs/chapters/04-build.md). The final redeploy over the running cluster took 280 s (`infra/up.sh`, its gates and `bazel test //...` included); a cold bootstrap was not re-timed.
- ²⁵ TypeScript 4,350 (3,974 `.ts` and 376 `.tsx`), Starlark 1,994 (tokei's "Bazel": 16 `BUILD.bazel` files 1,229, `MODULE.bazel` 167, four `.bzl` files 598), shell 1,081 (nine scripts: `infra/up.sh` 330, `tools/image-layer.sh` 191, `tools/determinism.sh` 144, `tools/next-stale-inputs.sh` 120, `tools/next-app-tree.sh` 119, `tools/pnpm-lock.sh` 72, `tools/next-build.sh` 67, `tools/next-build-inputs.sh` 20, `infra/down.sh` 18), JavaScript 209 (`services/eslint.config.js`), Rust 113 (the Envoy Wasm filter, unchanged), CSS 64. The Dockerfile is gone. Excluding tests (31 test files). Same method as Chapter 2; recounting `27d8791` this way gives Chapter 3's 4,342 + 2,562 exactly. Chapter 4 started from Chapter 3's merge (`fec8705`), which counts 4,445 + 2,616 because commits after Chapter 3's measurement grew the lint configuration, tools and tests; against it Chapter 4 adds 3,366 lines (Starlark +1,994, shell +750, TypeScript +723, Dockerfile −101) and 126 test lines. Without Starlark the total would be 5,817. Starlark is counted here and again, separately, in ³¹, as `eslint.config.js` was in Chapter 3. Languages: Starlark is new; the Dockerfile was never counted as one.
- ²⁶ npm, by Chapter 3's method: 6 direct (unchanged) / 465 lockfile entries, of which 11 workspace entries; of the 454 others, runtime 77, ESLint 108, Storybook 261 and other development tools 8. The added entry is pnpm 10.34.9, a root development dependency, so that `bun.lock` pins by integrity the pnpm that derives `pnpm-lock.yaml` and `bun audit` covers it ([SECURITY.md](SECURITY.md) §2.5). The same script reproduces Chapter 3's 464. The derived `services/pnpm-lock.yaml` has 12 importers, 449 packages (the 454 entries are 449 distinct name@version pairs) and 450 snapshots. **Bazel modules** (`bazel mod graph`): 7 direct (aspect_rules_js 3.6.1, bazel_lib 3.9.0, platforms 1.1.0, rules_nodejs 6.7.7, rules_oci 2.3.5, rules_rust 0.75.0, tar.bzl 0.10.4) / 29 transitive, 36 resolved. The transitive ones include rules_kotlin, rules_swift, rules_apple, rules_android, rules_java, rules_python, protobuf, abseil-cpp and googletest, none of which this repository uses. `MODULE.bazel.lock` (715 lines) records 248 registry hashes. **What Bazel downloads besides** (macOS arm64 host, unpacked sizes): Node 24.11.1 (199 MB) and Bun 1.3.5 (58 MB); Rust 1.96.0 for the host (974 MB) and for wasm32 (938 MB) and shellcheck 0.12.0 (39 MB), which only the tests and the Wasm need, so a build of `//:images` fetches none of them; the two base images (Node 24 slim 77 MB, Debian bookworm-slim 28 MB), three `.deb` files, the kafkajs 2.2.4 tarball (for a test), and 13 helper binaries (regctl, bsdtar, zstd ×2, coreutils, copy_directory, copy_to_directory, spawn_binary, jq ×2, yq, two launcher stubs). workerd comes as an npm package. Container images as in Chapter 3: 29 pod images + 2 = 31 (27 + 2 with api-edge at zero). The base images are now fetched by rules_oci instead of Docker and, as before, are not counted.
- ²⁷ `bazel build --disk_cache= --remote_cache= //:images`: the nine images' OCI layouts, which is what `infra/up.sh` builds. Loading them into Docker and kind is excluded, as in Chapter 3; starting the Bazel server is included; neither cache is configured, and every run turns both off. **Warm**: nothing changed, median of 5 (0.409, 0.356, 0.344, 0.336 and 0.588 s); this compares directly with Chapter 3's 3.235 s. **Cold**: `bazel clean --expunge` and the repository cache emptied, so every download, extraction and action happens again; median of 3 (620.8, 542.1 and 152.0 s). The three runs did the same work (366 processes, critical path 20.7–24.6 s) and differ in download time: in the third, fetching took 121 s of the 152 s and the actions about 22 s. `//:images` downloads 486 MiB, so throughput varied between about 0.8 and 4 MB/s. The longest fetches were the Node toolchain (67 s), the Node base image (65 s), Bun (41 s), Next's SWC binary (40 s) and regctl (39 s). Module resolution alone took 30 s, because `.bazelrc` sets a rules_rust flag, so building only the images still fetches rules_rust's sources. Chapter 3's cold build (build cache pruned, `--no-cache`; its three runs 475–502 s) downloaded npm packages and `.deb` files again but kept its base images in Docker, so it is closest to this cold build, which also downloads the base images, Node and Bun. With the downloads kept, `clean --expunge` alone takes **28.3 s** (28.1, 28.3 and 32.2 s), and also emptying Bazel 9's repo contents cache (the extracted repositories) takes 37.4 s (34.5, 37.4 and 37.7 s); Chapter 3's method had no equivalent of either. Load average 4.9–10.1 during the cold builds, 5.3 during the warm ones. Image layers are gzip-compressed (level 6, by the gzip mode of the zstd Bazel pins); review round 1's interim layer measurements used uncompressed layers. `infra/up.sh` also runs `bazel test //...` before it builds the images; in a new output base, tests then build took 95 s at review round 2 and 167 s at `3112a02` (load average 7–24). The Bazel server runs on the host, outside the VM, so §9's memory row does not include it: its peak RSS during these builds was 392–672 MiB, and at rest after building `//:images` in a new server 425 MiB. Its caches used about 6.6 GiB of host disk before the cold runs (output base 1,804 MiB, repository cache 4,755 MiB, install 177 MiB).
- ²⁸ Chapter 3's method and script, with the revision name changed to r4. api-edge running: **4.57 GiB**, `anon` **3.44 GiB**, per-pod working sets 3.49 GiB (load average 5.6). Scaled to zero: 4.42 GiB, `anon` 3.30 GiB, per-pod 3.35 GiB. The application pods are much as in Chapter 3 (api-edge 128 MiB against 124, portal-next 125 against 118). The per-pod total fell by 0.23 GiB in system pods (istiod 57 MiB against 143, kube-controller-manager 104 against 138, kube-proxy, kindnet and coredns), all of them running since before the chapter, so not because of a restart; memory outside the pods (`docker stats` minus the per-pod total) rose to 1.08 GiB from 0.83 GiB. Neither cause was found; other containers in the same VM may have put it under memory pressure.
- ²⁹ Chapter 3's script: 30 warm-up requests, then 500 sequential downloads of `/m/M001/2026-07.csv`, nearest-rank percentiles; all 200, maximum 83.6 ms. This is the third of three runs. The first two, at load average 6.3 and 5.6 (the Bazel server still up in the second), gave 5.77 / 11.78 ms and 5.63 / 8.76 ms; with Bazel shut down, at load average 2.9–3.2, the third gave 4.70 / 7.46 ms, the closest to Chapter 3's conditions (load 3.6). The figures approached Chapter 3's as the load fell, so the difference is attributed to contention rather than to the images, but the p95 gap remains (+42%; p50 +6%). The API, warm (not a §9 row): 200 requests to `/api/periods.json`, p50 5.56 ms / p95 6.89 ms (Chapter 3: 5.15 / 6.90).
- ³⁰ Counted as in Chapter 3. api-edge running: 29 pods / 42 containers; scaled to zero: 28 / 39. Unchanged: Chapter 4 changed how the images are built, not what runs.
- ³¹ Chapter 3's method: 18,470 YAML lines (the 15 hand-written files, 1,520 lines, unchanged in length: only image tags, api-edge's revision name, and in `20-mesh.yaml` the Wasm guard's `inline_bytes` and its rebuild comment changed; and the 16,950 vendored Knative lines) plus 71 non-YAML lines (the two `next.config.ts`, 23 and 21, and `config.capnp`, 27) = 18,541. The 6 lines more than Chapter 3 are the two `generateBuildId` settings. Hand-written configuration by the same method: 1,591. **Chapter 4's new configuration, 2,044 lines, is not in the figure**: Starlark 1,994 (`MODULE.bazel` 167, 16 `BUILD.bazel` files 1,229, four `.bzl` files 598; also counted in ²⁵), `.bazelrc` 16, `.bazelversion` 1, `.bazelignore` 14 and `services/pnpm-workspace.yaml` 19. Chapter 3's non-YAML configuration outside the figure is now 230 lines (`eslint.config.js` 209, grown from 142 by commits after Chapter 3's measurement; Storybook's `main.ts` 13 and `preview.ts` 8). All hand-written configuration together: 3,865 lines (1,591 + 230 + 2,044). The machine-local `.bazelrc.user`, which git ignores, is not counted. Lockfiles are not counted either: `bun.lock` 1,056, `pnpm-lock.yaml` 4,364 and `MODULE.bazel.lock` 715 lines (6,135), nor are the two patches (kafkajs 12 lines, rules_js 25). The longest line is still the 28,754-character Wasm filter.
- Determinism (S-05; not a §9 row): `tools/determinism.sh` builds the nine images, the Wasm guard and the manifest that embeds it three times, each in a new, empty output base with the disk and remote caches off, and compares their digests. At `3112a02`: **11 / 11** the same, run 1 against run 2 and run 1 against run 3 (tests first, `up.sh`'s order); 49, 49 and 167 s. Chapter 3's Dockerfile, built the same day by Chapter 3's method twice with the build cache pruned before each: **0 / 9** images the same, and no layer the Dockerfile wrote the same: every file's timestamp differed, and the contents differed only in the two Next images (their build ID, two sets of keys and a `Math.random` token) and the Worker image (apt's and dpkg's logs and ldconfig's cache). Halfway through the chapter, before Next's random values were pinned, Bazel's images were 7 / 9. The scope is one build machine with its Next key secret ([PDR-004](docs/chapters/04-build.md) D3): on another machine, or on this one with a new secret, portal-next and api-edge get other digests. Their build ID and keys derive from the Next build's inputs, which include `pnpm-lock.yaml` and all of `MODULE.bazel`, so a change to either also gives those two images new digests. Every run keeps the repository cache and Bazel 9's repo contents cache, so none is a build from nothing. `next build` is the one action outside Bazel's sandbox (Turbopack refuses the sandbox); it runs in a new directory that holds only its declared inputs, so a file an earlier build left in the output base, such as a route since deleted, cannot reach the image. `tools/next-stale-inputs.sh` checks that (add a route, build, delete it, build: 1,978 entries equal to the first build, 78 s); before the fix, found in review round 2, the deleted route stayed in the image.
- Layer cache (C-16; not a §9 row): one warm rebuild after each change, with the same script for both chapters (Chapter 3 at `fec8705`, with `docker build`). A comment line appended to `services/button/src/main.ts`: 1.408 s, 6 of 9 images changed, **1 new layer of 93,318 B**, the source layer the six Node service images share. Chapter 3: 15.3 s, 8 of 9, 20 new layers, 43.1 MB. A comment appended to the line the kafkajs patch changes, the smallest change that alters a `node_modules` layer: 18.783 s, 8 of 9, **4 new layers, 22,346,293 B**: the two `node_modules` layers and both Next application layers, because Next's build ID and keys derive from inputs that include `pnpm-lock.yaml`. Chapter 3: 160.9 s, 8 of 9, 26 new layers, 56.2 MB. Both chapters' layer bytes are gzip. Single runs: review round 1's run of the same script took 4.3 and 40.2 s, attributed to load. The nine image archives total 766,687,744 B (Chapter 3: 771,096,064 B), and `infra/up.sh` sends all nine on every run, whatever changed, and twice (host to Docker, Docker to kind), so the smaller rebuild does not yet reach the deployment.
- API cold start (not a §9 row): Chapter 3's method, with a pod timeline added. A first set of five gave a median of 7.91 s, 41% above Chapter 3's 5.62 s, at load average 3.6–21.6. Beyond ±30%, the running Knative Service was switched to the `:chapter-3` image (two cluster objects, nothing in the repository) for a control set: median 5.92 s, as the load fell from 25.5 to 3.3. Switched back, a second Chapter 4 set at load average 1.7–3.3 (Chapter 3 measured at 1.3–2.7) gave a median of **6.69 s** (range 5.86–7.08 s, n=5, +19%). In both images the application container was Ready one second after it started and answered 0.5–1.4 s later; the variance is in pod initialisation, where the start of Istio's init container and proxy stretched to 13.8–19.6 s under load. The cause is contention on the host, not the image; at the timeline's one-second resolution the second set's +19% (about 1 s) could not be placed. Parity passed after the switch back (256 cases, +22).

Chapter 5 notes (measured on 2026-12-09 at `5cc7cb2`, on the same laptop, on the cluster deployed at 07:03 with that commit's images; methods as in Chapter 4 unless stated). The load average was 1.5–3.9 during the cluster measurements (07:45–08:03), 17–28 right after a Bazel server started and 50–100 while Rust compiled on every core. Later commits fixed a defect that measurement found, the load script and the desktop client's period links (PDR-005 §5.4); what they change in these figures is given in ³³ and ³⁹, and nothing else was measured again.
- ³² From branch creation (2026-12-08 23:25:25) to the first statement downloaded through the Chapter 5 stack, timed by its `ButtonPressed` event in Kafka (2026-12-09 04:28:48.545), 51 s after the Rust Worker was deployed (04:27:57): from then on, every service on the button's path (`button-worker`'s Worker, `button`, `settlement`) was Chapter 5's. This is Chapter 2's definition, the full stack. Earlier milestones: the first press through the Rust `button` at 02:36:13 (3 h 10 min 48 s; the Worker was still TypeScript), and the first after `portal-leptos` joined at 03:30:27 (4 h 5 min 2 s). The 22 presses at 23:26–23:28 are excluded: they were the opening parity run against the Chapter 4 stack. As in Chapters 3 and 4, the work after the first integrated deployment is not included (the desktop client, review fixes and final gates); to the last commit before measurement (`5cc7cb2`, 07:37:18) it is 8 h 11 min 53 s. It includes the defaults spike that came before any port. Chapter 5 went through **six implementation steps, each with an independent review, and six more code reviews after measurement: twelve independent code reviews up to `b362cee`**; see [PDR-005](docs/chapters/05-rust.md). The final redeploy over the running cluster took 83 s (`infra/up.sh` at `78bfc96`); a cold bootstrap was not re-timed.
- ³³ Chapter 4's method, with one correction: tokei reports Rust's `///` and `//!` doc comments as embedded Markdown, which Chapter 4's script dropped (with 113 Rust lines it made no difference); they are now added to Rust, 690 lines. Counted Chapter 4's way the total is 19,650 + 2,786. The script reproduces Chapter 4's 7,811 + 2,742 at `3112a02` and at Chapter 5's starting point (`2b9bb18`). **Rust 11,689**: the server workspace `rust/` 9,251, the Worker 208, the desktop client 2,117, and the unchanged Envoy Wasm filter 113; Leptos `view!` and Dioxus `rsx!` markup counts as Rust. TypeScript 4,193 (3,820 `.ts` and 373 `.tsx`), Starlark 2,498, shell 1,213, JavaScript 343 (of which the Rust Worker's two shims, 133), TOML 338 (the 14 `Cargo.toml` files), CSS 64, and two lines of C in a test fixture, not counted as a language. 28 TypeScript test files. Rust keeps its tests in the same files (`#[cfg(test)]`), so the main figure counts them as code; split off (to about ±20 lines, by where rustfmt puts closing braces), the total is 16,084 + 7,042, of which 4,256 are Rust test lines (server 3,479, Worker 68, desktop 709). Against Chapter 4: TypeScript −157 lines outside tests (the six services and the Worker were deleted and the kernel shrank, while `tools/` grew with the contract and markup generators, the desktop check and the Worker and transition tests) and +44 test lines; Rust +11,576 (+7,320 outside its tests); Starlark +504; shell +132; JavaScript +134; TOML +338. The hierarchy fix after measurement added 224 Rust lines (185 from `038dcda`, counted at `7923c4f`, and 39 from `6707a41`, counted at `78bfc96`; 38 outside Rust tests, 186 in them): at `78bfc96` the total is 20,564 + 2,786, Rust 11,913, or 16,122 + 7,228 with Rust's tests split off. `2f6b1c1` adds one comment line to `infra/up.sh` (shell 1,214, total 20,565), `4ffe914` 34 Rust lines to the desktop client, 30 of them a test (Rust 11,947; total 20,599 + 2,786, or 16,127 + 7,258 with Rust's tests split off), and `88bb9b6` 73 more, 70 of them its new test (Rust 12,020; total 20,672 + 2,786, or 16,130 + 7,328); the load script's changes are not counted (`tools/load` is excluded, as in Chapters 2–4). Languages: TOML is new; Rust is now the largest.
- ³⁴ npm, by Chapter 3's method: 5 direct (`neo4j-driver` left with the TypeScript hierarchy) / 449 lockfile entries, of which 4 workspace entries; of the 445 others, runtime 68, ESLint 108, Storybook 261 and other development tools 8. The derived `pnpm-lock.yaml`: 5 importers, 440 packages, 441 snapshots. **Crates**, direct / locked per Cargo workspace (the row gives the server's): server 12 / 274, of which the images build 248 (191 for linux arm64 and 130 for the host's build scripts and procedural macros; 253 with the tests); the Worker 3 / 81, all used (60 for wasm32, 44 on the host); the wasm-bindgen command-line tool 1 / 187 (151); the desktop client 10 / 571, of which its optimised build uses 364. Counted with `bazel cquery`, because crate_universe marks every crate compatible with every supported platform. The 26 server crates the images do not build are other platforms' (Windows, WASI, Hermit, Redox, UEFI), macOS TLS, `pkg-config` (for librdkafka's disabled build script) and development-only TOML crates. **Bazel modules** (`bazel mod graph`): 12 direct (Chapter 4's seven; hermetic_cc_toolchain 4.3.0, librdkafka and rules_rust_wasm_bindgen 0.75.0; rules_cc 0.2.17 and rules_python 1.7.0, transitive in Chapter 4) / 33 transitive, 45 resolved. boringssl, curl, lz4, mbedtls, openssl and zstd arrive through librdkafka's module, although the build turns TLS and HTTP off. `MODULE.bazel.lock` has 15,413 lines and 268 registry hashes; crate_universe's entry holds 1,117 generated repositories (3.54 MB). **What Bazel downloads besides** (macOS arm64 host, unpacked): Chapter 4's list without Bun, plus Rust's standard library for linux arm64 (1,000 MB), crate_universe's host cargo and rustc (619 MB), a nightly rustfmt (286 MB), which rules_rust registers by default and no target here uses, the zig 0.15.2 SDK (406 MB), CPython 3.11 (57 MB, for the desktop client's build) and librdkafka 2.16.0's sources (18 MB). Container images as in Chapter 4: 30 pod images (Chapter 4's 29 and `acme/portal-leptos`) + 2 = 32 (28 + 2 with api-edge at zero). `debian:bookworm-slim` is now the base of eight images.
- ³⁵ `bazel build --disk_cache= --remote_cache= //:images`, now ten images (eight under `rust/`, the two Next apps). **Warm**: median of 5 (0.375, 0.350, 0.362, 0.341 and 0.366 s) at load average 4.4; a first set, during which the load rose to 18, gave a median of 0.392 s and was taken again. **Cold** (`clean --expunge` and the repository cache emptied): median of 3 (989.977, 1,011.785 and 1,448.194 s), each started at load average 23–28 left by the previous build. The three did the same work, 3,414 processes (Chapter 4: 366), with critical paths of 229–283 s (Chapter 4: 21–25 s): the actions alone now take four to five minutes. `//:images` downloads 798 MiB (Chapter 4: 486 MiB); throughput fell from 1.5 to 0.7 MB/s in the third run. **With the downloads kept** (`clean --expunge` alone): **347.0 s** (344.643, 346.969 and 413.293 s; Chapter 4: 28.3 s), critical paths 196–339 s, longer the higher the load each started at (25, 56 and 93). Server crates are compiled for linux arm64 (191) and, for build scripts and procedural macros, for the host (130), 73 of them for both; librdkafka's C is compiled with zig, and the Worker for wasm32. The Bazel server's peak RSS during these builds was 543–1,031 MiB (Chapter 4: 392–672 MiB). For reference, the determinism gate's builds (new output bases, repository cache kept) took 283.5 and 300.3 s for the images and 473.5 s with `bazel test //...` first. **The desktop client** (`bazel build -c opt //desktop/dashboard`, one run each for lack of time): 385.4 s with downloads (386 MiB, among them zig, which it does not use, 115 s), 234.8 s with them kept, warm 0.267 s (median of 5). The binary is 22,976,384 B (`fastbuild`: 73,597,736 B).
- ³⁶ Chapter 4's method and script, revision `api-edge-r5`. api-edge running (load 1.5): **4.32 GiB**, `anon` **3.26 GiB**, per-pod working sets 3.13 GiB. Scaled to zero: 4.21 GiB, `anon` 3.16 GiB, per-pod 3.03 GiB. The five Rust services that always run (button, counter, hierarchy, interactions, settlement) went from 441 MiB to 208 MiB in all; their application containers alone from 273.3 MiB to **27.8 MiB** (button 66.3 → 2.5, counter 45.0 → 9.3, hierarchy 70.2 → 4.5, interactions 44.7 → 2.5, settlement 47.1 → 9.0), so each of those pods is now mostly its Istio proxy (35–38 MiB). `portal-leptos` adds 36 MiB, 1.1 MiB of it the application. button-worker rose from 55 to 63 MiB (its application from 21.9 to 27.8 MiB: the Rust Worker's WebAssembly under the same workerd), 22% of its 128 MiB limit, and peaked at 99.4 MiB under 1,000 users. Kafka, Neo4j, Dgraph and api-edge also read 14–79 MiB lower, which the chapter did not cause. Memory outside the pods: 1.19 GiB (Chapter 4: 1.08).
- ³⁷ Chapter 3's script: 30 warm-up requests, then 500 sequential downloads of `/m/M001/2026-07.csv`, nearest-rank percentiles; all 200, maximum 50.30 ms; load average 2.1, Bazel shut down. This is the second of two runs. The first (load 2.5) gave 3.97 / 4.74 ms, a p95 36% below Chapter 4's, outside ±30%, so it was taken again at a similar load: −33%, the same direction. The p95 is also below Chapter 3's (5.27 ms); whether Chapter 4's 7.46 ms reflected contention, this measurement cannot tell. The API, warm (not a §9 row; `api-edge` is unchanged): p50 5.28 ms / p95 6.30 ms.
- ³⁸ Counted as in Chapter 3. api-edge running: 30 pods / 44 containers; scaled to zero: 29 / 41. The one more pod is `portal-leptos`, with its application and Istio's native-sidecar proxy.
- ³⁹ Chapter 3's method: 18,571 YAML lines (16 hand-written files, 1,621 lines, and the 16,950 vendored Knative lines) plus 87 non-YAML lines (the two `next.config.ts`, 23 and 21, and `config.capnp`, 43, grown from 27 to load the Rust Worker's glue and WebAssembly) = 18,658. The 101 more YAML lines are `portal-leptos`'s identity, Deployment, Service and policy, and counter's transition policy (`05-identities.yaml` +5, `24-transition-counter.yaml` +19, new, `25-authorization.yaml` +27, `40-services.yaml` +50). Hand-written configuration by the same method: 1,708. **Outside the figure**: Chapter 4's build configuration, now 2,540 lines (Starlark 2,498: `MODULE.bazel` 319, 28 `BUILD.bazel` files 1,438, five `.bzl` files 741; `.bazelrc` 22, `.bazelversion` 1, `.bazelignore` 7, `pnpm-workspace.yaml` 12), and, new, 14 `Cargo.toml` files of 338 lines, both also counted in ³³. Chapter 3's non-YAML configuration outside the figure: 231 lines. All hand-written configuration together: 4,817 lines (Chapter 4: 3,865). Not counted: the lockfiles, 31,889 lines (`bun.lock` 975, `pnpm-lock.yaml` 4,262, `MODULE.bazel.lock` 15,413 and four `Cargo.lock` files 11,239; Chapter 4: 6,135), and the patches, 465 lines (librdkafka's five, 428 lines, are new). The longest `BUILD.bazel` is the Worker's, 303 lines. The commits after measurement changed no configuration. The longest line is still the 28,754-character Wasm filter.
- Determinism (S-05; not a §9 row): `tools/determinism.sh` now compares 13 artifacts, the ten images, the Wasm guard and its manifest, and the Worker's WebAssembly as rustc writes it (so a rustc difference can be told from a wasm-bindgen one). In the final gates (`75baaa4`, whose images `5cc7cb2` left unchanged): **13 / 13** in one run, run 1 against run 2 and run 1 against run 3, 1,104 s in all. After the hierarchy fix, at `7923c4f`, one run gave 13 / 13 again, with only the hierarchy image changed; `6707a41` then changed that image by 31 bytes (a doc comment moved its panics' line numbers), and determinism was not run again. The image binaries are stripped: unstripped, they differed wherever C was compiled, because zig wrote the sandbox directory into the debug information. `tools/rust-determinism.sh` builds one binary with the services' native code twice in empty output bases, optionally emptying zig's caches outside Bazel first. The scope is Chapter 4's: one build machine with its Next key secret.
- Layer cache (C-16; not a §9 row): Chapter 4's script, for ten images, one warm rebuild after each change, at load average 28–35 right after the cold builds unless stated. A comment line appended to `rust/button/src/main.rs`: 3.996 s; the binary was rebuilt to the same bytes, **0 of 10 images changed** (Chapter 4: 1.408 s, 6 of 9, one 93,318 B layer). A comment that moves code lines is different: the binary records its panics' line numbers. A C comment appended to the line librdkafka's `src_rd.h.patch` changes: 24.412 s, 0 of 10. Dependencies are now Cargo's. Adding tokio's `fs` feature, already enabled by another crate, took 229.227 s with no action run, all of it crate_universe re-resolving the workspace, and changed nothing. Adding `serde_json`'s `float_roundtrip`, which changes the code (load 2.3): 194.294 s, 31 s of it on the actions' critical path, and **7 of 10 images got a new layer, 14,081,330 B in all** (Chapter 4's kafkajs change: 18.783 s, 4 layers, 22,346,293 B). Layers are gzip. The ten image archives total 490,408,960 B (Chapter 4: 766,687,744 B); each Rust service image is 29.0–31.5 MB, 28.1 MB of it the Debian base (Chapter 4's Node service images: 81–82 MB).
- API cold start (not a §9 row): Chapter 4's method, revision `api-edge-r5`, the same Next app: median **5.58 s** (4.71–6.25 s, n=5) at load average 1.5–2.4, 17% below Chapter 4's 6.69 s and within ±30%, so not repeated.
- Desktop client (not a §9 row): the optimised binary, headless, against the deployed stack, at load average 4.6–4.8. Drawing `/m/M001/2026-07.html` to HTML took about 0.07 s (0.046–0.109 s, four runs; a fifth got a 502 from the hierarchy defect) at 24–27 MB peak resident memory. A press through the test seam took 0.062 s (median of 5) and saved the 1,639-byte statement, byte for byte the baseline's, at 27 MB. The windowed app was not opened during the measurement (it was checked by hand afterwards, §11), and the real save dialog was not timed.

### 9.1 What if we have 200,001 users?

S-01's question, answered on one laptop (10 cores, Kubernetes in a 6-CPU / 12 GB VM). Each virtual user opens the statement page, presses the button and pauses for a second. Every step records whether the press contract still holds: the counter must rise by exactly the number of CSV responses the users received.

| Users | Load from | Throughput | Failed | p50 / p95 | Presses received / counted | What gave way first |
|---|---|---|---|---|---|---|
| 100 | laptop | 48 req/s | 5.8% | 102 ms / 3.0 s | 2,371 / 2,371 | Nothing, yet |
| 1,000 | laptop | 1,076 req/s attempted | 97.4% | — | 1,694 / 1,697 | **The laptop-to-VM port forwarder.** The cluster itself was unharmed |
| 1,000 | inside the cluster | 157 req/s | 52.7% | 4.5 s / 10.1 s | 5,516 / 5,516 | The ingress gateway, saturated at its 0.2-CPU limit |
| 5,000 | inside the cluster | 450 req/s attempted | 96.4% | — / 7.2 s | 1,480 / 1,588 | **The ingress gateway, OOMKilled five times** at its 256 MiB limit |
| **200,001** | inside the cluster | 0 | — | — | 0 / 0 | **The load generator.** k6 was OOMKilled while creating its virtual users, before sending a single request |
| 1,000 | inside the cluster, **Chapter 2**²² | 137 req/s | 52.2% | 5.2 s / 10.9 s | 4,907 / 4,907 | Not attributed; no pod restarted |
| 1,000 | inside the cluster, **Chapter 3**²³ | 139 req/s | 40.7% | 4.9 s / 11.1 s | 6,451 / 6,451 | Not attributed; no container restarted |
| 1,000 | inside the cluster, **Chapter 5**⁴⁰ | 150 req/s | 46.1% | 4.75 s / 10.3 s | 6,040 / 6,040 | **The sidecars**: five pods' Istio proxies at their 0.1-CPU limit; no container restarted |

²² Chapter 2 re-ran only the 1,000-user in-cluster step, on the `b781bcd` deployment: a 30 s ramp to 1,000 users, a 60 s hold and a 10 s ramp down, with the same k6 script and `tools/load/in-cluster.sh`. Chapter 1's stage definitions were not recorded, so the comparison assumes the same shape. The ingress gateway's limits are unchanged from Chapter 1. Compared with Chapter 1 the step served 13% fewer requests per second at slightly higher latency, with about the same failure rate, and the press contract held exactly.

²³ Chapter 3 re-ran the same step with the same script and stage shape, on the `27d8791` deployment: 14,940 requests, 138.8 req/s, counter 18,080 → 24,531 (+6,451, equal to the CSV responses). Load average 2.7 → 1.9. The users' path (pages and CSV) does not include `/api/`, but the script reads the counter through `/api/counter.json` before and after, and that read passed the activator and started a new api-edge pod. The new pod name changed the script's restart listing, so the script exited 1 under `pipefail`; no container restarted and the k6 job completed. Compared with Chapter 2 the step served about the same requests per second (139 against 137), with fewer failures (40.7% against 52.2%), a similar p50 and p95, and 31% more statements downloaded (6,451 against 4,907); the press contract held exactly. The cause of the lower failure rate was not investigated.

Chapter 4 did not re-run the step: it changed how the images are built, not the users' path through them (PDR-004 D8).

⁴⁰ Chapter 5 re-ran the step (PDR-005 D9), because every service on the users' path changed, with the same script and stage shape, on the `5cc7cb2` deployment at load average 1.5 → 3.9: 15,274 requests, 150.1 req/s, counter 27,670 → 33,710 (+6,040, equal to the CSV responses and to the change in Kafka's end offset). A sampler read every container's CPU, CPU pressure and memory each 5 s. The Istio proxies of button, button-worker, portal-next, settlement and `portal-leptos` sat at their 100m CPU limit (0.100–0.102 cores, CPU pressure up to 38–58%); the ingress gateway used 0.133 of its 0.2 cores and portal-next's application 0.252; the Rust applications used 0.011–0.047 cores and the Worker 0.041. Some containers read zero CPU and were left out of the judgement. Throughput and failures are close to Chapter 3's: rewriting the services did not move the limit, because the services were not it. The script exited 1 for Chapter 3's reason (the counter read started a new api-edge pod). It also did not return by itself: kubectl 1.37 reads `wait --for=condition=complete --for=condition=failed` as both conditions, so after the Job completed the wait was ended by hand, without effect on the result. The script has since been rewritten (§11, Chapter 5).

Findings:
- Seven microservices, two graph databases and an event log all sit behind **one gateway pod with a fifth of a CPU**, sized to fit the laptop. It is the system's scaling limit.
- Chapter 5, the first run that sampled each container, found the limit at 1,000 users in **five pods' Istio proxies, each at its tenth of a CPU**, while the Rust applications behind them used less than a twentieth. Chapters 2 and 3 did not sample the proxies, so they may have been the limit there too.
- One request per connection (Chapter 0's behaviour, reproduced exactly) means every request opens a new TCP connection. From the laptop, that was enough to take down the VM's port forwarder before the cluster noticed.
- While the system held, the press contract held exactly. Where it gave way, it counted presses the users never received (+3, +108): responses the server wrote successfully into connections that were already failing. Chapter 0's contract anticipated precisely this: *the server cannot know*.
- User 200,001 never existed, not even as a simulation.

## 10. Long-Range Strategic Horizon

| Initiative | Sponsor | Target |
|---|---|---|
| Rust operating system | S-06 | 2030 |

## 11. Operating Instructions

Instructions are expected to grow monotonically.

### Chapter 0 — Baseline

Requires Perl 5 built with 64-bit integers (the macOS and most Linux system perls qualify). Core modules only; nothing to install.

```sh
cd baseline
perl button.pl generate          # synthetic data -> data/  (fixed seed)
perl button.pl build             # pages, statements, API, counter -> out/
perl button.pl verify            # check data and output against ../golden/
perl button.pl serve             # http://127.0.0.1:8097/
```

The button counter is refreshed by `build`. In accordance with S-07, this is the job of cron:

```cron
* * * * * cd /path/to/shipping-a-button/baseline && /usr/bin/perl button.pl build >> logs/cron.log 2>&1
```

The baseline is frozen (P-4). It is the reference every later chapter is measured and verified against.

### Chapter 2 — Stack & Runtime

Chapter 2 replaces Chapter 1's `npm` commands. Requires Perl, Node 24, **Bun 1.3.5** (enforced by `up.sh`), Docker (a 6-CPU / 12 GB VM was used), kind, kubectl and istioctl.

```sh
cd services
bun install --frozen-lockfile
bun run test           # node --test underneath, not bun test (see C-02)
bun run typecheck      # services, portal-next and api-edge
cd ..
./infra/up.sh          # kind cluster, Istio, stores, nine images; runs install, test and typecheck first
```

Verify against the baseline (settlement forwarded in another terminal with `kubectl --context kind-shipping-a-button -n acme port-forward service/settlement 18080:8080`):

```sh
perl baseline/button.pl build
docker create --name s acme/portal-next:chapter-2 && docker cp s:/app/services/portal-next/.next/static ./static && docker rm s
node tools/parity.ts --base-url http://127.0.0.1:8098 --settlement-url http://127.0.0.1:18080 --downloads 3 --static-dir ./static
```

`--static-dir` is optional and must come from the deployed image: a local `next build` has another build ID. Do not run other button traffic during parity; each run adds its own presses to the history. See [Run and verify](docs/architecture/chapter-2.md#run-and-verify).

### Chapter 3 — Maintenance

Chapter 3 keeps Chapter 2's toolchain and commands; images are tagged `chapter-3`. `./infra/up.sh` now also installs Knative Serving from the vendored, checksummed manifests in `infra/knative/` and deploys `api-edge` as a Knative Service. Before it touches the cluster it runs six gates in `services/`, and stops on the first non-zero exit:

```sh
cd services
bun install --frozen-lockfile                # the lockfile is authoritative
bun run test                                 # node --test (see C-02)
bun run typecheck                            # services, portal-next, api-edge and design-system
bun run lint                                 # S-04: no effect hooks; S-03: console.log only
bun audit                                    # C-06: any advisory fails
bun run --cwd design-system storybook:build  # proves the glob override (SECURITY.md §2.3)
cd ..
./infra/up.sh
```

Judge each by its exit code, not by the absence of output. The design system's Storybook also runs locally (`bun run --cwd design-system storybook`, port 6006); it is not deployed.

Verify against the baseline as in Chapter 2, with the Chapter 3 image:

```sh
perl baseline/button.pl build
docker create --name s acme/portal-next:chapter-3 && docker cp s:/app/services/portal-next/.next/static ./static && docker rm s
node tools/parity.ts --base-url http://127.0.0.1:8098 --settlement-url http://127.0.0.1:18080 --downloads 3 --static-dir ./static
```

`/api/` scales to zero 90–95 s after its last request, and the next request waits several seconds for a cold start; parity passes either way. To run it cold, wait until `kubectl --context kind-shipping-a-button -n acme get pods -l serving.knative.dev/revision=api-edge-r3` lists no pods. See [Run and verify](docs/architecture/chapter-3.md#run-and-verify).

### Chapter 4 — Build

Chapter 4 builds, tests and packages everything with Bazel. It needs Chapter 3's toolchain (Perl, Node 24, Bun 1.3.5, Docker, kind, kubectl, istioctl 1.31.2) and also:

- **Bazel 9.3.3**, through Bazelisk (`brew install bazelisk`), which reads `.bazelversion`. `up.sh` requires `bazel --version` to name that version.
- **A macOS arm64 build host.** Bazel runs the darwin arm64 builds of shellcheck and, in the Worker's test, workerd (Chapter 4 ran Bun's, for the Worker bundle that Chapter 5 removed), and `next build` runs on the host, whose traced `sharp` binaries the Next images swap for linux arm64 ones; the images themselves are linux arm64. `up.sh` checks `uname -sm` and stops on anything but `Darwin arm64`. On another host `bazel test //...` stops during analysis: the macOS-only actions find no execution platform. Chapter 3 built every image inside Docker and checked no host, so any arm64 host with Docker, a Linux one included, could build them; Chapter 4 stops on such a Linux host.
- Machine-local Bazel settings, such as `--output_user_root` or a repository cache, go in `.bazelrc.user`, which git ignores.

**The build machine's secret.** The first build writes 32 random bytes, in hex, to `~/.config/shipping-a-button/next-build-secret` (under `$XDG_CONFIG_HOME` if set), mode 0600, and prints where. The Next keys in the portal-next and api-edge images are derived from it ([SECURITY.md](SECURITY.md) §2.7). **Back it up.** A build without it writes a new one, and those two images get new keys and new digests; the other seven do not change. To use a kept copy, point Bazel at it, for example in `.bazelrc.user`:

```
common --repo_env=SAB_NEXT_BUILD_SECRET=/absolute/path/to/next-build-secret
```

A path there that does not exist fails the build instead of writing a new secret, as do a relative path and a file that gives group or others any permission (read, write or execute).

**Bring-up.** `./infra/up.sh` deploys images tagged `chapter-4`, and `api-edge` as the Knative revision `api-edge-r4`. Before it touches the cluster it checks the tools, Node 24, Bun 1.3.5, the Bazel version and the host, regenerates the baseline data against `golden/`, and runs these gates, stopping on the first non-zero exit:

```sh
cd services
bun install --frozen-lockfile    # bun.lock is authoritative
../tools/pnpm-lock.sh check      # Bazel's pnpm-lock.yaml still derives from it and resolves the same (C-02)
bun audit                        # C-06: any advisory fails
cd ..
bazel test //...                 # builds every target and runs every test (37 test targets)
```

`bazel test //...` replaces Chapter 3's `bun run test`, `bun run typecheck`, `bun run lint` and Storybook build gates: it runs the same tests, the four typecheck projects, the lint gate and the Storybook static build on the graph the images are built from, and adds the committed Wasm manifest check, `next-render` against the real Next build, the lockfile and kafkajs patch cross-checks, the Next key check and shellcheck. The `bun run` scripts still work on Bun's install. Then `up.sh` brings up kind, Istio and Knative as in Chapter 3, runs `bazel build //:images`, and for each of the nine images `bazel run //services/<name>:image_load` (into Docker as `acme/<name>:chapter-4`) and an import into kind. Judge every step by its exit code.

Other commands, from the repository root:

```sh
bazel build //:images                    # the nine images
bazel run //:http1_guard_yaml            # after editing infra/envoy/http1-guard.rs: rewrite the Wasm payload in infra/k8s/20-mesh.yaml
tools/pnpm-lock.sh write                 # after any change to services/package.json or bun.lock
tools/determinism.sh [work directory]    # three builds in empty output bases; exit 0 = all 11 digests equal
tools/next-stale-inputs.sh [work directory]   # next build reads only its declared inputs; exit 0 = yes
```

`tools/pnpm-lock.sh check` exits 1 if a derived file is out of date or the lockfiles disagree; `write` regenerates `services/pnpm-workspace.yaml`'s overrides from `package.json`, and `services/pnpm-lock.yaml` from `bun.lock`. Both run in a temporary copy, with install scripts off, and leave `services/node_modules` alone.

`tools/determinism.sh` takes an empty or new work directory, or makes a temporary one. It builds the nine images, the Wasm guard and its manifest three times, each in a new, empty output base with the disk and remote caches off, the third after `bazel test //...` as `up.sh` does, and exits 0 when all 11 digests agree, 1 when any differs (after listing the first differing layer entries), and 2 when it cannot start (a work directory that is not empty, or `//:images` not naming nine images). A build or test that fails stops it with Bazel's own exit code (1 for a build error, 3 for a failing test), so an exit 1 means a difference only if the comparison lines (`determinism: run 1 vs run 2: …`) were printed. It is heavy, three full builds (49, 49 and 167 s at `3112a02`), so it is not an `up.sh` gate. Its result holds for this machine and its secret (PDR-004 D3).

`tools/next-stale-inputs.sh` copies the working tree and, in a new output base, builds api-edge's image tree, adds a route, builds, deletes the route and builds again. It exits 0 when the last tree equals the first, 1 when they differ (a deleted route survived), and 2 when it cannot check (a build or any other step failed). About a minute (78 s at `3112a02`); not an `up.sh` gate either.

Verify against the baseline as in Chapter 3, with the Chapter 4 image:

```sh
perl baseline/button.pl build
docker create --name s acme/portal-next:chapter-4 && docker cp s:/app/services/portal-next/.next/static ./static && docker rm s
node tools/parity.ts --base-url http://127.0.0.1:8098 --settlement-url http://127.0.0.1:18080 --downloads 3 --static-dir ./static
```

The Chapter 3 commands above name `chapter-3` and `api-edge-r3`; from Chapter 4 they are `chapter-4` and `api-edge-r4`. Run cold, the first `/api/` request waits for a pod; right after `up.sh` on a loaded machine it can exceed parity's 15 s fetch timeout, as the final run's first attempt did. Run it again once `/api/` answers. See [Run and verify](docs/architecture/chapter-4.md#run-and-verify).

### Chapter 5 — Rust

Chapter 5 keeps Chapter 4's toolchain, build host and gates. Rust need not be installed: Bazel fetches Rust 1.96.0 for the host, linux arm64 and wasm32, the zig C toolchain and, for the desktop client, CPython 3.11. An installed Rust is needed only to work on a crate with `cargo` (`rust/Cargo.toml` and `Cargo.lock` are what Bazel reads, D5). The first `bazel build //:images` after a clone fetches about 800 MiB and compiles the crates the images use (248 of the server's 274, the Worker's 81, 151 of the wasm-bindgen tool's 187, none of the desktop client's), which on the measuring laptop took 16 to 24 minutes and drove the load average to 50–100; `up.sh` runs `bazel test //...` first, which also builds the tests and the desktop client and was not timed from a clone. Do not run either beside a cluster you are measuring.

**Bring-up.** `./infra/up.sh` runs Chapter 4's gates, where `bazel test //...` now has 48 test targets (each crate's tests, the contract tests in both languages, the Worker under workerd, the desktop client's tests), then builds the **ten** images and deploys them tagged `chapter-5`, with `api-edge` as the Knative revision `api-edge-r5`, and prints `Chapter 5 ready: http://127.0.0.1:8098/`. Over a running Chapter 4, a transition policy keeps the old portal-next pods able to read counter's data port until they are gone. If `up.sh` stops before that (a failed step exits 1; SIGINT, SIGTERM or SIGHUP exit 130, 143 or 129), it says on stderr when it kept that policy, and the next successful run deletes it.

Other commands, from the repository root:

```sh
bazel build //:images                              # the ten images
tools/determinism.sh [work directory]              # exit 0 = all 13 digests equal (the ten images, the Wasm guard and its manifest, the Worker's Wasm)
tools/rust-determinism.sh [--clear-zig-caches] [work directory]   # one Rust binary with librdkafka and ring, built twice; exit 0 = equal
node tools/contract-golden.ts                      # rewrite testdata/contract/ after changing the TypeScript kernel, a design-system component or a fixture
```

`tools/determinism.sh` now exits 2 unless `//:images` names ten images; otherwise it behaves as in Chapter 4. `tools/rust-determinism.sh` exits 0 when the two binaries are equal, 1 when they differ and 2 when the work directory is not empty; a failed build stops it with Bazel's exit code. `--clear-zig-caches` empties zig's caches outside Bazel (`/var/tmp/zig-cache`, `~/.cache/zig`) before each build; they are shared by every zig build on the machine. The contract files are checked by `bazel test //...` from both sides (`//tools:contract_test`, `//rust/kernel:contract_test`, `//rust/portal-leptos:unit_test`), so a change on one side fails until the files are regenerated and the other side agrees.

**The fault probe**, for C-15's hop through `portal-leptos`: induce a failure (an Istio abort or delay on the hop), then

```sh
node tools/fault-probe.ts --base-url http://127.0.0.1:8098 --path /m/M001/2026-07.html --repeat 20 --expect truncated
```

`--expect truncated` passes when every response is a 200 that ends early (settlement or counter failing for `portal-leptos`, or `portal-leptos` failing or slower than 10 s); `--expect 503` when `portal-leptos` has no ready pod. It exits 1 unless every response met the expectation.

**The desktop client** (macOS arm64 only, like the build host):

```sh
bazel build -c opt //desktop/dashboard
bazel run -c opt //desktop/dashboard -- /m/M001/2026-07.html   # opens a window at that page (default /)
ACME_DESKTOP_BASE_URL=http://127.0.0.1:8098 bazel-bin/desktop/dashboard/dashboard   # the portal it reads; this is the default
node tools/desktop-check.ts --binary bazel-bin/desktop/dashboard/dashboard        # against the deployed stack and the baseline; --no-press for check ① only
```

Build it with `-c opt`. Dioxus Native 0.7.10 compiles only with its hot-reload feature, which in Bazel's default mode links a development-server client that connects to `DIOXUS_DEVSERVER_IP` and `DIOXUS_DEVSERVER_PORT` if they are set; the optimised build leaves it out. Each request to the API gives up after 15 s, as parity's do: opened while `/api/` is scaled to zero on a loaded machine, a screen can fail with `Could not load …: error sending request` before api-edge's cold start ends; open it again once `/api/` answers. `dashboard --dump-html PATH [--press]` draws one screen headless and prints its HTML, after pressing its button with `--press`. `ACME_DESKTOP_SAVE_PATH` is a test seam for that mode only: an absolute path saves the statement there, an empty value cancels the dialog, and unset is refused (exit 2); the window never reads it and always opens the save dialog. `tools/desktop-check.ts` exits 0 when ① all 73 screens give the baseline's figures and ② each press through the seam saved the baseline's statement and was counted once; each run with presses adds four presses to the history, so do not run it during parity. The real save dialog was checked by hand on 2026-12-09, after the measurement, with a `fastbuild` binary wrapped in a local app bundle: on `/m/M001/2026-07.html` its "Download settlement statement (CSV)" button opened the real macOS save panel, proposing `acme-statement-M001-2026-07` in Documents (Finder hides the `.csv` extension by default); Cancel closed it, no file was written, and the counter read 33,805 (M001: 33,782) before and after.

Verify against the baseline as in Chapter 4, with the Chapter 5 image:

```sh
perl baseline/button.pl build
docker create --name s acme/portal-next:chapter-5 && docker cp s:/app/services/portal-next/.next/static ./static && docker rm s
node tools/parity.ts --base-url http://127.0.0.1:8098 --settlement-url http://127.0.0.1:18080 --downloads 3 --static-dir ./static
```

**The 1,000-user load step** (§9.1). It runs k6 in a Job inside the cluster, against the ingress gateway, with the `grafana/k6:2.3.0` image already loaded into the kind node, and **presses the Button for real**: every CSV it is answered adds to the counter (6,040 in Chapter 5's run). Do not run it during parity.

```sh
tools/load/in-cluster.sh u1000 '[{"duration":"30s","target":1000},{"duration":"60s","target":1000},{"duration":"10s","target":0}]' ./load
```

It writes `<label>.log` (k6's log), `<label>.result` (`label=… job=… k6_end=… counter_before=… counter_after=… SUMMARY {…}`) and the containers' restart counts before and after, and prints any change in them. `job=` is `complete`, `failed(<reason>)`, `unfinished`, `deleted` or `unreadable`; `k6_end=` is k6's end reason, `no-pod` when its pod is gone and `unreadable` when the pod could not be read. Runs with the same label must not overlap: each deletes any Job of its label, whichever run created it. Every request kubectl sends gives up after 10 s, each wait for a delete after 120 s, and a failed delete is tried once more; in the worst case the script returns after about 38 minutes. An interrupt after the create runs a delete first, and each further one during that delete starts it over, up to about 9 minutes more each time (about 48 minutes in all with one): interrupts cannot cut a delete short, which matters with the API server unreachable, and only SIGKILL stops the script sooner, leaving what it had not deleted. When it returns, none of its load is running, unless it printed `in-cluster.sh: could not delete job/<label> or its pods, which may still be running`, or that a create which timed out or was interrupted may still start the Job; or unless it was interrupted while deleting an old Job of the label before the create (129, 130, 143 below), when that Job may still run and nothing is printed. Exit codes, and what each leaves behind:

| Exit | When | Left behind |
|---|---|---|
| 0 | The Job completed and k6's `SUMMARY` was read from its log | The Job and its finished pod |
| 1 | The Job failed: k6 failed, or it ran past the Job's 900 s deadline and Kubernetes stopped it | The Job, and when k6 failed, its ended pod and log. At the deadline Kubernetes removes the pod, so `k6_end=no-pod` and k6's log and `SUMMARY` are lost |
| 2 | The Job neither completed nor failed within 960 s | Nothing: the script saves what log there is, deletes the Job and its pods, and waits until they are gone |
| 3 | The step did not run: an old Job of the label could not be deleted (it may still be running), the namespace or k6's script could not be applied, or the create failed (the stages break the YAML, a Job of the label appeared again, or the request failed or timed out) | When the old Job could not be deleted, that Job, as stderr says. After a failed create, nothing: any Job of the label is deleted, so a create that timed out but went through has its Job deleted, perhaps after k6 started. But a create that timed out can also create the Job, and its load, later; stderr says so and to check with `kubectl -n loadtest get job <label>` |
| 4 | The Job was deleted while the script waited, or the last read of it before the 960 s ran out failed (failed reads are retried) | Nothing, as for 2 |
| 5 | The Job completed, but k6's `SUMMARY` could not be read (stderr says so) | The Job and its pod |
| 64 | Not three arguments, or the label is not a DNS-1123 label | Nothing; it sends no request |
| 129, 130, 143 | Interrupted (HUP, INT, TERM) | From the create until the Job has ended or the script has tried to delete it, nothing: it deletes the Job and its pods first, and if the create was under way, says the Job may still appear, as for 3. Otherwise it exits without deleting anything: before the create nothing of its own runs, but an old Job of the label it was deleting may still run, and nothing is printed. bash acts on a signal once the running command returns: Ctrl-C signals kubectl too, so it exits at once; a TERM or HUP sent to the script alone (`kill`, `timeout`) waits for the running kubectl call, up to about 130 s during a delete's wait |

Behaviour changes, against Chapter 4's script (which Chapter 5's measurement still used, §9.1⁴⁰):

- **When the Job completes or k6 fails**, Chapter 4 waited until its 900 s `kubectl wait` timed out (kubectl 1.37 waits for `complete` and `failed` both); Chapter 5 notices within about 2 s, then reads the pod and its log and pauses 15 s before reading the counter, as Chapter 4 did after its wait, and exits as the table above says.
- **When the Job cannot be created** (the stages break the YAML, an old Job of the label could not be deleted, or one appeared again) **or the namespace or k6's script cannot be applied**, Chapter 4 ran on, with no Job or with the old one, and recorded an empty result or the old Job's, exiting 0 (or 1, see below); Chapter 5 exits 3.
- **When k6 runs past 900 s**, Chapter 4 stopped waiting and left k6 running; Chapter 5's Job deadline stops it, and the script exits 1 without k6's log.
- **When the Kubernetes API does not answer**, Chapter 4's kubectl calls could wait indefinitely; Chapter 5 gives up each request after 10 s.
- **When it is interrupted or hung up on while the Job runs**, Chapter 4 left the Job running; Chapter 5 deletes it and exits 130, 143 or 129.
- **When Ctrl-C reaches it while it deletes an old Job of the label**, Chapter 4 carried on, created the Job and ran the whole step: kubectl 1.37 exits 1 on SIGINT while it waits for a delete, and bash without a trap then goes on. Chapter 5 exits 130 and creates nothing.
- **When any container restarted or was replaced during the step**, Chapter 4 exited 1 (the status of its last comparison) whatever the Job did; Chapter 5 still prints the changes, and its exit code follows the table above. Chapter 4 exited 0 otherwise, also when k6 had failed or its log was lost.
- **When the arguments are missing**, Chapter 4 exited 1, like a failed Job in Chapter 5; Chapter 5 exits 64. **When the label is not a valid Job name** (capitals or underscores, say), Chapter 4 ran on without a Job and recorded an empty result; Chapter 5 exits 64 before any request. Chapter 5 also refuses a label with dots, which Kubernetes accepts as a Job name, because it requires a DNS-1123 label.
- **When the Job completed but k6's `SUMMARY` was lost**, Chapter 4 exited 0 (or 1, see above); Chapter 5 exits 5.

Commands above that name `chapter-4` and `api-edge-r4` take `chapter-5` and `api-edge-r5` from Chapter 5. A cold build of the images, or anything else that saturates the laptop, can starve the cluster beside it; the probes of every Rust service timed out during the measurements, and before its fix hierarchy then returned wrong answers ([PDR-005](docs/chapters/05-rust.md) §5.4). See [Run and verify](docs/architecture/chapter-5.md#run-and-verify).

Contributions are governed by [CONTRIBUTING.md](CONTRIBUTING.md), dependency policy and vulnerability reports by [SECURITY.md](SECURITY.md), and the API by [docs/api.md](docs/api.md). The code is licensed under the [MIT License](LICENSE).

---

## Appendix A — Glossary

| Term | Definition |
|---|---|
| **Button** | An interactive element which, when pressed, downloads a CSV file. The sole deliverable of this programme and the subject of approximately nine chapters of architecture. |
| **Stakeholder** | A person with an opinion and no delivery obligation. |
| **Alignment** | The state in which all stakeholders' advice has been implemented, regardless of compatibility. |
| **Chapter** | A unit of delivery in which advice is accepted and its cost is measured. |
| **Baseline** | What would have shipped in two days. |
| **Cascade** | The process by which one accepted recommendation renders another mandatory. |
| **Rewrite** | Replacing working code with code that produces the same numbers, together with the files that prove it does. |
| **Golden file** | Output written by a program in one language so that a program in another language can be told it is wrong. |
| **Sidecar** | A container attached to every service which, once the service is rewritten in Rust, uses more memory than the service and sets its speed. |
| **Cancellation** | In Rust, a question nobody waits to hear answered; in a shared connection pool, an answer delivered to someone else. |

## Appendix B — Disclaimers

- **Acme Payments** is fictional. All data is synthetic and generated from a fixed seed. Any resemblance to real merchants, transactions or settlement policies is coincidental.
- This project is an independent homage to *"Shipping a button in 2026…"* by Kai Lentit. It is not affiliated with or endorsed by the creator. The video is linked, not reproduced; stakeholder advice is paraphrased.
- Stakeholder portraits are small stills from the video, used for identification and commentary with credit to the creator, each linking back to the original. They are excluded from the repository's [MIT License](LICENSE). They will be removed promptly at the creator's request.
- Nothing in this repository is a recommendation. Most of it is the opposite.
