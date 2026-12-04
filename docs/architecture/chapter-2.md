# Chapter 2 — Stack and runtime (S-02), implementation round 1

S-02 asked for Bun tooling, Node for server-side rendering and Workers in front of the button API. Chapter 2 accepts all three on top of Chapter 1's mesh: the portal becomes a Next.js App Router application with partial prerendering and streaming SSR, the public JSON API becomes a second Next.js application whose handlers run in Next's edge runtime, and statement downloads pass through a workerd Worker before reaching `button`. The figure contract is still [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes) with the comments in [button.pl](../../baseline/button.pl) authoritative; the HTTP envelope is still Chapter 1's, including README C-11–C-14. `baseline/` and `golden/` are unchanged.

**Status, 2026-12-04.** Round 1 is implemented and committed locally on `feat/chapter-2-stack-runtime`. It is **not deployed**: the orchestrator runs `infra/up.sh` and parity. Unit tests, type checks, both `next build`s, the worker bundle and every image build pass locally. All 73 baseline HTML pages and all 110 FR-5 JSON endpoints were compared with `baseline/out` against fixture-backed downstreams (no cluster); nothing below is a cluster measurement unless it cites the T1 spike.

Binding decisions: planning §9, 2026-12-04 rows D1, D2, D6 and the contract shim. Measured defaults: the 2026-12-04 T1 defaults spike recorded in the project's working notes (cited as T1 below).

## Context map

```mermaid
flowchart LR
  Browser --> Gateway[Istio ingress]
  Gateway -- "^/m/Mnnn/YYYY-MM.csv$" --> Worker[button-worker: workerd]
  Gateway -- "/api/" --> Api[api-edge: Next, edge route handlers]
  Gateway -- "/i/" --> Interactions[interactions]
  Gateway -- "everything else" --> Portal[portal-next: Next, PPR + streaming]
  Worker --> Button[button: statement delivery and presses]
  Button --> Settlement
  Portal --> Hierarchy & Settlement & Counter
  Api --> Hierarchy & Settlement & Counter
  Portal --> Kafka
  Button --> Kafka
  Interactions --> Kafka
```

| Workload | Runtime | Replaces | Reads / writes |
|---|---|---|---|
| `portal-next` | Node 24; Node front server + Next 16.5.0 (App Router, `cacheComponents`, `output: 'standalone'`) in one process | Chapter 1 `portal` (HTML routes) | hierarchy, settlement, counter; `PageViewed`/`PeriodSelected` to Kafka |
| `api-edge` | Node 24 front server; route handlers in Next's edge sandbox (`runtime = 'edge'`) | Chapter 1 `portal` (FR-5 JSON) | hierarchy, settlement, counter; no Kafka |
| `button-worker` | workerd 1.20261202.1 (`workerd serve`) | — (new hop) | button only |
| `button` | Node 24, unchanged code | — | settlement; `ButtonPressed` to Kafka |

The Chapter 1 `portal` service is deleted. The code both Next apps share moved into the kernel: `routes.ts` (the raw allow-list, unchanged), `presentation.ts` (Chapter 1's style sheet and hover-beacon script, byte-identical, plus `commify`/`percent`), `errors.ts` (Node-free `HttpError`, error bodies, upstream status mapping, `utcTimestamp`) and `front.ts` (the Next response pinning described below). `http.ts` re-exports what moved, so the Node services are untouched.

## Bun tooling (D6)

`services/` installs with `bun install` and pins `bun.lock`; `package-lock.json` is gone. `bun run test` runs the unchanged `node --test` suite (`pretest` still prepares fixtures) and `bun run typecheck` runs `tsc` for the services and both Next apps. `bun test` is not used: T1 measured 7 of 23 node:test files passing under Bun's runner. The root `postinstall` still runs the KafkaJS Node 24 timer patch with `node`; after `bun install` the patched line `Math.max(0, this.throttledUntil - Date.now())` is present.

Images: the Bun binary is copied from `oven/bun:1.3.5-slim@sha256:6111acec…` into the pinned Node base. The plain Node services install with `bun install --frozen-lockfile --production --filter …` for their seven workspaces only, so no Next/React/SWC enters their images (`test ! -e node_modules/next` is a build step). That image stage runs the KafkaJS patch explicitly and greps for the patched line, rather than relying on whether a filtered install runs root lifecycle scripts. Every service still runs `node src/main.ts` on Node 24.11.1. `up.sh` requires `bun` 1.3.5 and runs `bun install --frozen-lockfile && bun run test && bun run typecheck`.

## portal-next

### What is prerendered and what streams

`next build` reports `/`, `/m/[mid]` and `/m/[mid]/[period]` as ◐ Partial Prerender. The **static shell** prerendered at build time is the document: `<html lang="en">`, the head (charset, viewport, the Chapter 1 style sheet) and the footer. The navigation cannot be in that build-time shell: it lists the periods and marks the current one, which are runtime data from settlement, and the route has no static params. It renders in the first dynamic boundary together with the title, merchant heading and crumb. That boundary then contains **three nested Suspense holes**, each streamed independently:

1. the settlement summary table (`settlement /internal/m/Mnnn/YYYY-MM/summary`),
2. the counter panel (`counter /internal/counter`, plus the counted-at clock),
3. the daily breakdown table (`settlement …/daily`).

Figures are kernel code: BigInt money parsed by the kernel reviver and formatted with `commify` on the decimal text; basis points stay integers (`percent`). No float touches a figure. Each hole is a whole block element (table or div), so React's hidden segment is always a `<div hidden>` and never a table-context fragment.

The hover beacon script is Chapter 1's text unchanged (`presentation.beaconSource`), but it is emitted **at the end of each page's content** instead of before `</body>`. In a streamed page, `.button` arrives in a hidden segment after the shell has been parsed; a script in the shell would run before the button exists and attach nothing. Inside the segment it runs when parsed, the button is already in the document, and the listener survives React's `$RC` move.

### The front server (contract shim)

`portal-next/src/server.ts` is the process entry. It loads the standalone build with `next({ dev: false, conf })` (the config is read from `.next/required-server-files.json`, the same object standalone's own `server.js` embeds; that `server.js` is unused) and serves through the kernel's `serve()`: 8 KiB-plus-forwarding header limit, one request per connection, five-second timeouts, health and readiness on 8081 only, signal-driven drain with the 20-second deadline. Chapter 1's envelope is reused, not reimplemented.

`portalFront` (`src/front.ts`) sees the raw `request.url` before Next does and applies Chapter 1's decision order exactly: method → 405; `route(requestPath(request))` exact, case-sensitive match on the unnormalized path → 404; readiness of the route's `dependencies()` → 503; merchant via hierarchy and period in settlement's periods → 404; `/m/Mnnn` → 301 `Location: /m/Mnnn/`. `/api/*` paths are 404 here; the ingress sends them to api-edge. Only then does the request reach Next, under a canonical internal path (`/`, `/m/Mnnn`, `/m/Mnnn/YYYY-MM`) with the query dropped (Chapter 0 ignores it). The page reads the admitted data through a per-request registry keyed by a header the front server sets.

How each T1 row ends up matching Chapter 0 or Chapter 1's registered behaviour:

| T1 measurement (Next 16.5.0 default) | Chapter 2 mechanism | Result |
|---|---|---|
| `/m/M001` 200, `/m/M001/` 308 → `/m/M001` | `skipTrailingSlashRedirect: true`; front server answers 301 itself | 301 → `/m/M001/`; `/m/M001/` 200 |
| HEAD/POST/PUT page 200, `/missing` HEAD/POST/PUT 404 | method check first in the front server | 405, including unknown paths |
| `/m/m001/…`, `.HTML`, `%2f`, `./`, `../` 200; `//`, trailing `/` 308 | raw allow-list on `req.url` before Next normalizes | 404 |
| Suspense `notFound()` streams 200 | all 404s decided before Next is called; pages never call `notFound()` | 404 with Chapter 1's body |
| FOO / lowercase `get` 400; HTTP/1.1 without Host 400 | unchanged: Envoy's codec rejects them first (README C-13) | as Chapter 1 |
| `X-Powered-By: Next.js` | `poweredByHeader: false` (and the pin below) | absent |
| `Vary: rsc, …`, `x-nextjs-*`, `Cache-Control`, `ETag` | response pinning; `generateEtags: false`; `compress: false` | absent |
| `Connection: keep-alive` | pinned `Connection: close`; kernel admits one request per socket | close |
| `cacheComponents` without `partialPrefetching` warns | `partialPrefetching: true` | no warning |

Response pinning (`kernel/src/front.ts`): before Next runs, the front server sets `Content-Type: text/html; charset=utf-8` and `Connection: close` and replaces `setHeader`/`appendHeader`/`removeHeader`/`writeHead` so Next can set nothing else (only a `Content-Length` it computed for a buffered body would pass). Next writes headers only through these methods (`send-payload.js`, `base-http/node.js`). The originals are restored afterwards, so a kernel error reply still works. Request headers that switch Next to another output are deleted before Next sees them: `RSC`, `Next-*`, `x-nextjs-*`, `x-middleware-*`, `x-prerender-*`, `Purpose`, `If-*`. A client sending `RSC: 1` therefore still gets the HTML page.

Client bundles are not served. `/_next/static/*` is not in Chapter 0's allow-list and returns 404, as it does in Chapter 0. The page references those scripts, so a browser logs failed loads, but nothing depends on them: the Suspense reveal scripts (`$RC`) are inline, the beacon is inline, and the pages use plain anchors.

### Framing: streamed HTML is chunked

Chapter 1 sent every response with `Content-Length`. A streamed page cannot know its length before the first byte, so HTML is now `Transfer-Encoding: chunked` to HTTP/1.1 clients (Node's framing; T1 measured the same for PPR pages) and close-delimited to HTTP/1.0 clients. Status, `Content-Type` and `Connection: close` are unchanged; JSON and CSV keep `Content-Length`. **This cannot be satisfied literally together with streaming SSR** and needs a Compromise Register entry (proposed: C-15). `tools/raw-http.ts` accepts chunked and close-delimited bodies so the raw HTML cases can still assert one complete response per connection.

### Request-time prerender and `connection()`

Measured locally: with `cacheComponents`, Next performs a prospective prerender at request time in addition to the real render. Fetches started in that pass reject with `HANGING_PROMISE_REJECTION` ("During prerendering, fetch() rejects when the prerender is complete"). The first implementation treated that rejection as a downstream failure and destroyed a response that had otherwise completed. Each hole now awaits `connection()` before its downstream read. The prospective pass then issues no downstream request at all, and the real render reads each downstream once.

### Failures after the head

`404/301/405/503` and the merchant/period reads are decided before any streaming starts, so they are unchanged. The three hole reads happen after the 200 head is sent.

**Behaviour change, only when settlement or counter fails after admission and the shell is flushed (the readiness gate passed and the merchant/period reads succeeded):** before, Chapter 1 answered **502 `bad gateway`**. Now the response starts as **200** and the connection is destroyed mid-body: no terminating chunk is sent, and no `PageViewed`/`PeriodSelected` is published. The hole calls the request's `abort()`, which destroys the socket rather than letting React stream a client-side error fallback. That fallback would never render, because no client JS is served, so the page would otherwise "finish" as a 200 with missing figures. A unit test checks the raw bytes: no `0\r\n\r\n` terminator. Undici `fetch` resolved such a truncated body without an error in that test, so strict clients see a truncated transfer and lenient ones may not.

### Publishing after a successful response: `'finish'`, not `after()`

`PageViewed` (and `PeriodSelected` for period pages) are published by the front server after the Node response emits **`'finish'`** with `writableFinished` and no stream error, and only when the status is 200. This is the kernel's `writeResponse` rule, applied to the whole streamed body: `finish` means the last chunk, including the terminating chunk, was handed to the OS. If the client aborts mid-stream, or a hole aborts the response, `'close'` arrives first and nothing is published. A `curl -I -X GET` that closes after the head published nothing in the local run. `after()` was rejected for two reasons. Next runs `after()` callbacks once the response is *closed*, whether or not every byte was written, so a client abort mid-stream would still publish a view. And `after()` lives inside the Next render, which cannot see the socket outcome. Because the front server awaits the outcome inside the kernel handler, graceful shutdown still drains in-flight publications under Chapter 1's bounded deadline.

## api-edge (D2)

A separate Next app (`cacheComponents` off) with `export const runtime = 'edge'` in every route handler: `/api/merchants.json`, `/api/periods.json`, `/api/counter.json` and `/api/m/[mid]/[period]/[file]` (summary or daily). It has the same front server as portal-next, restricted to the `api-list`/`api-figure` routes. Unknown merchants/periods are 404 because settlement answers 404 and the handler maps upstream statuses exactly as the kernel's `upstream()` does. Error bodies are the kernel's (`not found\n`, `text/plain`).

**What "edge" means in self-hosted Next 16.5.0:** there is no separate edge server. The route handlers are compiled to `.next/server/edge/…` and run inside the same Node 24 process, in a V8 context created with Node's `vm` module by Next's sandbox (`next/dist/server/web/sandbox`, an `EdgeRuntime` from `edge-runtime`), which exposes Web APIs only (no `node:*`, no Node `http`). The Node front server owns the socket; Next's `runEdgeFunction` hands the request into the sandbox and pipes the returned `Response` back. `next build` warns `The Edge Runtime is deprecated. You can use the "nodejs" runtime instead`. Each build records that the requirement relies on a deprecated runtime.

The edge bundle imports the kernel's JSON module unchanged: `stringifyJson`/`parseJson` use `JSON.rawJSON` and the reviver's source text, which the sandbox's V8 provides. No port was needed. A kernel test keeps every module the edge bundle imports (`errors`, `json`, `routes`, `presentation`, `figures`, `validation`, `events`, `index`) free of `node:` imports. Bodies are `stringifyJson(value) + "\n"` of the parsed internal response, which is how Chapter 1 serialized them, so they are byte-identical to Chapter 1 for the same upstream bytes. Against `baseline/out/api`, all 110 value-exact endpoints compared equal with the parity parser (local fixture downstreams, both the host build and the built image).

**Content-Length:** Next 16.5.0's edge adapter drops a handler's own `Content-Length` and streams the body chunked (measured; T1 saw the same for API routes). For JSON there is no streaming requirement, so api-edge's front server buffers Next's body and frames it with `Content-Length`, exactly as Chapter 1 did. `Content-Type` passes through with Chapter 1's spelling (Next writes lowercase names).

## button-worker (D3/D4)

`workerd serve config.capnp` with sockets `*:8080` (statement Worker) and `*:8081` (probe Worker: `/healthz`, `/readyz` 200; others 404/405). The data socket returns 404 for anything that is not `^/m/M[0-9]{3}/[0-9]{4}-[0-9]{2}\.csv$` (the ingress already sends nothing else). The Worker's only egress is the `BUTTON` binding (`external` service `button.acme.svc.cluster.local:8080`; it is also `globalOutbound`).

- **Upstream request:** method, path and query only, to `http://button.acme.svc.cluster.local:8080`. No client header is copied. Locally, button received exactly `Host: button.acme.svc.cluster.local:8080` for GET and HEAD. For PUT, workerd added `Content-Length: 0`, which does not change button's 405. The `Host` header names button so the Worker's outbound sidecar routes the call over mTLS. T1: `workerd serve` adds neither `CF-Worker` nor `Accept-Encoding`, which only `wrangler dev` adds.
- **Response to the client:** status, `Date`, `Content-Type`, `Content-Disposition`, `Content-Length` copied from button. Everything else is dropped. workerd keeps a known length as `Content-Length` (T1; verified again in the image). `Connection: close` comes from the ingress (`max_requests_per_connection: 1`), as in Chapter 1. Header order differs from Chapter 1 (workerd emits `Content-Length` and `Date` first), which the brief allows.
- **Image:** `debian:bookworm-slim@sha256:e67eeead…` + `ca-certificates` (T1: a slim image without a CA bundle exits at start) + the `workerd` binary from `@cloudflare/workerd-linux-arm64@1.20261202.1`, run as an unprivileged user. arm64 only, like the kind node it targets.
- **Deterministic bundle:** `bun build` (Bun 1.3.5) of `src/worker.ts` and `src/probes.ts`, no dependencies, ESM. SHA-256 `db834ec9fc23ab2a5302793df003315f8d4eae3d4e76c99b91a15b749eff68cd` (`worker.js`) and `c0928a0a04db740b38535da0089991e0bd98b8ef83ef974e6486a1face346f4b` (`probes.js`), identical across repeated builds and between macOS and the Linux build stage. workerd treats every named export of the main module as an entrypoint, so `worker.ts` exports only the default handler and the logic lives in `handler.ts`, which is unit-tested under Node.
- **One upstream attempt:** the Worker → button hop is mesh-internal, where Istio's default sidecar retry policy would apply. The `button-internal` VirtualService sets `retries: { attempts: 0 }` for port 8080, matching the gateway routes.

### What a press means now

The press is still counted in `button` (FR-4): button publishes `ButtonPressed` only after its own `'finish'`. The Worker adds a hop between button and the client: button → button sidecar → Worker sidecar → workerd → Worker sidecar → ingress → client. Chapter 1 limit 1 ("Envoy moves the observable peer") therefore extends by one more proxy and one more runtime. T1 measured that a client abort propagates through workerd to the upstream about 100 ms later, versus about 1 ms direct. A 125-byte statement is always fully handed to the OS by button before any client abort can arrive. Parity keeps every aborted-download and RST case and its expected delta. **The cluster deltas have not been observed yet** (not deployed). If the Worker changes a delta, the orchestrator records it here as a finding; the expectation must not be edited.

## Identities, authorization and ingress

`portal` is removed from the identities, policies and manifests (`up.sh` deletes the old Deployment, Service and ServiceAccount, because `kubectl apply` does not prune). New dedicated ServiceAccounts: `portal-next`, `api-edge`, `button-worker`, all with `automountServiceAccountToken: false`. Sidecar injection, `holdApplicationUntilProxyStarts`, probe rewriting and the mesh-wide STRICT policy apply to them exactly as in Chapter 1. The namespace-wide inbound `chapter-1-connection-envelope` EnvoyFilter also covers them.

| Destination | Allowed callers | Ports |
|---|---|---|
| Kafka | ingest, hierarchy, settlement, counter, button, interactions, **portal-next** | 9092 |
| hierarchy, counter | **portal-next, api-edge** | 8080, 8081 |
| settlement | **portal-next, api-edge**; button | 8080/8081; button 8080 |
| **button** | **button-worker only** | 8080 |
| portal-next, api-edge, interactions, button-worker (`public: "true"`) | ingress gateway | 8080 |

`button` lost its `public` label: the ingress can no longer call it directly. Ingress routes: the statement regex → `button-worker`; prefix `/api/` → `api-edge`; prefix `/i/` → `interactions` (unchanged); everything else → `portal-next`; all with `retries: { attempts: 0 }`. The data-plane gate in `up.sh` now requires the ingress, three store proxies and eight application proxies (≥ 12). Each application proxy must match `<deployment>-<hash>-<suffix>` exactly, so a `button-worker` pod cannot stand in for a missing `button` proxy, and any remaining Chapter 1 `portal` proxy fails the gate. `bootstrap.test.ts` covers both; the prefix case was confirmed failing against the old prefix check.

Resources (from the manifests, excluding sidecars): portal-next and api-edge request 50m / 128 MiB and are limited to 500m / 384 MiB each, with a 192 MiB old-space cap; Next's in-process renderer is larger than Chapter 1's portal (limit 250m / 256 MiB). button-worker requests 50m / 32 MiB and is limited to 250m / 128 MiB. Relative to Chapter 1's steady total this adds two workloads (with sidecars) and removes one. The budget table must be regenerated after deployment.

## Parity (D1)

`tools/parity.ts` keeps every Chapter 1 case. It adds a sweep of all 73 HTML files in `baseline/out` (index, 18 redirect pages, 54 period pages) plus `/`, `/m/M001/` and a query alias. Each must return 200 with `text/html; charset=utf-8`, and its extracted figures and visible text must equal the baseline file's. Extraction (`pageFigures`) ignores scripts, styles, React's comment separators and hidden-segment placement, and decodes entities. It compares: title, h1, crumb, nav text and links, h2 headings, header rows, the summary row, daily rows in order, merchant rows and their links, the download button's attributes and text, the meta-refresh target and continue link, and the counter panel's *shape*. Counts and the clock vary; the caption's "access/event log" wording was changed in Chapter 1. The footer is excluded because it names the chapter. The raw HTML cases now compare these figures instead of bytes; CSV stays byte-exact (golden hash) and JSON value-exact; every status and press delta is unchanged. Locally, with random 0–150 ms hole delays, 8 fetches of one period page produced 8 different body hashes and identical figures, and all 73 pages matched.

## Not satisfied literally / open items

1. **Streamed HTML is chunked, not `Content-Length`** (above). Needs a register entry; parity accepts the framing for HTML only.
2. **Hole failures after the head reset the connection instead of answering 502** (above).
3. **The navigation is in the first dynamic boundary, not the build-time static shell:** it depends on runtime periods.
4. **`/_next/static/*` is 404**, so Next's client runtime never loads. This preserves Chapter 0's allow-list; nothing visible depends on it.
5. **`runtime = 'edge'` is deprecated in Next 16.5.0** (build warning), and in self-hosting it means a `vm` sandbox inside the Node process.
6. **`output: 'standalone'` is used with a custom server**, which Next's custom-server guide says standalone does not trace. The image copies standalone's traced tree and adds the front server, the kernel (as a workspace link, because Node will not strip types under `node_modules`) and KafkaJS. Standalone's `server.js` is not run.
7. README's register still describes C-09 as "local `wrangler dev`". Chapter 2 runs `workerd serve` in the cluster: `wrangler dev` adds upstream headers that would change what button sees (T1).
8. Not deployed: cluster parity, the Worker's effect on the RST cases, resource/latency measurements and the 200,001-user run are outstanding.

## Run and verify

```sh
cd services
bun install --frozen-lockfile
bun run test         # node --test, unchanged runner
bun run typecheck    # services + portal-next + api-edge
bun run build        # next build ×2 and the worker bundle
cd ..
bash -n infra/up.sh
./infra/up.sh        # orchestrator only
```

Parity is invoked as in Chapter 1 (`node tools/parity.ts --base-url … --settlement-url …`) after `perl baseline/button.pl build`.
