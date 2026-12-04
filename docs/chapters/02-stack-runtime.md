# PDR-002 — Chapter 2: Stack & Runtime

> Post-Delivery Review. *Why not just use Next.js?*

| Document control | |
|---|---|
| Document ID | `SAB-PDR-002` |
| Chapter | 2 — Stack & Runtime |
| Sponsoring stakeholder | S-02 (Stack & runtime) |
| Status | Delivered |
| Review rounds | 6 reviews over 5 implementation rounds and 2 review-fix passes (FAIL, PASS, PASS, PASS, PASS, PASS) |
| Parity | 190 cases, 54 statements byte-exact, counter delta exact; 76 pages by figures and visible text; 9 client assets byte-exact |
| Supersedes | One Node portal |

---

## 1. Mandate

S-02 questioned the choice of plain Next.js, predicted that every choice would be obsolete within weeks, and specified the answer anyway: streaming SSR, partial prerendering and the edge runtime. Node is fine; Bun is recommended; Cloudflare Workers are what they actually use.

Chapter 2 accepts all of it (P-1) on top of Chapter 1's mesh, and again changes no figure, statement byte or press (P-3, P-5).

## 2. What was delivered

Chapter 1's `portal` is gone. Three workloads replace or join it; every other service is unchanged.

| Workload | Runtime | Serves |
|---|---|---|
| portal-next | Next.js 16.5.0 App Router on Node 24, partial prerendering and streaming SSR, behind a Node front server | The HTML pages |
| api-edge | A second Next.js app; every route handler on `runtime = 'edge'` | The FR-5 JSON API |
| button-worker | A Worker under `workerd serve` 1.20261202.1 | Statement downloads, forwarded to `button` |

Bun installs the packages and runs the scripts (`bun install`, `bun.lock`, `bun run`). The services and the tests still run on Node (`node --test`). The code both Next.js apps share moved into the kernel. Money is still `BigInt`. The full design is in the [architecture record](../architecture/chapter-2.md).

## 3. How it was verified

- **Defaults first.** Before any feature was built, an empty Next.js app, a Worker and Bun were measured against Chapter 0 with raw requests. Chapter 1 had found its platform defaults only after deployment.
- `tools/parity.ts` keeps all 190 Chapter 1 cases: 54 statements byte for byte, 110 JSON endpoints value for value, every raw HTTP case with its expected status and press delta. Streamed pages are not byte-stable, so 73 baseline pages and three aliases are compared by their figures and by every visible word in order, after React's reveals are applied. Parity also checks the exact header names per response class, that every streamed page is complete, and the client assets.
- The final commit (`4772343`) was deployed (`up.sh` EXIT=0) and passed parity on the cluster: 190 cases, counter +22, EXIT=0, with the client assets checked against the files in the deployed image.
- A fault probe through Envoy and a browser check through the ingress (§4.3).
- Six independent reviews, each by a reviewer that had not seen the previous ones.

## 4. Findings

### 4.1 Found before any feature was built

| Default (Next.js 16.5.0, workerd, Bun 1.3.5) | Consequence |
|---|---|
| Partial prerendering (`cacheComponents`) refuses any route `runtime` setting in the same app: a build error | The edge runtime needs a second Next.js app |
| Dot segments, `//` and trailing slashes are normalised before Next's `proxy` hook sees the path; `[mid]` matches `m001` | Chapter 0's raw allow-list cannot live inside Next |
| `notFound()` inside a Suspense boundary streams a **200** | Every 404 has to be decided before streaming starts |
| Two Suspense boundaries resolved in a different order give different bytes for the same page | HTML can no longer be compared byte for byte |
| `X-Powered-By`, `Vary`, `x-nextjs-*`, `Cache-Control`, `ETag`, `Connection: keep-alive`, chunked API responses, `application/json` without a charset | Response headers have to be pinned |
| `bun test` passed only 7 of 23 on the existing suite (16 failed, 10 errors) | Bun runs the scripts; `node --test` runs the tests |
| `wrangler dev` adds `CF-Worker` and `Accept-Encoding` upstream; `workerd serve` does not | The cluster runs `workerd serve` (C-09) |
| A slim image without CA certificates kills workerd at start | The Worker image pins its CA bundle |

### 4.2 Review rounds

Codex, Chapter 1's implementer, was unavailable for this chapter, so implementation was delegated to Claude Opus subagents. Each review was done by a fresh one.

| Round | Verdict | Principal finding |
|---|---|---|
| 1 | FAIL | To accept chunked pages, the parity parser had started accepting chunked and close-delimited bodies for **every** response. CSV framing was no longer checked anywhere, just where the new Worker hop could change it. A page whose figures failed after the head reached an HTTP/1.0 client as a clean 200. The new compromises were described but not registered. |
| 2 | PASS | A page truncated after the head still passed parity, because end of stream counted as complete. And a hole that failed before Next had flushed anything now sent a 200 head: Chapter 1's 502 had become unreachable. |
| 3 | PASS | An explicit `exit` on a timeout in `up.sh` skipped the cleanup trap and left behind the temporary policy that lets the ingress call `button` directly. The visible-text check could be fooled by `aria-hidden`, a class containing "hidden", and text after `</body>`. |
| 4 | PASS | A closed terminal (SIGHUP) still left the policy behind. Visible text could still hide before `<body>` and behind comments. **The loop stopped here**; the last two shapes are recorded as known limits. |
| 5 | PASS | After **the project owner's decision ("register C-15, fix the rest")**: a hole failing before the head answers 502 again, and the client assets are served so pages hydrate. Remaining: after that 502, a later `statusCode = 200` from Next would publish page-view events; the asset checks covered less than C-15 claimed. |
| 6 | PASS | Re-review of the round 5 fixes. Three LOW findings, fixed without a further review: parity did not assert that the fetched assets were the whole build, its usage text pointed at a directory that cannot match, and the real-Next test could hang the suite on a setup failure. |

### 4.3 Found while deploying and measuring

- **Through Envoy, a page whose figures fail is a 200.** With settlement's summary and daily reads aborted by Istio fault injection, 50 of 50 requests on each HTTP version came back as a truncated 200 (no terminating chunk on HTTP/1.1; a clean close on HTTP/1.0), never a 502. A single probe on the same fault recorded 1,918 bytes of page: the prerendered shell and nothing after it.
- **The first fault injection took the whole portal down.** Its routes named destination port 8080, and a VirtualService without a port match applies to every port of its host. The front server's readiness checks on settlement's probe port went to the data port instead, and every page answered 503 until the port was removed. The figures above are from the second attempt.
- **Hydration through the ingress.** Playwright loaded three pages: all hydrated on Next 16.5.0, the console stayed empty, and the hover beacon fired once per hover and got 204.
- **The load script waited about 15 minutes for a Job that finished in 113 s.** `kubectl wait` with two `--for` conditions (complete, failed) requires both, which a Job never reaches, so it waited out the full 900 s timeout. The results were unaffected. The script is unchanged since Chapter 1.

## 5. Analysis

### 5.1 Streaming has no Content-Length

Chapter 0 sends every response with `Content-Length`, and Chapter 1 kept it. A streamed page cannot know its length when the first byte leaves, so S-02 and S-07 cannot both be satisfied literally; that is C-15. The cost is not the framing itself. Once the 200 head has left, a failure further down can no longer change the status. Chapter 1 answered 502; Chapter 2 answers a 200 that stops early. An HTTP/1.1 client can notice that the terminating chunk never arrived. An HTTP/1.0 client gets a clean close and a complete-looking response: Chapter 0's own protocol is the one that cannot tell.

Parity had to learn the same thing. Status and figures were no longer enough; a page now passes only if its stream ended properly and the page itself ends with `</html>`.

### 5.2 Partial prerendering and the edge runtime do not fit in one app

S-02 asked for both. Next.js 16.5.0 refuses a route's `runtime` setting in any app that uses partial prerendering. Under P-2 that would have been a compromise; instead it resolved into acceptance, as in Chapter 1: a second Next.js app, `api-edge`, with its own image, identity, policies and front server.

What "edge" turned out to mean: self-hosted, there is no edge. The handlers run in a `vm` sandbox inside the same Node process, behind the same Node front server, and `next build` warns that the edge runtime is deprecated. S-02 said every choice would be obsolete within weeks. This one shipped obsolete.

### 5.3 Defaults are still opinions

Chapter 1 concluded that the mesh arrived with its own stakeholders. So does Next.js. This time the defaults were measured before the features (§4.1), and the reviews mostly found gaps in the verification instead: a parser too lenient, a truncated page that passed, a hidden word, a policy left behind.

The pattern did not change. Next normalises paths before its own hooks see them, so the contract shim had to move in front of Next: a front server reading the raw request target, in the same place as Chapter 1's Wasm guard sat in front of Envoy's codec. Each new layer needs a gate placed before it.

### 5.4 The 502 no failure can reach

Round 5 restored Chapter 1's 502 for a hole that fails before the head is committed. On this build, no real failure can reach that branch. With partial prerendering, Next flushes the head and the prerendered shell before any hole reads a downstream: measured locally, the flush came 1.5 ms after Next was called and the first settlement read 6 ms after. Locally, 200 probes per HTTP version with the summary or the counter read failing all got the truncated 200; through Envoy, 100 out of 100 did. The 502 is reached only by calling `abort()` before Next runs, which the tests do, against a fake render and against the real build.

So the chapter holds Chapter 1's behaviour exactly where it cannot happen, and registers the behaviour that does happen. The branch is kept because a later Next that commits its head without flushing it would reach it.

## 6. What if we have 200,001 users?

Only the 1,000-user step inside the cluster was repeated.

| Users | Load from | Failed | Presses received / counted | Throughput, p50 / p95 |
|---|---|---|---|---|
| 1,000 | cluster, Chapter 1 | 52.7% | 5,516 / 5,516 | 157 req/s, 4.5 s / 10.1 s |
| 1,000 | cluster, Chapter 2 | 52.2% | 4,907 / 4,907 | 137 req/s, 5.2 s / 10.9 s |

The ingress gateway is unchanged, still the same single pod with a fifth of a CPU, and about the same share of requests failed. Throughput fell by 13% and latency rose; this step does not show where the time went. No pod restarted, and the press contract held exactly. Chapter 1's stage definitions were not recorded, so the comparison assumes the same shape (30 s ramp to 1,000 users, 60 s hold, 10 s ramp down).

## 7. Cascade observations

| Accepted | Forced, without being asked for |
|---|---|
| Partial prerendering **and** the edge runtime | A second Next.js app, with its own image, identity, policies and front server |
| Next.js defaults | A front server that judges the raw request target before Next normalises it, and response headers pinned per route class |
| Streaming SSR | C-15: chunked or close-delimited pages, a truncated 200 instead of 502; parity by figures and visible text instead of bytes; page completeness checks |
| Hydration | `/_next/static` back in the contract, as an exact allow-list of the files the build wrote |
| Workers in front of the button | Another HTTP hop and runtime between the button and the client; a ServiceAccount, an AuthorizationPolicy that admits only the Worker, a retry pin, and a rollout that needs a temporary policy and the traps that remove it on every exit |
| Bun | A lockfile that now also pins the workerd binary by integrity. The test runner is still Node's |

None of the projected edges was observed. Five unprojected ones were added to the cascade (README §7).

## 8. Measurements

| Metric | Chapter 0 | Chapter 1 | Chapter 2 |
|---|---|---|---|
| Time until the button worked | 2 min 24 s | 51 min 29 s | 1 h 21 min 51 s |
| Lines of code | 724 | 2,337 + 1,176 test lines | 3,622 + 2,082 test lines |
| Languages | 1 | 3 + Perl for data | 3 + Perl for data |
| Dependencies | 0 | 2 direct / 22 npm; 22 container images | 5 direct / 98 npm; 24 container images |
| Build time (cold / warm) | 0.48 s / 0.24 s | 72.1 s / 5.8 s | 513.8 s / 3.6 s |
| Memory | 13 MB | 2.9 GiB | 3.89 GiB (`docker stats`) / 2.89 GiB (anon) |
| Button → CSV latency (p50 / p95) | 0.33 ms / 0.41 ms | 3.62 ms / 4.78 ms | 4.54 ms / 5.94 ms |
| Processes / containers | 1 / 0 | 21 pods / 29 containers | 23 pods / 33 containers |
| Configuration lines (YAML) | 1 (0) | 1,015 (1,015) | 1,252 (1,187) |
| Independent review rounds | 7 | 6 | 6 |

Methods are in the README §9 footnotes. Chapter 1's memory figure was published without its method, so Chapter 2 records two readings and does not compare them with it. The image count follows one stated method for both chapters. Build, memory, latency and load were measured on the `b781bcd` deployment. After it, nothing on the CSV path changed, and the build gained three Dockerfile lines that were not re-timed.

## 9. Disposition

Chapter 2 is delivered. Its front server, header pinning, figure-and-text parity and C-15 carry forward. Chapter 3, Maintenance (S-03, S-04), adds an authentication package of unspecified provenance, a design system, WebGPU charts, documentation and a lint against `useEffect`. It will be held to the same 190 cases and the same page sweep.
