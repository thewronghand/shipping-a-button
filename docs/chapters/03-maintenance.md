# PDR-003 — Chapter 3: Maintenance

> Post-Delivery Review. *Have you considered serverless?*

| Document control | |
|---|---|
| Document ID | `SAB-PDR-003` |
| Chapter | 3 — Maintenance |
| Sponsoring stakeholders | S-03 (Growth), S-04 (Open source) |
| Status | Delivered |
| Review rounds | 2 independent reviews over 1 implementation round and 2 review-fix passes (FAIL, PASS) |
| Parity | 256 cases (190 from Chapter 2, 66 new), counter +22, with the API scaled to zero and running; 11 client assets byte-exact |
| Supersedes | An API that was always on, and a style sheet in a string |

---

## 1. Mandate

S-03 recommended serverless, a design system, WebGPU and `console.log()`, and the installation of an authentication package of unspecified provenance. Its later advice (A/B testing, targeting rules, global rollout, kill switch, feature flags) belongs to Chapter 8. S-04 recommended publishing the project for transparency and community, removing all `useEffect`, and providing documentation and a README.

Chapter 3 accepts all of it (P-1) on top of Chapter 2, and again changes no figure, statement byte or press (P-3, P-5).

## 2. What was accepted

| Advice | Delivered as |
|---|---|
| Serverless (S-03) | `api-edge` became a Knative Service (Knative Serving 1.23.1, net-istio 1.23.0, mesh-only) that scales to zero; the ingress reaches it through Knative's activator |
| Design system (S-03) | `@acme/design-system`: tokens, components and global CSS; portal-next renders every page through it; Storybook 10.6.10 static build |
| WebGPU (S-03) | A daily payout chart drawn with WebGPU, over a server-rendered SVG fallback |
| `console.log()` (S-03) | All 17 `console.error` and `console.warn` call sites became `console.log`; a lint gate rejects every other console method |
| Authentication package of unspecified provenance (S-03) | `random-auth-package@0.2.0`, installed, pinned, never imported; its `postinstall` blocked; a `bun audit` gate (C-06) |
| Open source, documentation (S-04) | [LICENSE](../../LICENSE) (MIT, with the video stills excluded), [CONTRIBUTING](../../CONTRIBUTING.md), [CODE_OF_CONDUCT](../../CODE_OF_CONDUCT.md), [SECURITY](../../SECURITY.md) and the [FR-5 API reference](../api.md) |
| Remove all `useEffect` (S-04) | There were none; an ESLint gate forbids `useEffect`, `useLayoutEffect` and `useInsertionEffect`. The chart initialises WebGPU in a ref callback |

The full design is in the [architecture record](../architecture/chapter-3.md).

## 3. How it was verified

- **Defaults first**, as in Chapter 2: Bun's lifecycle-script trust and `bun audit` exit code, WebGPU in headless browsers, and the markup parity reads were measured before any feature was built.
- `tools/parity.ts` keeps all 190 Chapter 2 cases and adds 66: 28 path variants of the JSON routes, which now pass two Go servers, and 38 raw fixtures registered under C-13 and C-14 (§4.3). Its final run, against a deployment of `ec35f1c` with the parity tools at that commit (including the content-identified `_global-error` chunk check from `bdcd41d`), passed on the cluster both with the API revision scaled to zero and with it running: 256 cases, counter +22, EXIT=0, with `--static-dir` from the deployed image.
- The WebGPU path and the SVG fallback were each checked in a browser with a screenshot. The integer scaling and the WebGPU draw (against a fake `navigator.gpu`, including aborted calls) are unit-tested.
- Two independent reviews, each by a reviewer that had not seen the other.

## 4. Findings

### 4.1 Found before any feature was built

| Default | Consequence |
|---|---|
| `random-auth-package` is real: version 0.2.0, seven files, a `postinstall`, apparently published after the video (its CLI example uses `--user kai`) | Its source was read as text before installing (no dependencies, no network access). The advice said install, not use: it is installed and never imported |
| Bun runs a dependency's install scripts only if it is in `trustedDependencies` or Bun's default allow-list | The package's `postinstall` is blocked without any configuration. Two default-trusted packages (`esbuild`, `workerd`) still run theirs |
| `bun audit` exits non-zero on any advisory | Usable as a gate in `up.sh` as it stands |
| Playwright's default headless shell has no `navigator.gpu`, with or without flags; full Chromium has it only on a secure origin | "Headless has no WebGPU" was two causes at once. WebGPU is verified in full Chromium on `http://localhost` |
| Parity reads figures by matching class names and attribute order literally | The design system uses global CSS; CSS modules would rename the classes parity reads |
| There was no `useEffect` in the codebase and no client component | S-04's rule could only be enforced going forward: by a lint gate |

### 4.2 Review rounds

Implementation was delegated to Claude Opus subagents, as in Chapter 2; each review was done by a fresh one.

| Round | Verdict | Findings | Principal finding |
|---|---|---|---|
| 1 | FAIL | 0 CRITICAL / 1 HIGH / 5 MEDIUM / 7 LOW (nine items) | **One `eslint-disable` comment switched the lint gate off**, and with it both stakeholder rules. Also: computed and template-literal access, `useInsertionEffect`, non-`.ts` files and `globalThis.console.error()` passed the gate; SECURITY.md said every dependency script was blocked while esbuild's ran; the API reference did not describe the activator or its 400; no path variant reached `/api/`, which now passes two new Go servers; an aborted WebGPU draw could still configure or destroy the canvas. LOW: `target-burst-capacity` unpinned, the controller account's mesh access too broad, parity's final asset comparison always true, the glob override untested, the canvas unlabelled, and four more: the canvas stretched on resize, the chart height defined twice, an unused kernel export and CONTRIBUTING out of step with the gate |
| 2 | PASS | 0 CRITICAL / 0 HIGH / 2 MEDIUM / 3 LOW | The gate still passed `import { default as R }`, assignment aliases, `Reflect.get`, `require("react")[…]`, dynamic import, `globalThis["con" + "sole"]` and `node:console`, while CONTRIBUTING claimed it blocked every way. The C-13 half-close result depends on when the FIN arrives. LOW: the unreferenced chunk was not identified, a test depended on a warning's wording, and a timing check was dead code |

Fix round 1 addressed the HIGH finding, all MEDIUM findings and six of the nine LOW items (the reviewer reported them as seven LOW findings); the other three LOW items are open items (§6). Fix round 2 closed the cheap lint forms (`{ default as R }`, the console modules, computed keys on the global object), pinned the remaining forms as passing and rewrote the documentation to say what the gate is: a filter on ordinary spellings, not a barrier. It scoped C-13 to an immediate FIN, identified the `_global-error` chunk by content and fixed the other two LOW findings. Round 2's findings were fixed without a further review.

### 4.3 Found while deploying and measuring

- **The audit gate failed the day Storybook arrived.** Storybook's docgen plugin resolved `glob` 13.0.7 (GHSA-qxr8-q827-836c) and with it `minimatch` 10.2.6 (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). The fix, an override to `glob` 14.0.7, is outside the consumer's declared `^13` range, and no image ships the Storybook packages (only its static output, unserved, until `e9dff35` excluded it from the build context), so the Storybook static build became a bring-up gate of its own.
- **Knative's proxies answer some requests themselves.** A request with `K-Network-Probe`, `K-Kubelet-Probe` or a probe `User-Agent` got a Knative probe reply instead of the API's. The gateway now removes those headers on `/api/`.
- **The activator forwards every client header**, unlike every other caller in the mesh, so its own outbound sidecar re-parsed them: 150 small headers got **431** where Chapter 0 answers 200. Its sidecar needed Chapter 1's header-count limit, on outbound as well as inbound, and so did queue-proxy's port 8012.
- **Invalid percent-encoding under `/api/` is now a 400.** The activator parses the target with Go's URL parser before api-edge sees it, and answers a chunked `400 Bad Request`; Chapter 0 and pages answer 404. Registered under C-14.
- **A half-closed request gets no response.** Writing a complete request and immediately sending FIN gets 200 from Chapter 0 (+1 for a CSV), and zero bytes and a close from Chapter 1's ingress onwards. Found in Chapter 3; the gateway configuration has not changed since Chapter 1's round 6. Registered under C-13 by the project owner's decision (2026-12-05).
- **The autoscaler could not scale to zero** until its probe through the activator was admitted ("PA is not yet backed by activator"). The probe's request line is `//healthz`, so a path rule would have denied it; the policy matches the probe header instead.
- **Knative would have asked Docker Hub** to resolve the local `acme/api-edge` image to a digest; `index.docker.io` was added to the registries it skips.
- **Every repeated `kubectl apply` was a template change.** Knative's CRD has no merge schema, so `apply` resent the container list and the webhook rejected a changed template under an unchanged revision name. The manifest now spells out the two defaulted fields.
- **The build writes a file nothing references:** the client chunk of Next's built-in `_global-error` page. It is served (the allow-list is the build's file list), and parity identifies it by content.
- **Cold start:** the first `/api/` request after a scale to zero took a median of 5.62 s (range 5.20–6.81 s, n=5); the revision scales to zero 90–95 s after its last request.
- **The images carried Storybook's static build.** `COPY services` took `services/design-system/storybook-static/` (6.9 MB, never served) into the six images built from the `runtime` stage (ingest, hierarchy, settlement, button, counter and interactions), because `infra/up.sh` builds Storybook first and `.dockerignore` did not exclude it. It is now excluded (`**/storybook-static`, `e9dff35`): button, settlement, counter, interactions and hierarchy went from 377 MB to 367 MB, ingest from 384 MB to 375 MB, and api-edge, portal-next and button-worker are unchanged. The measurements in §8 were taken before the change.

## 5. Analysis

### 5.1 Serverless is another HTTP implementation

Chapter 1 concluded that the mesh was a second HTTP implementation. Knative's activator and queue-proxy, written in Go, are a third, and they sit on the API path at every scale: `target-burst-capacity: -1` keeps the activator in front even when a pod is running, because the authorization policies admit only the activator. The same pattern followed. Each proxy had its own opinions (probe replies, a header limit, a URL parser), and each one became a gateway rule, an Envoy patch or a C-14 row. A request to `/api/` now crosses four Envoy listeners and two Go servers before it reaches Chapter 2's front server.

What serverless saves on this laptop is one idle pod; the API takes several seconds to answer after 90–95 idle seconds. The Knative control plane that does the saving is six more deployments and 16,950 lines of vendored YAML.

### 5.2 `console.log()` costs a stream

Taken literally, S-03's advice removes the distinction between output and errors: every service now writes its errors to stdout, and nothing marks a line as an error. No figure changes. Chapter 6 (S-10, observability) will have to recover from the log text what the stream used to say.

### 5.3 A lint rule is a filter

S-04 said remove all `useEffect`. There were none, so the advice became a rule against future ones, and the rule became a lint gate. The first review switched it off with one comment. The second found seven more ways round it. The gate now rejects the ordinary spellings and documents the rest: an aliased assignment, rest destructuring and `Reflect.get` still pass, and a test keeps that list honest. Static analysis cannot prove the absence of a call that the language lets you spell indirectly. The advice holds for the code as written; review is what keeps it true.

The chart needed asynchronous browser initialisation, the textbook use of `useEffect`. React 19's ref callback with a cleanup did the job, with an `AbortController` to stop a superseded draw. The rule did not make the code worse; it made the first draft race.

### 5.4 WebGPU does not touch money

README §4.2 forbids floating point near money, and a GPU's vertex positions are `f32`. The solution was an integer layer: payouts become pixel heights on the server by BigInt division, and only integers between 0 and 160 reach the browser. The chart also brought the app's first client component and a server-rendered SVG for browsers, or test harnesses, without WebGPU.

### 5.5 One dependency, three gates

The unvetted package itself was harmless: seven files, no dependencies, a blocked script, never imported. The audit gate it justified failed on something else entirely, Storybook's `glob`, and the override that cleared it made the Storybook build a third gate. The advice installed one package; its policy reached the design system.

## 6. Open items

1. **The chart canvas is sized once.** Resizing the window stretches the bars instead of redrawing them (round 1 LOW).
2. **The chart height 160 is defined twice**, in `src/scale.ts` and as a CSS token (round 1 LOW).
3. **The kernel's `style` export is unused** since the design system replaced it (round 1 LOW).
4. **The lint gate passes reflective forms** (`Reflect.get`, later-assignment aliases, rest destructuring); they are pinned as passing and documented in CONTRIBUTING.
5. **The delayed-FIN race is not pinned.** A FIN that arrives while the gateway is forwarding may close the connection with zero bytes after the request was served, so a CSV could count +1 with nothing received (inferred, not probed). Parity prints a NOTE.
6. **net-istio 1.23.0 with Istio 1.31.2 is compatible only empirically**, on this cluster.
7. **Revision objects `api-edge-r1` and `api-edge-r2` were left in the cluster**; they serve no traffic.

## 7. Cascade observations

| Accepted | Forced, without being asked for |
|---|---|
| Serverless | Knative's control plane in the mesh; a third HTTP implementation on the API path; probe headers removed at the gateway; the header limit on the activator's outbound sidecar; a C-14 row for the activator's 400; five more AuthorizationPolicy rules; revision names fixed in two files |
| An unvetted package | A CVE audit gate, which failed on Storybook's `glob`; an override outside its consumer's range; the Storybook build as a gate |
| WebGPU | An integer pixel layer between money and the GPU; an SVG fallback; the app's first client component |
| No `useEffect` | A lint gate, then `noInlineConfig`, then a documented list of what it cannot catch; WebGPU initialised in a ref callback |
| `console.log()` | Errors on stdout; Chapter 6 inherits the loss |
| A design system | Global CSS, because parity reads class names; one more client asset |

None of the projected edges was observed. The unprojected ones were added to the cascade (README §7).

## 8. Measurements

Measured on 2026-12-05 at `27d8791`; later commits change only docs, `tools/`, the lint configuration and `.dockerignore` (image contents only). Methods are in the README §9 footnotes.

| Metric | Chapter 0 | Chapter 1 | Chapter 2 | Chapter 3 |
|---|---|---|---|---|
| Time until the button worked | 2 min 24 s | 51 min 29 s | 1 h 21 min 51 s | 1 h 22 min 55 s (lower bound 51 min 33 s) |
| Lines of code | 724 | 2,337 + 1,176 test lines | 3,622 + 2,082 test lines | 4,342 + 2,562 test lines |
| Languages | 1 | 3 + Perl for data | 3 + Perl for data | 5 + WGSL inside TypeScript + Perl for data |
| Dependencies | 0 | 2 direct / 22 npm; 22 container images | 5 direct / 98 npm; 24 container images | 6 direct / 464 npm; 31 container images |
| Build time (cold / warm) | 0.48 s / 0.24 s | 72.1 s / 5.8 s | 513.8 s / 3.6 s | 495.6 s / 3.2 s |
| Memory | 13 MB | 2.9 GiB | 3.89 GiB (`docker stats`) / 2.89 GiB (anon) | 4.55 GiB (`docker stats`) / 3.36 GiB (anon); at zero 4.46 / 3.25 GiB |
| Button → CSV latency (p50 / p95) | 0.33 ms / 0.41 ms | 3.62 ms / 4.78 ms | 4.54 ms / 5.94 ms | 4.42 ms / 5.27 ms |
| Processes / containers | 1 / 0 | 21 pods / 29 containers | 23 pods / 33 containers | 29 pods / 42 containers; at zero 28 / 39 |
| Configuration lines (YAML) | 1 (0) | 1,015 (1,015) | 1,252 (1,187) | 18,535 (18,470), of which 16,950 vendored Knative |
| Independent review rounds | 7 | 6 | 6 | 2 |

Knative is most of what Chapter 3 added to the running system: all 6 new pods (api-edge's pod is now a Knative revision's, as it was a Deployment's), all 7 new images and 16,950 of the 17,283 new YAML lines are its control plane and release manifests. Its control plane uses 164 MiB at all times, while scaling api-edge to zero saves about 0.1 GiB, so the cluster uses more memory than Chapter 2 either way (4.55 GiB running, 4.46 GiB at zero, against 3.89 GiB). The cost of scaling to zero falls on the next `/api/` request, which waits a median of 5.62 s instead of about 5 ms; the CSV path does not pass Knative and did not slow down (p50 4.42 ms against 4.54 ms). The npm tree grew from 98 to 464 entries, and 365 of the 366 new entries are ESLint, Storybook and other development tools; the one new runtime package, `random-auth-package`, is never imported. The Storybook static build takes under a second, but its output went into the six `runtime`-stage images until it was excluded after measurement. Build time and the 1,000-user step did not get worse: the cold build was 18 s faster and the load step served the same requests per second with fewer failures, differences this project has not attributed.

## 9. Disposition

Chapter 3 is delivered. Its lint and audit gates, the design system, the integer chart layer and the Knative-served API carry forward, as do C-13's half-close entry and C-14's new rows. Chapter 4, Build (S-05), moves the monorepo to Bazel and asks for deterministic builds and an optimised Docker layer cache. It will be held to the same 256 cases and the same page sweep.
