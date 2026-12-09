# Chapter 3 — Maintenance (S-03, S-04)

S-03 asked for serverless, a design system, WebGPU, `console.log()` and an authentication package of unspecified provenance. S-04 asked for the project to be published, for every `useEffect` to be removed, and for documentation. Chapter 3 accepts all of it on top of Chapter 2's stack: the FR-5 API becomes a Knative Service that scales to zero behind Knative's activator, the portal renders through a workspace design system and gains a daily payout chart drawn with WebGPU, every diagnostic goes through `console.log`, `random-auth-package` is installed and never imported, and a lint gate and a dependency audit gate stop the bring-up. S-03's later advice (A/B testing, targeting rules, global rollout, kill switch, feature flags) is Chapter 8's. The figure contract is still [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes) with the comments in [button.pl](../../baseline/button.pl) authoritative; the HTTP envelope is still Chapter 1's and Chapter 2's, including README C-11–C-15. Chapter 3 registers no new C entry: it extends C-13, adds three rows to C-14 and updates C-15's file count. `baseline/` and `golden/` are unchanged.

**Status, 2026-12-05.**

- The design system, the chart and the lint and audit gates were merged with the serverless branch (`8585fca`) and deployed with `infra/up.sh`.
- Round 1 of independent review (`bc7224c..74e12cd`): **FAIL**, 0 CRITICAL / 1 HIGH / 5 MEDIUM / 7 LOW (nine items). The HIGH finding: one inline `eslint-disable` comment switched the lint gate off.
- Fix round 1 addressed the HIGH finding, all five MEDIUM and six of the nine LOW items (`0d5fa7e`, `4ec5640`, `479fdf5`, `8979d28`, `c3ca171`; the reviewer reported them as seven LOW findings). The other three LOW items are recorded as open items below.
- Round 2 (`74e12cd..27d8791`, round 1's fixes and the C-13 half-close fixtures): **PASS**, 0 CRITICAL / 0 HIGH / 2 MEDIUM / 3 LOW, fixed in `ac20420`, `8faefe8` and `bdcd41d` without a further review.
- Final cluster parity ran against a deployment of `ec35f1c` with the parity tools at that commit (including the content-identified `_global-error` chunk check from `bdcd41d`), with api-edge scaled to zero (the first `/api/` request a cold start) and with it running: **256 cases, counter +22**, EXIT=0 both times, with `--static-dir` copied out of the deployed portal-next image. Measurements in README §9 remain those taken at `27d8791`; between the two commits services and infrastructure did not change except `.dockerignore`, which changes only image contents.

Binding decisions: planning §9, the 2026-12-04 Chapter 3 row ("as recommended": D1–D6) and the 2026-12-05 C-13 row. Measured defaults: the 2026-12-04 T1 defaults spike recorded in the project's working notes (cited as T1 below).

## Context map

```mermaid
flowchart LR
  Browser --> Gateway[Istio ingress + Wasm guard]
  Gateway -- "^/m/Mnnn/YYYY-MM.csv$" --> Worker[button-worker: workerd]
  Gateway -- "/api/" --> Activator[Knative activator]
  Activator --> QP[queue-proxy :8012]
  QP --> Api[api-edge: Next, edge route handlers]
  Gateway -- "/i/" --> Interactions[interactions]
  Gateway -- "everything else" --> Portal[portal-next: Next, PPR + streaming + design system]
  Worker --> Button[button]
  Button --> Settlement
  Portal --> Hierarchy & Settlement & Counter
  Api --> Hierarchy & Settlement & Counter
  Autoscaler[Knative autoscaler] -. "GET /metrics :9090" .-> QP
  Activator -. "request stats" .-> Autoscaler
  Portal --> Kafka
  Button --> Kafka
  Interactions --> Kafka
```

| Workload | Change in Chapter 3 |
|---|---|
| `api-edge` | Was a Deployment and Service. Now a Knative Service (`infra/k8s/45-api-edge.yaml`), revision `api-edge-r3`, min-scale 0, max-scale 1. Same image contents, account, resources and probes; no longer labelled `public` |
| `portal-next` | Renders through `@acme/design-system`; the daily hole adds the payout chart (the app's first client component); the inline style sheet became one hashed CSS file under `/_next/static/` |
| `activator`, `autoscaler` (namespace `knative-serving`) | New. The only Knative pods with an Istio sidecar |
| `controller`, `webhook`, `net-istio-controller`, `net-istio-webhook` | New. Outside the mesh |
| every other service | Diagnostics through `console.log` only; image tags `chapter-3`; otherwise unchanged |

## Request paths

### `/api/` (FR-5)

```
client
  → istio-ingressgateway        Chapter 1 Wasm guard, HTTP/1 codec, route "api"
  → activator's sidecar :8012   Chapter 1 inbound envelope (copied, see below)
  → activator                   Go: parses the request, holds it during a cold start
  → activator's sidecar         outbound, mTLS, max_headers_count 8192
  → api-edge's sidecar :8012    Chapter 1 inbound envelope
  → queue-proxy :8012           Go: concurrency accounting, metrics on :9090
  → api-edge :8080              Node front server (Chapter 2 allow-list)
  → Next edge sandbox           route handler, runtime = 'edge'
```

Chapter 2 had two proxies on this path (the gateway and api-edge's sidecar). Chapter 3 has four Envoy listeners and two Go HTTP servers between the client and the Node front server. Chapter 1 found that the mesh was a second HTTP implementation in front of Node's; Knative's activator and queue-proxy are Go's `net/http`, a **third HTTP implementation** on the API path. They are the reason for the C-14 escape row and the probe-header removal below.

**The ingress route.** net-istio writes VirtualServices only for the `mesh` gateway in mesh-only mode, and those bind to sidecars, not to the Chapter 1 ingress gateway. `50-ingress.yaml` therefore does by hand what net-istio's own gateway routes would do: prefix `/api/` goes to the revision's public Service, `api-edge-r3.acme.svc.cluster.local:80`, with `Knative-Serving-Namespace: acme` and `Knative-Serving-Revision: api-edge-r3` set (the two headers the activator reads to pick the revision), and `retries: { attempts: 0 }` as on every route. Because the gateway routes by revision name, the revision name is fixed in two files (see Revisions below).

**Probe headers.** Knative's Go proxies answer some requests themselves instead of forwarding them: any `K-Network-Probe` header (the activator's probe handler answers `200 activator` for the value `activator`), `K-Kubelet-Probe`, and the probe user agents (`kube-probe/…`, `Knative-Activator-Probe`, `Knative-Autoscaling-Probe`). A client sending one of them would have received a Knative probe reply instead of the API's. Chapter 0 ignores request headers, so the gateway route removes `K-Network-Probe`, `K-Network-Hash`, `K-Kubelet-Probe` and `User-Agent` before forwarding. The ingress's own requests are therefore never probes.

**Header count.** Every other caller in the mesh builds its own upstream request. The activator forwards the client's headers, so its sidecar's outbound listener re-parses them, and Envoy's default of 100 request headers answered **431** to a request with 150 small headers that Chapter 0 answers 200. `20-mesh.yaml` raises `max_headers_count` to 8192 on the activator's outbound HTTP connection managers (`chapter-3-activator-envelope`), gives the activator's inbound :8012 listener Chapter 1's inbound envelope (24 KiB headers, 5 s header timeout, `Expect` removed, upgrade tokens ignored, one request per connection, 8192 headers), and applies the same envelope to queue-proxy's :8012 on revision pods (`chapter-1-connection-envelope`, a YAML anchor of the :8080 patch). YAML anchors do not cross documents, so the activator's copy is written out.

**Cold start.** With no revision pod, the activator holds the request, the autoscaler scales the revision to one, and the request is forwarded once queue-proxy reports the container ready. Five samples on 2026-12-05 after a confirmed scale to zero took a median of 5.62 s (range 5.20–6.81 s) for that first request; the next request took 21–74 ms. After the last request the revision scales back to zero in 90–95 s (Knative's 60 s stable window plus its scale-to-zero grace period). The readiness probe has no `periodSeconds`, so queue-proxy probes aggressively during start; Chapter 2's `startupProbe` is not carried over because it would hold readiness for up to one more period.

### Pages, statements and beacons

Unchanged routes and hops. The ingress still sends statements to `button-worker`, `/i/` to `interactions` and everything else to `portal-next`. Nothing on the CSV path (`button`, `button-worker`, the kernel's HTTP envelope) changed except `console.error` → `console.log`.

## Knative topology

**Versions.** Knative Serving 1.23.1 and net-istio 1.23.0, vendored byte for byte under `infra/knative/release/` (CRDs, core and net-istio: 16,950 YAML lines). `up.sh` checks each file's SHA-256 against the value pinned in `infra/knative/kustomization.yaml` and `up.sh`, which match the `checksums.txt` published with each release, before applying anything. Every image in them is pinned by digest. Knative 1.23 requires Kubernetes 1.34 or later; the kind node runs v1.35.8. net-istio 1.23's tested Istio version is not 1.31.2; compatibility with this mesh is established only by the deployment and parity runs here (open item 6).

**Local changes** are kustomize patches, applied with `kubectl apply -k infra/knative`:

| Patch | Why |
|---|---|
| `config-istio`: `external-gateways` and `local-gateways` empty; `knative-ingress-gateway`, `knative-local-gateway` and its Service deleted | Mesh-only mode. The Chapter 1 gateway with its Wasm guard stays the only entry; net-istio writes only `mesh` VirtualServices and marks Ingresses ready without probing gateway pods |
| PeerAuthentication `webhook` and `net-istio-webhook` deleted | net-istio ships PERMISSIVE port exceptions for injected webhooks. Ours are not injected (the API server calls them from outside the mesh), so the exceptions would only be dormant holes in the mesh-wide STRICT policy |
| `config-network`: `mesh-compatibility-mode: enabled` | Under STRICT mTLS the activator and autoscaler must reach revision pods through their private ClusterIP Service, never by pod IP |
| `config-deployment`: `registries-skipping-tag-resolving` includes `index.docker.io`; queue-proxy requests 10m / 32 MiB, limits 100m / 128 MiB | The local images exist only on the kind node; Knative would otherwise ask Docker Hub to resolve `acme/api-edge:chapter-3` to a digest |
| `config-features`: `multi-container-probing: enabled` | Keeps api-edge's liveness probe on its probe port 8081, as in Chapter 2; without it Knative rewrites the port to 8080 |
| `activator`, `autoscaler`: `sidecar.istio.io/inject: "true"` | Both talk to STRICT mTLS workloads. The namespace stays uninjected, because the webhooks must be reachable from the API server |
| Requests lowered on all four Serving deployments; `activator` and `webhook` HPAs capped at one replica | Laptop sizing (limits unchanged) |

**Bring-up order** (`infra/up.sh`): checksum the three files; apply the CRDs and wait for them to be Established; `kubectl apply -k infra/knative`; wait for `controller`, `webhook`, `autoscaler`, `activator`, `net-istio-controller` and `net-istio-webhook` to roll out. Later, after `40-services.yaml`: delete Chapter 2's `api-edge` Deployment (foreground, waited) and its Service unless a Knative Route owns it (the Route needs the name); apply `45-api-edge.yaml`; delete any running `api-edge-r3` pod so a rebuilt image under the same tag is used; wait for `ksvc/api-edge` Ready. After the ingress switch, wait until the gateway's own route table contains `outbound|80||api-edge-r3.acme.svc.cluster.local`. On a redeploy over Chapter 2, `/api/` answers 503 between the Deployment's deletion and `50-ingress.yaml`.

The data-plane gate now expects at least 13 proxies: the ingress, three stores, seven application deployments, the activator and the autoscaler. api-edge's proxy is optional, because the revision may be at zero; a proxy named like a Chapter 2 Deployment pod (`api-edge-<hash>-<suffix>.acme`) fails the gate as stale.

### The revision

`45-api-edge.yaml` sets, on the revision template:

- `autoscaling.knative.dev/min-scale: "0"`, `max-scale: "1"` (Chapter 2 ran one replica).
- `autoscaling.knative.dev/target-burst-capacity: "-1"`. Knative removes the activator from the request path whenever the spare burst capacity is positive. It would then point the public Service at the pod, and the ingress would call queue-proxy directly, which `api-edge-callers` denies: every `/api/` request would be 403. With max-scale 1 the default (211) never removes it, but raising max-scale would; `-1` (unlimited) keeps the activator in the path at every scale. Pinned after round 1 review.
- `networking.knative.dev/visibility: cluster-local` on the Service: no external URL.
- Chapter 2's sidecar annotations, ServiceAccount `api-edge` with no token, resources (50m / 128 MiB requests, 500m / 384 MiB limits), readiness on `/readyz` :8081 run by queue-proxy, liveness on `/healthz` :8081.

**Revisions have fixed names.** The ingress routes by revision name, so the template names its revision. Knative rejects a changed template under an unchanged name, so any template change must also rename the revision here and in `50-ingress.yaml` (`api-edge-r1` → `r2` with the `chapter-3` tag, → `r3` with `target-burst-capacity`). A rebuilt image under the same tag needs no rename. Knative's CRD has no merge schema: `kubectl apply` resends the whole `containers` list whenever it differs from the live object, and the webhook then sees a template change under the same name. The manifest therefore spells out the two values the API server and webhook would default (`protocol: TCP`, `successThreshold: 1`), so a repeat apply sends nothing (`32729ca`). Superseded revisions `api-edge-r1` and `api-edge-r2` remain in the cluster (open item 7).

## Identities and authorization

Least privilege, as in Chapters 1 and 2. Every rule is an ALLOW policy under the mesh-wide `default-deny`.

| Destination | Allowed caller | Constraint | Policy |
|---|---|---|---|
| api-edge (queue-proxy) | `knative-serving/activator` | port 8012 | `api-edge-callers` (acme) |
| api-edge (queue-proxy metrics) | `knative-serving/controller` (the autoscaler's account) | port 9090, `GET /metrics` only | `api-edge-callers` |
| activator | `istio-system/istio-ingressgateway-service-account` | port 8012 | `activator-callers` (knative-serving) |
| activator | `knative-serving/controller` | port 8012, `GET`, header `K-Network-Probe: activator` | `activator-callers` |
| autoscaler | `knative-serving/activator` | port 8080 (request statistics websocket) | `autoscaler-callers` (knative-serving) |

`public-callers` no longer includes api-edge: the ingress cannot call the revision directly.

The autoscaler rules come from Knative Serving 1.23.1's source. It scrapes queue-proxy with a GET of `/metrics` and nothing else (`pkg/autoscaler/metrics/stats_scraper.go`). Before scaling a revision to zero, it probes through the revision's public Service that the activator answers for it; without that rule the revision never scales to zero ("PA is not yet backed by activator"). That probe is a GET with `K-Network-Probe: activator` and `User-Agent: Knative-Autoscaling-Probe` (`pkg/reconciler/autoscaling/kpa/scaler.go`). The activator answers every request carrying `K-Network-Probe` itself and never forwards it, so the rule admits only requests that cannot reach api-edge. It does not match the path: the probe URL is built as `"http://<host>:80/" + "/healthz"`, so the request line says `//healthz`, and with path normalization `NONE` (`infra/istio.yaml`) an exact `/healthz` would deny it. Round 1 review found the controller account's access too broad; both controller rules were narrowed in `8979d28`.

*Chapter 5: `portal-leptos`, a new identity, reads settlement and counter's data port on portal-next's behalf; portal-next keeps only counter's probe port, and only portal-next may call `portal-leptos`. A transition policy covers the rollout. See [Deployment flow](chapter-5.md#deployment-flow).*

## portal-next: design system and chart

### `@acme/design-system`

A workspace package (`services/design-system`): CSS tokens (`styles/tokens.css`, Chapter 0's style sheet values, named), component styles (`styles/components.css`), and components `Heading`, `Crumb`, `Nav`, `Button`, `Counter`, `Footer`, `DataTable`, `DailyBars` and `DailyChart`. portal-next renders every page through it; the visible text is unchanged.

- **Global CSS, not CSS modules.** Parity extracts figures by matching markup literally: `<h1>`, `<h2>` and `<nav>` without attributes, `<p class="crumb">`, `<div class="counter">`, and `<a class="button" …>` with `class` as the first attribute and exactly `button` as its value (T1). CSS modules rename classes, so the components carry exactly these classes and the styles are global. Each component's comment states which attribute parity reads; adding one is a contract change.
- **One stylesheet asset.** Chapter 2's inline `<style>` (the kernel's `style` export) is gone; the layout imports `@acme/design-system/styles.css`, which Next emits as one hashed CSS file under `/_next/static/chunks/`. `assets.ts` already pinned `text/css; charset=utf-8`, so it entered the C-15 allow-list without a code change. The kernel's `style` export is now unused (open item 3).
- **Storybook.** Storybook 10.6.10 with `@storybook/nextjs-vite`, three story files, telemetry disabled. Only the static build (`storybook:build`) is used, as a bring-up gate; it is not deployed to the cluster, and since `e9dff35` no image contains it (before that, its output was copied unserved into the six `runtime`-stage images; see README §9 ¹⁷). Storybook brought the `glob` advisories described under the audit gate.

### The daily payout chart (WebGPU)

The daily hole renders `<DailyChart>` above FR-2's table.

**Money stays out of floating point (README §4.2).** WebGPU vertex positions are `f32`. Payouts never reach the browser: on the server, `barHeights` (`src/scale.ts`) scales each payout to an integer pixel height, `payout × H / max` with BigInt division truncated toward zero, `H = 160`. A nonpositive payout draws no bar; if no payout is positive every bar is 0. Only those integers (`0..160`) cross to the client and are uploaded as a `u32` storage buffer; `f32` appears only in the shader, to place vertices in clip space. The figure `160` is also written as the CSS token `--acme-size-chart: 160px` (open item 2).

**SSR fallback.** `DailyBars` renders the same integer heights as an SVG of `<rect>`s with integer coordinates and no text nodes, `role="img"` and an `aria-label`. It is in the streamed HTML, so it shows without JavaScript and without WebGPU, and the page's visible words, which parity compares, are unchanged (an `aria-label` is not text).

**WebGPU without an effect.** `DailyChart` is the app's first client component (`"use client"`). S-04 forbids `useEffect`, the usual place for asynchronous browser initialisation, so the work starts in a React 19 ref callback, whose returned cleanup runs on detach:

1. The ref callback creates an `AbortController` and calls `drawBars(canvas, heights, signal)`.
2. `drawBars` requests an adapter and a device, sizes the hidden canvas from its parent box and the device pixel ratio, configures a WebGPU context, uploads the parameters and heights, draws one instanced quad per bar, and resolves only after the validation and out-of-memory error scopes come back empty and the queue reports the work done. It checks the signal after every `await`; an aborted call destroys only the device it requested and never touches the canvas again, so it cannot race a newer call (fixed after round 1 review, `4ec5640`).
3. Only after a validated first frame does the component swap: the SVG is hidden and the canvas shown. A device lost later brings the SVG back.
4. The cleanup aborts the signal, destroys the device and restores the SVG.

On any failure (no `navigator.gpu`, no adapter, a validation error, an aborted call) the promise rejects and the SVG stays. The canvas carries the SVG's `role="img"` and `aria-label`, so the chart reads the same whichever is shown. `heights` comes from the server and keeps its identity across client renders, so the callback is stable and the `setDrawn` render does not detach and re-attach the canvas. The canvas is sized once, at the first frame; a later resize stretches it (open item 1).

**Verification environment (T1).** Playwright's default headless shell has no `navigator.gpu`, with or without flags. Full Chromium (`channel: 'chromium'`) has it on a secure origin only (not `about:blank`): with no flags it reports Apple's `metal-3` adapter, and with SwiftShader flags a fallback adapter. The WebGPU path and the fallback were each checked with a screenshot.

*Chapter 5: the design system stays React and Storybook documents it, but the holes' tables and counter are rendered by Leptos; `testdata/contract/markup.json`, generated from these components, holds the two to the same bytes. See [The contract](chapter-5.md#the-contract).*

## Diagnostics: `console.log` only (S-03)

All 17 `console.error` and `console.warn` call sites in `kernel`, `hierarchy`, `ingest`, `portal-next`, `api-edge` and `tools/parity.ts` became `console.log` (`c53848d`). Node writes `console.log` to **stdout**, so error output no longer reaches stderr, and nothing distinguishes an error line from an informational one. Chapter 6 (S-10, observability) inherits that.

*Chapter 5: the Rust services keep the rule with `println!` to stdout. The lint gate covers TypeScript and the Worker's JavaScript shims, not Rust.*

## Gates

`up.sh` now runs, in `services/`, before it touches the cluster:

```sh
bun install --frozen-lockfile && bun run test && bun run typecheck && bun run lint && bun audit && bun run --cwd design-system storybook:build
```

*Chapter 4: `up.sh` keeps `bun install --frozen-lockfile` and `bun audit`, adds `tools/pnpm-lock.sh check` between them, and replaces the test, typecheck, lint and Storybook gates with `bazel test //...`, which runs them on the graph the images are built from. See [Deployment flow](chapter-4.md#deployment-flow).*

*Chapter 5: `bazel test //...` also runs the Rust crates' tests and the contract tests, 48 test targets in all; no gate formats or lints the Rust code. See [Run and verify](chapter-5.md#run-and-verify).*

### Lint gate (S-04, S-03)

ESLint 9.39.5 with `typescript-eslint` 8.74.0, flat config `services/eslint.config.js`, over every `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` file under `services/` and `tools/`, build output and `node_modules/` excluded, `--max-warnings 0`. It is not a style guide; it carries only two stakeholder rules:

- **No effects.** `useEffect`, `useLayoutEffect` and `useInsertionEffect` (the last added after round 1) in a named or aliased import, `React.useEffect`, or destructuring; any computed member access on the React module object, through a default, namespace or `{ default as R }` import, `require("react")`, `await import("react")` or an alias declared from one; and a namespace import of `react`.
- **`console.log` only.** Every other console method, and the ordinary ways of reaching one: destructuring, aliasing or passing `console` on, computed access, `globalThis.console` and any computed key on `globalThis`, `window`, `self` or `global`, and the `console` / `node:console` module. The one exception is node:test's `context.mock.method(console, "log", …)`.
- **No inline configuration.** `noInlineConfig` is set, and ESLint's warning about each ignored `eslint-disable` comment fails `--max-warnings 0`. Round 1 review found that a single inline comment switched the gate off (the HIGH finding).

`tools/lint-gate.test.ts` runs the same configuration on inline snippets, so removing a rule fails `bun run test` as well.

**What the gate is not.** A filter on ordinary spellings, not a barrier. Round 2 review found further forms that pass; the cheap ones were closed, and the rest are pinned as passing by `tools/lint-gate.test.ts` so that the documented list stays accurate: aliasing by a later assignment (`let R; R = React;`), rest destructuring (`const { ...R } = React;`) and reflection (`Reflect.get(React, name)`, `Reflect.get(globalThis, name)`). S-04's "remove all `useEffect`" holds for the code in this repository as written; a lint rule cannot enforce it against an author set on getting round it. Effects inside dependencies (React DOM, Next's client runtime) are outside the gate.

### Audit gate (C-06)

`bun audit` with no allowlist and no severity threshold; any reported advisory fails the bring-up ([SECURITY.md](../../SECURITY.md) §2.1).

**The glob override.** The gate failed as soon as Storybook was added: its React/Vite builder's docgen plugin (`@joshwooding/vite-plugin-react-docgen-typescript@0.7.0`) declares `glob@^13.0.1`, which resolved to 13.0.7, affected by GHSA-qxr8-q827-836c, and the `minimatch@10.2.6` it brings is affected by GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4. `services/package.json` overrides `glob` to 14.0.7 (with `minimatch@11.0.10`), which clears all three but is **outside the consumer's declared range**. Storybook is in no image, so nothing else would notice if 14.x broke the consumer; the Storybook static build became the last gate (`c3ca171`, after round 1 review). The override is removed once the consumer accepts a fixed `glob`.

### `random-auth-package` (S-03)

`random-auth-package@0.2.0` exists on npm: an "auth simulator" published after the video, by the look of it, whose CLI example uses `--user kai`. Before it was installed its seven files were read as text: no dependencies, no network access. It is a declared dependency of `services/`, pinned in `bun.lock` by integrity hash, **never imported** and used for nothing. Its `postinstall` is blocked by Bun's default (no `trustedDependencies`; `bun pm untrusted` lists it). It passes `bun audit` like every other dependency. Authentication arrives in Chapter 7 as SAML (C-08) and does not involve it.

Bun's default allow-list (`bun pm default-trusted`) still runs two install scripts in the locked tree: `esbuild` (brought by Storybook) and `workerd` (the Worker runtime, C-09). [SECURITY.md](../../SECURITY.md) §2.2 lists them; round 1 review found that the first version of that document claimed every dependency script was blocked.

## What changed in the contract

For well-formed requests, nothing: every Chapter 2 case keeps its status, statement bytes, figures and press delta. Three things changed at the edges, and each is registered in the README.

| Change | Where | Registered |
|---|---|---|
| A path with invalid percent-encoding (`%zz`, `%`, `%ZZ`, `%4`) under `/api/` gets **400** from the activator (Go's URL parser), chunked, `text/plain; charset=utf-8`, body `400 Bad Request` with no trailing newline, instead of Chapter 0's 404. Pages and statements keep the 404. Press delta 0 either way | activator | C-14 (new row) |
| A complete request followed **immediately** by the client's FIN gets no response: the ingress closes with zero bytes, +0 (Chapter 0: 200, CSV +1). Dates from Chapter 1; found during Chapter 3 review | ingress Envoy | C-13 (extended) |
| The build writes 11 static files (Chapter 2: 9): 7 referenced by pages (6 JavaScript chunks and the design system's CSS), 3 manifests, and the chunk of Next's built-in `_global-error` page, which nothing references | portal-next | C-15 (updated) |

Two rows were added to C-14 for gateway behaviour unchanged since Chapter 1 and registered now: a `Host` containing `{`, `^`, `"` or `\` (400) and `Transfer-Encoding: identity` (501). Chapter 0 never parses headers and serves both.

**The half-close.** Envoy v1.39.0's `ConnectionImpl::onReadReady` turns a downstream end of stream into a close unless a network filter enables half-close; the HTTP connection manager never does. Neither Envoy's supported configuration, Istio, nor a Wasm filter (whose ABI has no such call) can change that; only a native dynamic module could, which was rejected: unsandboxed native code at the edge, an ABI pinned to one Envoy commit, and a new toolchain download. Parity pins only the immediate FIN. A FIN after the gateway has finished the response leaves a normal response. A FIN in between can close with zero bytes after the request was already forwarded upstream, so a CSV could count +1 with nothing received; that is inferred, not probed, and parity prints it as a NOTE (open item 5).

**api-edge's documentation.** The FR-5 reference, [docs/api.md](../api.md), describes the Chapter 3 path, the activator's 400 and the half-close exception.

## Parity

`tools/parity.ts` keeps all 190 Chapter 2 cases and adds 66 (256 in total, counter +22):

- **28 path variants of the JSON routes** (`479fdf5`): case changes, trailing slash, `./` and `../` segments, `//`, `%2f`, `%2F`, `%5c` and `%2e` on `/api/periods.json` and `/api/m/M001/2026-07/summary.json`, and a month `13`. Each must return `404` with body `not found\n`, as measured on the frozen baseline. Round 1 review found that none of Chapter 2's path variants reached `/api/`, which now passes two new Go servers.
- **38 raw socket fixtures** in `tools/raw-http.ts`: 14 invalid percent-encoding (C-14; four escapes on each of the three paths, plus `/api/%` and `/api/%ZZ`), 12 invalid `Host` characters and 6 `Transfer-Encoding: identity` over HTTP/1.0 and 1.1 (C-14), and 6 immediate half-closes over HTTP/1.0 and 1.1 (C-13). A half-close case opens the socket with `allowHalfOpen`, writes the request, ends its side and expects the connection to close within 3 s with no response byte (outcome `"closed"`). The activator's 400 has its own header class and framing (`activator`): it is the only response parity accepts chunked without being a 200 HTML page, and only with status 400, `text/plain; charset=utf-8` and the exact body.

**Client assets.** With `--static-dir`, parity fetches every file a page references and the three manifests (10 of the 11), then requires exactly one more build file, which no page or manifest references, under `/_next/static/chunks/`. It identifies that file by content as the `_global-error` chunk (`globalErrorChunk`, `bdcd41d`): a Turbopack chunk containing Next's layout-router invariant whose module IDs are all registered by the chunks the pages reference. Any other unreferenced output fails and must first be registered under C-15. The identified chunk is then fetched and checked like the rest, so all 11 are served 200, because the allow-list is the build's file list. Round 1 review found that the final set comparison had become always true; `479fdf5` fixed it.

**Cold and warm.** The final parity (deployed at `ec35f1c`, tools at that commit) passed both with the revision at zero, so that its first `/api/` request is held by the activator through a cold start, and with the revision running.

## Run and verify

```sh
cd services
bun install --frozen-lockfile
bun run test         # node --test, unchanged runner (C-02)
bun run typecheck    # services, portal-next, api-edge and design-system
bun run lint         # the S-03/S-04 gate
bun audit            # the C-06 gate
bun run --cwd design-system storybook:build
cd ..
./infra/up.sh        # runs the gates above, then Istio, Knative, stores and nine images
```

Parity is invoked as in Chapter 2, with the `chapter-3` image (README §11). Do not run other button traffic during parity. To check the scale to zero before a cold run:

```sh
kubectl --context kind-shipping-a-button -n acme get pods -l serving.knative.dev/revision=api-edge-r3   # no pods 90–95 s after the last /api/ request
```

## Not satisfied literally / open items

1. **The canvas is sized once.** `drawBars` sets the canvas size at the first frame; a later window resize stretches the drawn bars instead of redrawing them (round 1 LOW, not fixed).
2. **The chart height is written twice:** `chartHeight = 160` in `src/scale.ts` and `--acme-size-chart: 160px` in `styles/tokens.css` (round 1 LOW, not fixed).
3. **The kernel's `style` export is unused** since the design system replaced the inline style sheet (round 1 LOW, not fixed).
4. **The lint gate is a filter, not a barrier.** Later-assignment aliases, rest destructuring and reflection pass and are pinned as passing. Effects inside React DOM and Next's client runtime are not ours to remove.
5. **The delayed-FIN race is not pinned.** Only the immediate FIN is a C-13 fixture; a FIN that arrives while the gateway is forwarding could close with zero bytes after a press was counted (inferred, not probed).
6. **net-istio 1.23.0 with Istio 1.31.2 is compatible only empirically:** deployment, scale to zero and back, and parity on this cluster. No published compatibility statement was found.
7. **`api-edge-r1` and `api-edge-r2` remain** as revision objects. They serve no traffic; `kubectl apply` does not prune them.
8. **The first `/api/` request after the revision scaled to zero takes several seconds** (median 5.62 s, range 5.20–6.81 s, n=5). No contract case depends on latency.
9. **Diagnostics have lost stderr** (S-03): every service logs errors to stdout. For Chapter 6.
10. **Install scripts still run** for `esbuild` and `workerd`, which Bun trusts by default. The audit gate does not inspect scripts.
