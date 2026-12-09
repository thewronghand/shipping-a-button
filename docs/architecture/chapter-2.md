# Chapter 2 — Stack and runtime (S-02)

S-02 asked for Bun tooling, Node for server-side rendering and Workers in front of the button API. Chapter 2 accepts all three on top of Chapter 1's mesh: the portal becomes a Next.js App Router application with partial prerendering and streaming SSR, the public JSON API becomes a second Next.js application whose handlers run in Next's edge runtime, and statement downloads pass through a workerd Worker before reaching `button`. The figure contract is still [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes) with the comments in [button.pl](../../baseline/button.pl) authoritative; the HTTP envelope is still Chapter 1's, including README C-11–C-14, with Chapter 2's own exceptions registered as README C-15. `baseline/` and `golden/` are unchanged.

**Status, 2026-12-04.**

- Round 1 was deployed with `infra/up.sh` (EXIT=0) and passed cluster parity (190 cases, counter +22).
- Round 2 was deployed at `f55a58d` (`up.sh` EXIT=0, 83 s) and passed cluster parity (190 cases, counter +22, EXIT=0). Its review passed.
- Round 3 was deployed at `08855fc` (`up.sh` EXIT=0, 77 s) and passed cluster parity (190 cases, counter +22, EXIT=0). That run included the new checks: complete pages, exact header names and equal visible text in order. Its review passed.
- Round 4 was deployed at `f1ba4b2` (`up.sh` EXIT=0, 75 s; the transition policy was deleted, leaving the AuthorizationPolicies `button-callers`, `counter-callers`, `default-deny`, `hierarchy-callers`, `public-callers` and `settlement-callers`) and passed cluster parity (190 cases, counter +22, EXIT=0), including the hidden-attribute, after-`</body>` and `Accept-Encoding` checks. Its review passed with four LOW findings; the review loop stopped there. SIGHUP handling in `up.sh` was added afterwards (see below); the remaining two are recorded as known limits under Parity.
- Round 5 (`d0ea259`) was deployed and checked by the orchestrator. Following the user's decision (2026-12-04), it registers README C-15, answers a hole failure before the head with Chapter 1's 502, and serves Next's client assets so pages hydrate. Cluster parity passed (190 cases, counter +22, EXIT=0) including the asset block. The Envoy fault-probe and the browser check through the ingress also passed (both below). Its review passed with one MEDIUM and three LOW findings.
- Round 6 fixed those findings: no publish after a pre-head 502 even if Next later sets `statusCode = 200`, wording of the pre-head boundary, a test against the real Next build, and wider parity coverage of the assets (manifests, file-name case, HTTP/1.0, measured press delta). Its re-review passed with three LOW findings, fixed in `1f0a3a8`, `c464d81` and `4772343` without a further review.
- **Final (`4772343`).** Deployed with `up.sh` (EXIT=0). Cluster parity with `--static-dir` copied out of the deployed portal-next image passed: 190 cases, counter +22, EXIT=0. The 9 fetched assets equalled the build's file list; the 15 unlisted `/_next` paths returned 404; POST, HEAD and PUT on an asset returned 405; the counter did not move across the asset block.

Header sets and page reveals below were measured through the round 1 ingress. The fault-probe results were measured by the orchestrator through the round 2 ingress. Everything else not marked as a cluster or T1 measurement was measured locally against fixture-backed downstreams.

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

`services/` installs with `bun install` and pins `bun.lock`; `package-lock.json` is gone. `bun run test` runs the unchanged `node --test` suite (`pretest` still prepares fixtures) and `bun run typecheck` runs `tsc` for the services and both Next apps. `bun test` is not used: T1 measured only 7 of 23 passing under Bun's runner (16 failed, 10 errors). The root `postinstall` still runs the KafkaJS Node 24 timer patch with `node`; after `bun install` the patched line `Math.max(0, this.throttledUntil - Date.now())` is present.

Images: the Bun binary is copied from `oven/bun:1.3.5-slim@sha256:6111acec…` into the pinned Node base. The plain Node services install with `bun install --frozen-lockfile --production --filter …` for their seven workspaces only, so no Next/React/SWC enters their images (`test ! -e node_modules/next` is a build step). That image stage runs the KafkaJS patch explicitly and greps for the patched line, rather than relying on whether a filtered install runs root lifecycle scripts. Every service still runs `node src/main.ts` on Node 24.11.1. `up.sh` requires `bun` 1.3.5 and runs `bun install --frozen-lockfile && bun run test && bun run typecheck`.

*Chapter 4: Bazel builds the images from rules_js's install of `pnpm-lock.yaml`, derived from `bun.lock`; no image contains Bun or runs `bun install`. The plain Node service images share one `node_modules` layer holding the same seven workspaces' production dependencies, hoisted as Bun laid them out, with KafkaJS patched by rules_js. `up.sh`'s gates changed too. See [Chapter 4](chapter-4.md#image-layers).*

*Chapter 5: there are no plain Node service images any more: the six services are Rust, and only portal-next and api-edge run on Node. See [Chapter 5](chapter-5.md#the-kernel-and-the-services).*

## portal-next

### What is prerendered and what streams

`next build` reports `/`, `/m/[mid]` and `/m/[mid]/[period]` as ◐ Partial Prerender. The **static shell** prerendered at build time is the document: `<html lang="en">`, the head (charset, viewport, the Chapter 1 style sheet) and the footer. The navigation cannot be in that build-time shell: it lists the periods and marks the current one, which are runtime data from settlement, and the route has no static params. It renders in the first dynamic boundary together with the title, merchant heading and crumb. That boundary then contains **three nested Suspense holes**, each streamed independently:

1. the settlement summary table (`settlement /internal/m/Mnnn/YYYY-MM/summary`),
2. the counter panel (`counter /internal/counter`, plus the counted-at clock),
3. the daily breakdown table (`settlement …/daily`).

Figures are kernel code: BigInt money parsed by the kernel reviver and formatted with `commify` on the decimal text; basis points stay integers (`percent`). No float touches a figure. Each hole is a whole block element (table or div), so React's hidden segment is always a `<div hidden>` and never a table-context fragment.

*Chapter 5: portal-next still prerenders the shell and streams these three holes, but each hole's HTML now comes from `portal-leptos`, which renders the same settlement and counter reads with Leptos (money as checked `i64`), inside a `<div style="display:contents">`. See [The Leptos holes](chapter-5.md#the-leptos-holes).*

The hover beacon script is Chapter 1's text unchanged (`presentation.beaconSource`), but it is emitted **at the end of each page's content** instead of just before `</body>`. Streaming does not allow the Chapter 1 position. React writes everything the layout renders after the Suspense boundary, including any script placed after the footer, into the shell. After the last boundary it writes only the closing `</body></html>`, and no element can be attached there. Measured on 2026-12-04 with a build that rendered `<Beacon />` after the footer (local fixture downstreams, period page M001/2026-07, 40,263 bytes):

- the beacon script was at byte 1,903, in the shell right after the footer (byte 1,505);
- the first hidden segment started at byte 2,294;
- `class="button"` was at byte 10,984, inside a later hidden segment;
- `</body>` was at byte 40,249.

A browser runs an inline script when the parser reaches it, so `document.querySelector('.button')` returns null at that point and no listener is attached. This holds whatever the network timing is, because the button comes later in the same byte stream. In the shipped placement (live page through the ingress, 40,240 bytes), the script is at byte 11,001, inside hidden segment `S:1` (from byte 10,099), after `class="button"` at byte 10,464. It runs when parsed, finds the button, and the listener survives React's `$RS`/`$RC` moves. The same script text also appears twice inside Next's inline RSC payload strings (`self.__next_f.push`). Those are data and never execute: React hydrates the existing script element and does not run it again. Since round 5 the client runtime loads and hydrates the page (below), and the listener attached at parse time survives hydration: in a local Chromium check one hover sent one beacon and a second hover a second one. The position is registered as README C-15.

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

Response pinning (`kernel/src/front.ts`): before Next runs, the front server sets `Content-Type: text/html; charset=utf-8` and `Connection: close` and replaces `setHeader`/`appendHeader`/`removeHeader`/`writeHead` so Next can set nothing else (only a `Content-Length` it computed for a buffered body would pass). Next writes headers only through these methods (`send-payload.js`, `base-http/node.js`). The originals are restored when the response emits `'close'`, not when `render()` resolves, because Next may still write after its handler promise settles. In api-edge's buffer mode an earlier restore would drop buffered chunks; a unit test ends the body after `render()` resolved and checks the `Content-Length` framing. If `render()` throws before any header was sent, the originals are restored at once so the kernel can write its error reply. Request headers that switch Next to another output are deleted before Next sees them: `RSC`, `Next-*`, `x-nextjs-*`, `x-middleware-*`, `x-prerender-*`, `Purpose`, `If-*`. A client sending `RSC: 1` therefore still gets the HTML page.

### Client assets and hydration (README C-15)

Until round 4 `/_next/static/*` returned 404, as in Chapter 0, so Next's client runtime never loaded and pages did not hydrate. Round 5 serves exactly the files the build wrote:

- **Allow-list.** At start the front server reads every file under the app's `.next/static` (`src/assets.ts`) into memory, keyed by its public path `/_next/static/<relative path>`. The current build has 9 files, about 573 KB: six content-hashed `/_next/static/chunks/*.js` and three `/_next/static/<build id>/_{build,clientMiddleware,ssg}Manifest.js`. The 76 swept pages reference six of them (the six chunks). A file whose extension has no pinned `Content-Type` (only `.js` and `.css` have one), or an empty directory, fails the start. Standalone output leaves `.next/static` out, so the image copies it explicitly.
- **Order.** The method check comes first, so HEAD, POST and PUT on an asset are 405. Next the raw path, with the query removed as on every route, is looked up exactly: no prefix match, no normalization, no decoding, no case folding. A hit is answered from memory by the kernel's `writeResponse`; Next never sees it and nothing is published.
- **Headers.** `Content-Type` (`text/javascript; charset=utf-8` or `text/css; charset=utf-8`), `Content-Length` (the file size), `Cache-Control: public, max-age=31536000, immutable`, `Connection: close` and Node's `Date`.
- **Everything else stays 404**, decided by Chapter 0's allow-list exactly as before: unknown hashes, `/_next/data/…`, `/_next/image?…`, `/_next/static/` and `/chunks/`, trailing slash, dot segments, `%2F`/`%5F`/`%2E` variants, case changes and `.map`. `portal-next/src/front.test.ts` covers each of these.

No existing parity or contract case requests a `/_next/` path (checked with `git grep _next` before registering), so no case changes status or press delta. The CSV download path is untouched: the ingress sends statements to button-worker, which never reaches portal-next.

**Browser check (local, 2026-12-04).** Playwright 1.60 with Chromium against a local portal-next (fixture downstreams, the round 5 build) loaded `/m/M001/2026-07.html`, `/` and `/m/M001/`:

- Hydration: React's container key is on `document` and fiber keys are on `h1` and `.button`; `window.next.version` is `16.5.0`.
- Console: no messages of any level, no page errors and no failed requests.
- Network: each page fetched exactly its referenced chunks (each 200 with the immutable header) and nothing else. The modern browser skips the `noModule` polyfill.
- Beacon: one `POST /i/button-hovered` with `{"merchant_id":"M001","period":"2026-07"}` per hover (1 after the first hover, 2 after the second).

**Through the ingress (orchestrator, round 5 deployment, Playwright):** the three pages hydrated on Next 16.5.0, the console had no messages, and the beacon fired once per hover and got 204.

### Framing: streamed HTML is chunked

Chapter 1 sent every response with `Content-Length`. A streamed page cannot know its length before the first byte, so HTML is now `Transfer-Encoding: chunked` to HTTP/1.1 clients (Node's framing; T1 measured the same for PPR pages) and close-delimited to HTTP/1.0 clients. Status, `Content-Type` and `Connection: close` are unchanged. **This cannot be satisfied literally together with streaming SSR**; it is registered as README C-15.

Framing is a per-case expectation in parity. A case may be `streamed` only if it is a 200 HTML page request, and even then `tools/raw-http.ts` accepts a body without `Content-Length` only for a 200 `text/html; charset=utf-8` response. Every CSV, JSON, 301 and 4xx/5xx response must carry `Content-Length`, as in Chapter 1:

- raw socket cases;
- raw HTTP/1.0 exchanges;
- `node:http` status probes, which also reject `Transfer-Encoding`;
- every `fetch` of JSON or CSV, which checks `Content-Length` against the bytes received.

Every pressed download (normal and long-query `fetch`es, HTTP/1.0 exchanges, raw cases with delta > 0) must also carry `Content-Length` equal to the golden statement's length. Unit tests show that a chunked CSV, a chunked JSON and a close-delimited JSON response each fail, while a chunked page passes.

### Request-time prerender and `connection()`

Measured locally: with `cacheComponents`, Next performs a prospective prerender at request time in addition to the real render. Fetches started in that pass reject with `HANGING_PROMISE_REJECTION` ("During prerendering, fetch() rejects when the prerender is complete"). The first implementation treated that rejection as a downstream failure and destroyed a response that had otherwise completed. Each hole now awaits `connection()` before its downstream read. The prospective pass then issues no downstream request at all, and the real render reads each downstream once.

### Failures after the head

`404/301/405/503` and the merchant/period reads are decided before any streaming starts, so they are unchanged. The three hole reads happen after the 200 head is sent.

**Behaviour change, only when settlement or counter fails after admission (the readiness gate passed and the merchant/period reads succeeded):** before, Chapter 1 answered **502 `bad gateway`**. Now the response is a **200** whose body stops early, and no `PageViewed`/`PeriodSelected` is published. The hole calls the request's `abort()`, which closes the socket rather than letting React stream a client-side error fallback, so the page never "finishes" as a 200 with missing figures. Registered as README C-15.

**Before the head: Chapter 1's 502 again (round 5).** The boundary is Node's `headersSent`: the head was *committed*. Node commits it on `writeHead()`, which only stores it, and puts it on the socket with the first write, `flushHeaders()` or `end()`. Next 16.5.0's page path never calls `writeHead()`; it calls `flushHeaders()` together with its first chunk (`next/dist/server/pipe-readable.js`), and the pin passes that straight through. On this build, therefore, committed and sent coincide. If a later Next stored the head with `writeHead()` and failed before flushing it, the after-head branch would run and the client would get FIN with no bytes, which Envoy reports as a 5xx.

- Round 2 to round 4: `abort()` committed the pinned 200 head first (`flushHeaders()`), then destroyed the response, so the kernel's 502 could not be reached by a hole failure.
- Round 5, **condition: a hole fails before the head was committed.** `abort()` hands the original response methods back and answers with the kernel's `writeResponse(502, errorBody(502))`: `HTTP/1.1 502 Bad Gateway`, exactly `Content-Type: text/plain`, `Content-Length: 12`, `Connection: close` and `Date`, body `bad gateway\n`, then FIN, to HTTP/1.1 and HTTP/1.0 clients alike. That is byte for byte what the kernel's catch writes for a 502. Next keeps rendering briefly; every header or body call it makes afterwards is a no-op, so nothing is added to the reply and nothing throws. Nothing is published, even if Next then assigns `statusCode = 200` (round 6: the success check also requires that `abort()` did not answer).
- After the head, nothing changed: the C-15 truncated 200 below.

`portal-next/src/front.test.ts` pins both sides with a fake render; its pre-head test also assigns `statusCode = 200` after `abort()`. Mutation checks: restoring the old `flushHeaders()` fails the 502 test; removing the no-op guard fails it (Next's later `setHeader` then throws); dropping the `!answered` condition from the success check fails it (PageViewed and PeriodSelected are published).

`portal-next/src/next-render.test.ts` runs the same handler against the **real portal-next build**. A normal GET must render to `</html>` and the terminating chunk and publish two events. Then `abort()` is called before Next runs, and HTTP/1.1 and HTTP/1.0 must each get exactly the kernel's 502 with FIN, the handler must finish within 5 s, and nothing may be published. It needs `next build` output and is **skipped** (with a reason) when `.next` is absent, as on a fresh checkout where `up.sh` runs the tests before the image build. With an existing build it exercises the current `front.ts` against whatever Next build is on disk. Restoring the old `flushHeaders()` fails it.

**How often is the pre-head branch reached?** On this build, never by a real downstream failure. With PPR the prerendered shell is written before the resumed render issues any hole read. Measured locally with timing logs: head and shell flushed 1.5 ms after Next was called, and the first settlement read arrived 6 ms after. With the summary read failing immediately (500), 200 HTTP/1.0 and 200 HTTP/1.1 probes (`--repeat 200`) all got the truncated 200; with the counter read failing, the same. The branch was exercised with the real Next build by calling `abort()` before Next ran: 502 with `Content-Length: 12` on both versions, and the handler finished within 22 ms in every run (Next's render resolved, so draining is not held up); `next-render.test.ts` now commits that experiment. `tools/fault-probe.ts --repeat N` counts the outcomes (`502 Content-Length 12`, `200 chunked truncated FIN`, …).

**Cluster evidence (orchestrator, round 5 deployment).** With Istio fault injection aborting settlement's summary and daily reads, `fault-probe --repeat 50` gave 50 of 50 truncated 200s on each HTTP version and **no 502**; the decoded `payloadBytes` was 1,918 (the shell, before any hole). Through Envoy, too, the pre-head case **cannot be provoked by a downstream fault**: it is pinned only by the two tests above.

Exactly what the application socket emits after the head, pinned by `portal-next/src/front.test.ts`:

| Client | Application socket |
|---|---|
| HTTP/1.1 | `HTTP/1.1 200 OK` with exactly `Content-Type`, `Connection: close`, `Date`, `Transfer-Encoding: chunked`; the chunks written so far; **no terminating `0\r\n\r\n` chunk**; then **FIN** (a normal close, not RST) |
| HTTP/1.0 | `HTTP/1.1 200 OK` with exactly `Content-Type`, `Connection: close`, `Date` (close-delimited: no `Content-Length`, no `Transfer-Encoding`); the bytes written so far; then **FIN**. To the client this is a complete-looking response. The only signs of failure are the missing `</html>` and missing figures (the reviewer measured 2,031 bytes without the daily table) |

Node's `response.destroy()` closes the socket with FIN. RST would need `resetAndDestroy()`, and the request has no unread body that would make the kernel send one. Undici `fetch` resolved the truncated chunked body without an error, so even over HTTP/1.1 a lenient client may not notice.

**Through Envoy (measured by the orchestrator on the round 2 deployment).** Istio fault injection aborted settlement's `/internal/m/M001/2026-07/daily` with 500, and was removed afterwards. With that fault in place:

| Client | Through the ingress |
|---|---|
| HTTP/1.0 | 200, close-delimited, 12,342 body bytes, no `</html>`, FIN |
| HTTP/1.1 | 200, chunked, 1,925 raw body bytes, no terminating chunk, no `</html>`, FIN |

Healthy, both versions returned 200 with `</html>`. Envoy therefore passes the application's framing and FIN through unchanged. An HTTP/1.0 client gets a complete-looking 200 whose page stops before the daily table. Locally, with a failing counter read, the probe reported the same HTTP/1.0 payload of 12,342 bytes. For HTTP/1.1 the 1,925 bytes are a raw count from before round 3 (chunk-size lines included, and possibly an earlier cut-off point). The round 5 re-probe (summary and daily aborted) recorded the decoded `payloadBytes`: 1,918 on both versions.

The command:

```sh
node tools/fault-probe.ts --base-url http://127.0.0.1:8098 --path /m/M001/2026-07.html
node tools/fault-probe.ts --base-url http://127.0.0.1:8098 --path /m/M001/2026-07.html --repeat 50
```

The probe only sends GETs and changes nothing in the cluster. For HTTP/1.0 and HTTP/1.1 it prints:

- the status line;
- the framing (`Content-Length n`, `chunked` or `close-delimited`);
- the total and body wire bytes, and the decoded page length (`payloadBytes`, chunk-size lines removed);
- whether the terminating chunk arrived;
- whether the decoded page, with trailing whitespace trimmed, ends with `</html>`;
- whether the connection ended with FIN or RST;
- the `outcome` line: `<status> <framing>` for a non-200, otherwise `200 <framing> complete|truncated <ending>`. With `--repeat N` only the count of each outcome is printed.

On the healthy round 1 deployment, both versions reported 200, `</html>` and FIN. HTTP/1.1 was chunked with a terminating chunk; HTTP/1.0 was close-delimited.

### Publishing after a successful response: `'finish'`, not `after()`

`PageViewed` (and `PeriodSelected` for period pages) are published by the front server after the Node response emits **`'finish'`** with `writableFinished` and no stream error, and only when the status is 200. This is the kernel's `writeResponse` rule, applied to the whole streamed body: `finish` means the last chunk, including the terminating chunk, was handed to the OS. If the client aborts mid-stream, or a hole aborts the response, `'close'` arrives first and nothing is published. A `curl -I -X GET` that closes after the head published nothing in the local run. `after()` was rejected for two reasons. Next runs `after()` callbacks once the response is *closed*, whether or not every byte was written, so a client abort mid-stream would still publish a view. And `after()` lives inside the Next render, which cannot see the socket outcome. Because the front server awaits the outcome inside the kernel handler, graceful shutdown still drains in-flight publications under Chapter 1's bounded deadline.

## api-edge (D2)

A separate Next app (`cacheComponents` off) with `export const runtime = 'edge'` in every route handler: `/api/merchants.json`, `/api/periods.json`, `/api/counter.json` and `/api/m/[mid]/[period]/[file]` (summary or daily). It has the same front server as portal-next, restricted to the `api-list`/`api-figure` routes. Unknown merchants/periods are 404 because settlement answers 404 and the handler maps upstream statuses exactly as the kernel's `upstream()` does. Error bodies are the kernel's (`not found\n`, `text/plain`).

**What "edge" means in self-hosted Next 16.5.0:** there is no separate edge server. The route handlers are compiled to `.next/server/edge/…` and run inside the same Node 24 process, in a V8 context created with Node's `vm` module by Next's sandbox (`next/dist/server/web/sandbox`, an `EdgeRuntime` from `edge-runtime`), which exposes Web APIs only (no `node:*`, no Node `http`). The Node front server owns the socket; Next's `runEdgeFunction` hands the request into the sandbox and pipes the returned `Response` back. `next build` warns `The Edge Runtime is deprecated. You can use the "nodejs" runtime instead`. Each build records that the requirement relies on a deprecated runtime.

The edge bundle imports the kernel's JSON module unchanged: `stringifyJson`/`parseJson` use `JSON.rawJSON` and the reviver's source text, which the sandbox's V8 provides. No port was needed. `api-edge/src/edge-imports.test.ts` starts from every file under `api-edge/app` and follows the imports transitively: relative imports, re-exports, type-only and side-effect imports, and `@acme/kernel/*` through the kernel's `exports` map. It fails on any `node:` specifier or on any package other than the kernel. The test was confirmed failing when a `node:fs` import was added to `kernel/src/validation.ts`, which the handlers reach only through `index.ts`. Bodies are `stringifyJson(value) + "\n"` of the parsed internal response, which is how Chapter 1 serialized them, so they are byte-identical to Chapter 1 for the same upstream bytes. Against `baseline/out/api`, all 110 value-exact endpoints compared equal with the parity parser (local fixture downstreams, both the host build and the built image).

**Content-Length:** Next 16.5.0's edge adapter drops a handler's own `Content-Length` and streams the body chunked (measured; T1 saw the same for API routes). For JSON there is no streaming requirement, so api-edge's front server buffers Next's body and frames it with `Content-Length`, exactly as Chapter 1 did. `Content-Type` passes through with Chapter 1's spelling (Next writes lowercase names).

## button-worker (D3/D4)

`workerd serve config.capnp` with sockets `*:8080` (statement Worker) and `*:8081` (probe Worker: `/healthz`, `/readyz` 200; others 404/405). The data socket returns 404 for anything that is not `^/m/M[0-9]{3}/[0-9]{4}-[0-9]{2}\.csv$` (the ingress already sends nothing else). The Worker's only egress is the `BUTTON` binding (`external` service `button.acme.svc.cluster.local:8080`; it is also `globalOutbound`).

- **Upstream request:** method, path and query only, to `http://button.acme.svc.cluster.local:8080`. No client header is copied. Locally, button received exactly `Host: button.acme.svc.cluster.local:8080` for GET and HEAD. For PUT, workerd added `Content-Length: 0`, which does not change button's 405. The `Host` header names button so the Worker's outbound sidecar routes the call over mTLS. T1: `workerd serve` adds neither `CF-Worker` nor `Accept-Encoding`, which only `wrangler dev` adds.
- **Response to the client:** status, `Date`, `Content-Type`, `Content-Disposition`, `Content-Length` copied from button. Everything else is dropped. workerd keeps a known length as `Content-Length` (T1; verified again in the image). `Connection: close` comes from the ingress (`max_requests_per_connection: 1`), as in Chapter 1. Header order differs from Chapter 1 (workerd emits `Content-Length` and `Date` first), which the brief allows.
- **Image:** `debian:bookworm-slim@sha256:e67eeead…` plus a CA bundle (T1: a slim image without one exits at start). The bundle is pinned as `ca-certificates=20250419~deb12u2`, with its dependencies `openssl=3.0.22-1~deb12u2` and `libssl3=3.0.22-1~deb12u2`, the bookworm-security versions current on 2026-12-04. Debian removes superseded security versions, so a later rebuild fails at that step rather than silently taking a newer bundle. The `workerd` binary comes from Bun's lockfile: `workerd@1.20261202.1` is a devDependency of `button-worker`, and `bun.lock` records the sha512 integrity of its `@cloudflare/workerd-linux-arm64` package. The build stage's `bun install --frozen-lockfile` verifies it, and the image copies the binary from there; there is no `npm install` step any more. The process runs as an unprivileged user. arm64 only, like the kind node it targets. *Chapter 4: the three packages come from Debian's dated snapshot, pinned by sha256, and are unpacked without apt, so the pins keep resolving; dpkg records them in `status` only. workerd comes from the same locked package through rules_js. See [Debian packages without apt](chapter-4.md#debian-packages-without-apt).*
- **Deterministic bundle:** `bun build` (Bun 1.3.5) of `src/worker.ts` and `src/probes.ts`, no dependencies, ESM. SHA-256 `db834ec9fc23ab2a5302793df003315f8d4eae3d4e76c99b91a15b749eff68cd` (`worker.js`) and `c0928a0a04db740b38535da0089991e0bd98b8ef83ef974e6486a1face346f4b` (`probes.js`), identical across repeated builds and between macOS and the Linux build stage. workerd treats every named export of the main module as an entrypoint, so `worker.ts` exports only the default handler and the logic lives in `handler.ts`, which is unit-tested under Node.
- **One upstream attempt:** the Worker → button hop is mesh-internal, where Istio's default sidecar retry policy would apply. The `button-internal` VirtualService sets `retries: { attempts: 0 }` for port 8080, matching the gateway routes.

*Chapter 5: the Worker is Rust, on workers-rs 0.9.0, compiled to Wasm and served by the same workerd from the same image base; there is no `bun build` bundle. Before the TypeScript Worker was deleted, `tools/button-worker.test.ts` compared the two on 36 cases, byte for byte. See [The Worker](chapter-5.md#the-worker).*

### What a press means now

The press is still counted in `button` (FR-4): button publishes `ButtonPressed` only after its own `'finish'`. The Worker adds a hop between button and the client: button → button sidecar → Worker sidecar → workerd → Worker sidecar → ingress → client. Chapter 1 limit 1 ("Envoy moves the observable peer") therefore extends by one more proxy and one more runtime. T1 measured that a client abort propagates through workerd to the upstream about 100 ms later, versus about 1 ms direct. A 125-byte statement is always fully handed to the OS by button before any client abort can arrive. Parity keeps every aborted-download and RST case and its expected delta. Cluster parity on the round 1 deployment passed every aborted-download and RST case with its Chapter 1 expected delta (orchestrator's run and the round 2 tool's run, both +22), so the Worker changed no delta. If a later run shows a change, it is recorded here as a finding; the expectation must not be edited.

## Identities, authorization and ingress

`portal` is removed from the identities, policies and manifests. `up.sh` deletes the old Deployment, Service and ServiceAccount, because `kubectl apply` does not prune. It does so only after the ingress has switched to the Chapter 2 routes, with `--cascade=foreground --wait=true`, so the Pods are gone before the proxy gate runs. New dedicated ServiceAccounts: `portal-next`, `api-edge`, `button-worker`, all with `automountServiceAccountToken: false`. Sidecar injection, `holdApplicationUntilProxyStarts`, probe rewriting and the mesh-wide STRICT policy apply to them exactly as in Chapter 1. The namespace-wide inbound `chapter-1-connection-envelope` EnvoyFilter also covers them.

| Destination | Allowed callers | Ports |
|---|---|---|
| Kafka | ingest, hierarchy, settlement, counter, button, interactions, **portal-next** | 9092 |
| hierarchy, counter | **portal-next, api-edge** | 8080, 8081 |
| settlement | **portal-next, api-edge**; button | 8080/8081; button 8080 |
| **button** | **button-worker only** | 8080 |
| portal-next, api-edge, interactions, button-worker (`public: "true"`) | ingress gateway | 8080 |

`button` lost its `public` label: the ingress can no longer call it directly.

On a redeploy over Chapter 1, button's new Pods lose that label before `50-ingress.yaml` moves statements to button-worker, which would leave a window of RBAC 403s. `up.sh` therefore applies the policy in steps:

1. Before `40-services.yaml`, it applies `35-transition.yaml`, a temporary `chapter-2-transition-button` policy that still allows the ingress gateway to call button on 8080.
2. It applies `50-ingress.yaml`.
3. It waits until the gateway's own route table (`istioctl proxy-config routes`) contains `outbound|8080||button-worker.acme.svc.cluster.local`.
4. It deletes the transition policy.

The final state allows only button-worker to call button.

Every exit path after `35-transition.yaml` is applied removes `chapter-2-transition-button`:

- A failing command: the ERR trap deletes the policy first, then prints diagnostics. A failing command substitution is reported once.
- The route-wait timeout now fails with `false`, so it goes through the same ERR path.
- Any other exit, including an explicit `exit`: the EXIT trap deletes it.
- SIGINT, SIGTERM and SIGHUP (a closed terminal or dropped SSH session): they exit with 130, 143 and 129 through the EXIT trap.

The final gate fails closed. It assigns the `kubectl get` result on its own line, so a failing `get` trips errexit, then fails if the policy is present. `tools/up-transition.test.ts` runs up.sh's own marked blocks with stubbed `kubectl`, `istioctl` and diagnostics. It covers the timeout, the three signals, a failing substitution, the successful switch and the gate (policy absent, present, and `get` failing). Mutation checks: removing the EXIT trap together with `false`, removing the signal traps, or removing the single-report guard each fails a test.

One window remains: Chapter 1's `portal` calls hierarchy, settlement and counter, and `25-authorization.yaml` no longer allows it, from that step until the ingress stops routing pages to it. Old portal pages may answer 502 during a redeploy.

Ingress routes: the statement regex → `button-worker`; prefix `/api/` → `api-edge`; prefix `/i/` → `interactions` (unchanged); everything else → `portal-next`; all with `retries: { attempts: 0 }`. The data-plane gate in `up.sh` now requires the ingress, three store proxies and eight application proxies (≥ 12). Each application proxy must match `<deployment>-<hash>-<suffix>` exactly, so a `button-worker` pod cannot stand in for a missing `button` proxy, and any remaining Chapter 1 `portal` proxy fails the gate. `bootstrap.test.ts` covers both; the prefix case was confirmed failing against the old prefix check.

Resources (from the manifests, excluding sidecars): portal-next and api-edge request 50m / 128 MiB and are limited to 500m / 384 MiB each, with a 192 MiB old-space cap; Next's in-process renderer is larger than Chapter 1's portal (limit 250m / 256 MiB). button-worker requests 50m / 32 MiB and is limited to 250m / 128 MiB. Relative to Chapter 1's steady total this adds two workloads (with sidecars) and removes one. The budget table must be regenerated after deployment.

## Parity (D1)

`tools/parity.ts` keeps every Chapter 1 case. It adds a sweep of all 73 HTML files in `baseline/out` (index, 18 redirect pages, 54 period pages) plus `/`, `/m/M001/` and a query alias. Pages are read over a raw socket, because `fetch` accepts a chunked body that lacks its terminating chunk. Each page must return 200 with exactly the HTML header names and must be complete: chunked bodies need their terminating chunk, and every body framed without `Content-Length` must end with `</html>` after trailing whitespace is trimmed. That last rule also catches the close-delimited HTTP/1.0 truncation measured above. It applies wherever parity accepts a streamed page: the sweeps, raw cases and HTTP/1.0 exchanges. Each page's extracted figures and visible text must equal the baseline file's.

Extraction (`pageFigures`) first applies React's reveals (`revealed()`): every `<div hidden id="S:n">` segment is moved into the placeholder that its `$RC("B:m","S:n")` or `$RS("S:n","P:m")` call names. That gives the order a browser shows. A segment no call reveals, or a placeholder that never receives content, fails, because in a browser that content would stay hidden or missing. Scripts, styles and React's comment separators are then ignored and entities decoded. It compares: title, h1, crumb, nav text and links, h2 headings **in document order**, header rows **in document order**, the summary row, daily rows in order, merchant rows and their links, the download button's attributes and text, the meta-refresh target and continue link, and the counter panel's *shape*. Counts and the clock vary, and Chapter 1 changed the caption wording from "access log" to "event log".

Beyond those regions it compares **every visible word of the body in document order**. Tags separate words and React's comment separators do not. The text read runs from `<body>` to the end of the page, because a parser moves anything after `</body>` or `</html>` into the body. Excluded: `<title>` (React can place it in the body), `<template>`, elements carrying the boolean `hidden` attribute (in any element; not `aria-hidden`, and not a class that merely contains "hidden"), scripts and styles, the footer (it names the chapter), and the counter panel, which is compared by shape and kept only as a position marker. Any extra, missing or reordered text elsewhere fails; a unit test inserts a stray paragraph.

**Header names per route class** are pinned from the wire. These are the sets measured through the ingress on 2026-12-04; any extra header (for example a future Next, workerd or Envoy default) fails:

| Class | Header names |
|---|---|
| HTML 200 | `content-type`, `date`, `server`, `connection`, `x-envoy-upstream-service-time`, plus `transfer-encoding` on an HTTP/1.1 response only |
| JSON 200 | the same without `transfer-encoding`, plus `content-length` |
| CSV 200 | the JSON 200 set plus `content-disposition` |
| 301 | the JSON 200 set plus `location` |
| Application 404/405/413/503 | the JSON 200 set |
| Envoy's own 400/408/404 | `content-length`, `content-type`, `date`, `server`, `connection` |
| Client asset 200 (C-15) | the JSON 200 set plus `cache-control` |

These sets are checked on every raw case, every raw HTTP/1.0 exchange, every `node:http` status probe and every page in the sweep. They are also checked on each JSON fetch in the 110-endpoint sweep and on each CSV download fetch. `fetch` exposes every received header name but merges repeated names, so duplicates are caught only on the raw paths. A dedicated block also covers HTML 200 over HTTP/1.1 and 1.0, JSON, 301, application 404s on all three backends, 405 on all three backends and Envoy's 400. One more HTML request carries `RSC: 1`, `Next-Router-Prefetch: 1` and `If-None-Match: *`; it must still return 200 with the HTML header set and figures equal to the baseline page. Another carries `Accept-Encoding: gzip, br`. It must return a complete, uncompressed 200 page (no `content-encoding`) with exactly the HTML header names and equal figures and visible text. Chapter 1 never compressed, and neither `compress: false` in Next nor the ingress may start to. The raw HTML cases compare these figures instead of bytes; CSV stays byte-exact (golden hash) and JSON value-exact; every status and press delta is unchanged. Locally, with random 0–150 ms hole delays, 8 fetches of one period page produced 8 different body hashes and identical figures, and all 73 pages matched.

**Client assets (C-15).** Every page read in the sweep must reference at least one `/_next/static/` asset, and the union is collected from the 73 pages and 3 aliases (script `src`, preload `href` and the copies in the inline RSC payload). No page links the three build manifests, so parity reads the build ID from the RSC payload (`"b":"<id>"`; every page must carry the same one) and adds Next 16.5.0's three fixed names, `/_next/static/<id>/{_buildManifest,_clientMiddlewareManifest,_ssgManifest}.js`. In the current build that is all 9 files, but without `--static-dir` parity cannot tell: a build that emitted an unreferenced chunk would leave it unfetched. After the header-class block:

- each asset must return 200 over a raw HTTP/1.1 socket with exactly the asset header names, `Cache-Control: public, max-age=31536000, immutable`, the pinned `Content-Type` for its extension and `Content-Length` equal to the bytes received; one asset is also fetched over HTTP/1.0;
- with `--static-dir <dir>` the fetched set must equal the directory's file list exactly (no build file unfetched, nothing fetched that the build lacks), and each body must equal its file byte for byte. This is optional, and it must be the deployed image's directory: a local build has another build ID, so pointing it at `services/portal-next/.next/static` fails. To copy it out of the image: `docker create --name s acme/portal-next:chapter-2 && docker cp s:/app/services/portal-next/.next/static ./static && docker rm s`, then `--static-dir ./static`;
- 15 unlisted `/_next` paths must return 404: an unknown chunk, a changed hash, trailing slash, `.map`, the file name upper-cased (extension kept), the extension upper-cased, the `/_next/` prefix upper-cased, `./` and `../` segments, `%2F`, `%5F`, `/_next/static/`, `/_next/static/chunks/`, `/_next/data/…` and `/_next/image?…`;
- POST, HEAD and PUT on an asset must return 405;
- the counter is read before and after the block (with a one-second settle) and must not move: press delta 0, measured.

The round 5 version of this block (page-referenced assets only) passed on the cluster. Locally, against fixture downstreams and without Envoy's two headers, the round 6 rules found 9 assets (6 referenced plus 3 manifests); each matched its file byte for byte, and every unlisted path and method returned 404 or 405.

**Known limits (round 4 review, not fixed).** Visible-text comparison starts at `<body>`, so text placed before `<body>` or inside `<head>` (which a parser moves into the body) is not compared, and HTML comments are stripped after hidden elements are removed, so a comment containing a hidden start tag such as `<!--<p hidden>-->` can hide the visible text that follows it. `tools/up-transition.test.ts` prepends its own `set -Eeuo pipefail` instead of reading up.sh's line 2, and the order of `transition_applied=true` before applying `35-transition.yaml` sits outside the tested blocks. These are contrived shapes rather than regressions the current build produces; the review loop was stopped at four LOW findings.

## Not satisfied literally / open items

1. **Streamed HTML is chunked or close-delimited, not `Content-Length`** (above). Registered as README C-15. Parity accepts that framing only for 200 HTML page responses.
2. **Hole failures after the head answer a truncated 200 (no terminating chunk on HTTP/1.1; a short close-delimited body on HTTP/1.0; FIN in both) instead of 502** (above). Registered as README C-15. Before the head, a hole failure answers Chapter 1's 502 again (round 5). The behaviour through Envoy was measured with `tools/fault-probe.ts` on the round 2 deployment and again on round 5 (decoded `payloadBytes` 1,918; results above).
3. **The navigation is in the first dynamic boundary, not the build-time static shell:** it depends on runtime periods.
4. **The build's exact `/_next/static/` files return 200** where Chapter 0 answers 404, so the client runtime loads and pages hydrate (round 5). Registered as README C-15; every other `/_next/` path stays 404.
5. **The beacon script is at the end of the page content, not just before `</body>`** (measured above: React gives no way to emit content after the last boundary). Registered as README C-15.
6. **`runtime = 'edge'` is deprecated in Next 16.5.0** (build warning), and in self-hosting it means a `vm` sandbox inside the Node process.
7. **`output: 'standalone'` is used with a custom server**, which Next's custom-server guide says standalone does not trace. The image copies standalone's traced tree and adds the front server, the kernel (as a workspace link, because Node will not strip types under `node_modules`) and KafkaJS. Standalone's `server.js` is not run.
8. README C-09 now says `workerd serve` (pinned 1.20261202.1) in a pod. `wrangler dev` adds upstream headers that would change what button sees (T1).
9. **A hole failing before anything was flushed** got a 200 head first in rounds 2–4. Round 5 answers Chapter 1's 502 instead (above). No downstream fault reaches that branch on the current build, locally or through Envoy (round 5 cluster probe), so it is pinned by tests only.
10. Done since round 5: the cluster parity run with round 6's asset rules and `--static-dir` from the deployed image (final status above); resource, latency and 1,000-user load measurements (README §9 and §9.1, taken on the `b781bcd` deployment). Latency was not re-taken after round 5 because the CSV path does not pass portal-next and nothing on it changed. Not run in Chapter 2: the 5,000- and 200,001-user steps.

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
