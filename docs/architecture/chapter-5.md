# Chapter 5 — Rust (S-06)

S-06 asked for a rewrite in Rust before starting, Leptos, then Dioxus Native on the GPU, then Leptos again once nightly broke; its own framework and operating system are excluded and deferred (README §5, §10). Chapter 5 accepts the rest on top of Chapter 4: the six Node services and the kernel's server code are Rust, cross-built by Bazel from the macOS host into linux arm64 images; a new Rust service renders portal-next's three page holes with Leptos; the statement Worker is Rust on workers-rs, still under workerd; and a Dioxus Native desktop client draws the same dashboard from the public API. The figures do not change: parity passes the same 256 cases with the same 22 presses.

**Status, 2026-12-09.**

- Implementation, in six steps on `feat/chapter-5-rust` from Chapter 4's merge (`2b9bb18`), each followed by an independent review whose findings the next step fixed: the kernel (`9d97b4f`–`7ecca6a`), the six services (to `29d8726`), the Leptos holes (to `331c7f9`), the Worker (to `9fa81f3`), the desktop client (to `2f4d487`), and the review fixes and final gates (to `75baaa4`, then `5cc7cb2`). Reviews: FAIL (0 blocker / 1 major / 12 minor), PASS (6 minor), FAIL (2 major / 2 minor), FAIL (1 major / 3 minor), PASS (5 minor), PASS (4 minor / 5 nit). Details in [PDR-005 §5.2](../chapters/05-rust.md#52-review-rounds).
- Measured at `5cc7cb2`. The measurement's closing parity run failed on a defect in hierarchy's Neo4j connection pool ([PDR-005 §5.4](../chapters/05-rust.md#54-defects-found-after-the-gates)), fixed in `038dcda` and `6707a41` (reviews: PASS with 2 minor; then FAIL, 1 major, on the load script alone; then PASS with 3 minor on the load script's fix, twice; then FAIL, 1 major, on its third fix; then PASS with 3 minor, all wording, on the later fixes and the chapter's documents together). The load script's wait was fixed in `7923c4f` and `78bfc96`, its handling of failed reads in `223ccad`, the three reviews' findings in `73f30e7`, `2f6b1c1` and `baf4058`, and the last review's wording in `b4c5f4d`; `223ccad`, `73f30e7`, `baf4058` and `b4c5f4d` change only `tools/load/in-cluster.sh`, and `2f6b1c1` also a comment in `infra/up.sh`. The on-screen check of the desktop client found its period links run together; `4ffe914` parted them but raised them off the line, and `88bb9b6` fixed both ([PDR-005 §5.4](../chapters/05-rust.md#54-defects-found-after-the-gates)).
- At `78bfc96`: `bazel test //...` 48 test targets passed; `infra/up.sh` EXIT=0 (83 s over the running cluster); parity **256 cases, counter +22**, EXIT=0. `tools/determinism.sh` last ran at `7923c4f`: 13 / 13 in one run (run 1 against runs 2 and 3), only the hierarchy image changed; `6707a41` then changed that image by 31 bytes, and determinism was not run again. Earlier, at `75baaa4`: determinism 13 / 13 in one run, `tools/desktop-check.ts` ① and ② EXIT=0, the fault probe EXIT=0.

Binding decisions: planning §9, the 2026-12-08 and 2026-12-09 Chapter 5 rows (D1–D9 "as recommended", the three workspaces, the zero-transaction period, the rule 6 exception (recorded as open, not decided), the Neo4j connection fix and the deployment-order transition). Measured defaults: the Chapter 5 defaults spike recorded in the project's working notes.

## Workspace

| File | Holds |
|---|---|
| `rust/Cargo.toml`, `rust/Cargo.lock` | The server workspace: `kernel` (crate `acme-kernel`), `ingest`, `hierarchy`, `settlement`, `button`, `counter`, `interactions`, `portal-leptos` and `probe` (a binary with the services' native code, for `tools/rust-determinism.sh`). Edition 2021, `rust-version = "1.96"`, every dependency pinned to an exact version (`=x.y.z`). 12 direct dependencies, 274 locked crates |
| `rust/button-worker/Cargo.toml`, `Cargo.lock` | The Worker, a workspace of its own: `cdylib` for wasm32, worker 0.9.0, wasm-bindgen 0.2.130, web-sys. 3 direct, 81 locked |
| `rust/button-worker/wasm-bindgen-cli/` | The wasm-bindgen 0.2.130 command line tool, built by crate_universe for the toolchain the root registers. 1 direct, 187 locked |
| `desktop/Cargo.toml`, `Cargo.lock` | The desktop workspace: `dashboard` (package `acme-desktop`). Dioxus Native 0.7.10, rfd 0.18, reqwest, tokio. 10 direct, 571 locked |
| `MODULE.bazel` | Chapter 4's seven modules plus hermetic_cc_toolchain 4.3.0, rules_cc 0.2.17, librdkafka (2.15.0.bcr.1 build files over 2.16.0's sources, `archive_override`), rules_rust_wasm_bindgen 0.75.0 and rules_python 1.7.0: 12 direct, 33 transitive. Rust 1.96.0 for the host, `aarch64-unknown-linux-gnu` and `wasm32-unknown-unknown`; four crate_universe hubs (`crates`, `worker_crates`, `wasm_bindgen_cli`, `crates_desktop`) with their annotations. Bun is no longer fetched |
| `MODULE.bazel.lock` | 15,413 lines (Chapter 4: 715), nearly all crate_universe's generated repositories; 268 registry hashes |
| `.bazelrc` | Chapter 4's settings plus `--macos_minimum_os=11.0`, so macOS binaries do not take the build host's version as their minimum |
| `third_party/librdkafka/` | Five patches: the registry module's overlay and four source patches |
| `testdata/contract/` | The golden files both kernels are checked against ([The contract](#the-contract)) |

`rust/Cargo.toml` states that `cargo build` and `cargo test` work there for development; Bazel builds and tests from the same manifests and lockfiles (D5). Changing a `Cargo.toml` makes crate_universe re-resolve its workspace, which took about 160–229 s in measurement before any compile.

## Build graph

```mermaid
flowchart LR
  RLOCK[rust/Cargo.lock] --> CRATES["@crates"]
  WLOCK[rust/button-worker/Cargo.lock] --> WCRATES["@worker_crates"]
  CLILOCK[wasm-bindgen-cli/Cargo.lock] --> CLI["@wasm_bindgen_cli"]
  DLOCK[desktop/Cargo.lock] --> DCRATES["@crates_desktop"]
  RDK["@librdkafka (zig, C)"] --> STATIC["//third_party/librdkafka:static"]
  STATIC --> CRATES
  ZIG["@zig_sdk: linux_arm64_gnu.2.28"] -. "C toolchain" .-> RDK
  CRATES --> SVC["rust_image_binary: six services, portal-leptos"]
  SVC -- "linux_arm64_release" --> SVCIMG["//rust/<name>:image (7)"]
  WCRATES --> WASM[":button_worker (wasm32)"]
  CLI --> BG[":wasm_bindgen_toolchain"]
  WASM --> BIND[":bindgen_release"] --> DIST[":dist"]
  BG --> BIND
  DIST --> WIMG["//rust/button-worker:image"]
  DCRATES --> DESK["//desktop/dashboard (macOS arm64)"]
  PY["@python_3_11"] -. "stylo build script" .-> DESK
  TSK[TypeScript kernel] -- "tools/contract-golden.ts" --> GOLD[testdata/contract]
  REACT[React design system] -- "tools/markup-golden.ts" --> GOLD
  GOLD --> TESTS["//tools:contract_test, //rust/kernel:contract_test, //rust/portal-leptos:unit_test"]
  SVCIMG & WIMG & NEXTIMG["portal-next, api-edge :image"] --> IMAGES["//:images (10)"]
```

| Target | What it is |
|---|---|
| `//rust/kernel:acme_kernel`, `:unit_test`, `:baseline_test`, `:contract_test` | The kernel crate; its tests in the source files; its figures against Chapter 0's 54 statements; its decoding, serialisation and error mapping against `testdata/contract` |
| `//rust/<service>:<service>`, `:unit_test`, `:image`, `:image_load` | Each service's binary (`rust_image_binary`), its tests, its image (`rust_service_image`) and Docker loader |
| `//rust/button-worker:button_worker_wasm`, `:dist`, `:image`, `:versions_test` | The Worker's Wasm as rustc writes it (gated on its own by the determinism check), what workerd serves, the image, and a test that the crate's and the tool's wasm-bindgen versions agree |
| `//tools:button_worker_test` | The Worker under workerd, against a fake button: the TypeScript Worker's cases |
| `//desktop/dashboard:dashboard`, `:unit_test` | The desktop client (macOS arm64 only) and its tests, among them the fee rate over all 54 seeded periods |
| `//tools:contract_test` | The golden files against the TypeScript kernel, and the markup fixtures against the React components |
| `//rust/probe:acme_probe_linux_arm64` | What `tools/rust-determinism.sh` builds twice |
| `//third_party/librdkafka:static` | librdkafka's static archives with their dependencies (lz4, zlib, zstd) gathered in one directory (`static_libs_dir`, which refuses two archives of one name) |

## Cross-building Rust

The images are linux arm64 and the build host is macOS arm64 (Chapter 4). rustc cross-compiles Rust by itself, but every crate with C in it (librdkafka through rdkafka-sys, ring through neo4rs) and the final link need a C toolchain for the target:

- **zig 0.15.2** through hermetic_cc_toolchain 4.3.0, registered by the root (`@zig_sdk//toolchain:linux_arm64_gnu.2.28`): glibc 2.28 as the floor, below the 2.36 of the images' `debian:bookworm-slim`. zig keeps caches outside Bazel (`~/.cache/zig`, `/var/tmp/zig-cache`), which `bazel clean --expunge` does not empty.
- **librdkafka** is built by Bazel from its registry module (a native `cc_library`, so zig compiles it), with 2.16.0's sources because rdkafka-sys 4.11's bindings are 2.16's. rdkafka-sys's own build script is turned off: it runs mklove, which rejects zig's compiler on its `--version` check and silently falls back to the host's Apple clang. The crate links `-Lnative=$(execpath //third_party/librdkafka:static)` with `-lstatic=rdkafka`, `lz4_hc`, `lz4`, `z` and `zstd`, bundling the archives into its rlib; linking them as `deps` failed, because rules_rust asks for each archive dynamically first, which the zig driver cannot satisfy. TLS and HTTP are off in the library.
- **Release builds for the images** go through a transition (`linux_arm64_release`: `-c opt`, `//platforms:linux_arm64`), and the binaries are linked with `-Cstrip=symbols` (`IMAGE_RUSTC_FLAGS`, `tools/rust.bzl`). Unstripped, they were not deterministic: zig records the sandbox directory in each C object's debug information, and its start files and libunwind come from its cache.

## The kernel and the services

`acme-kernel` is a port of the TypeScript kernel's server code: events and their decoding, figures, the statement CSV, JSON, validation, time, the HTTP server and the Kafka client. Its comments name the TypeScript or Node behaviour each part matches. What JavaScript defines, Rust reproduces: `trim` keeps U+0085, `JSON.parse` accepts lone surrogate escapes, deep nesting and huge numbers, strings compare by UTF-16 code unit, object members keep insertion order (`serde_json`'s `preserve_order`). Money is `i64` with checked arithmetic, where TypeScript used `BigInt`.

**HTTP** is hyper 1.13 with Node's behaviour put back where it differed: `Connection: close` on every response and one request per connection, title-case header names, an explicit `Content-Length` (hyper drops it on 204), Node's bare 408 for a late request and bare 431 for an oversized head written on the socket, the head counted against `maxHeaderSize` as it arrives, and timeouts from the request's first byte. Two differences hyper does not let a server change are documented in `rust/kernel/src/http.rs`: an HTTP/1.0 request gets an `HTTP/1.0` status line, and a raw `<`, `>` or backtick in the target gets hyper's bare 400. Also there: more than 2,000 header lines are refused (Node dropped the extras), a head over twice the limit in raw bytes gets hyper's 431, and a second SIGTERM during shutdown is ignored (the 20 s deadline still bounds it). Neither the portal nor parity sends any of these.

**Kafka** is rdkafka 0.40, each KafkaJS option mapped to its librdkafka setting: the idempotent producer with `acks=all` and one request in flight per connection, topic creation with configuration, `alterConfigs`, and consumer groups; a projection joins a fresh group each time it restarts its consumer, because a librdkafka consumer cannot be restarted (nothing reads committed offsets). portal-next, still TypeScript, publishes its page beacons with KafkaJS as before. librdkafka's fatal producer state, which KafkaJS did not have, makes the service exit 1 on the next failed send. A consumer stays in its group while hierarchy retries one event for minutes (librdkafka's maximum poll interval). ingest resends only the messages whose delivery failed.

**Neo4j** is neo4rs 0.8.0 over Bolt; **Dgraph** is its HTTP API, as it was for the TypeScript service. hierarchy's Neo4j client is a pool of five neo4rs clients of one connection each (`rust/hierarchy/src/graphs.rs`): an operation borrows a client and returns it only once its query was read to the end, and discards it otherwise. Each whole operation is bounded by 10 s, neo4j-driver's connection timeout, because neo4rs has none. The pool replaced neo4rs's own after measurement found that a query's dropped future returned its connection with the answer unread ([PDR-005 §5.4](../chapters/05-rust.md#54-defects-found-after-the-gates)).

| Service | Rust crate | Image |
|---|---|---|
| ingest | `rust/ingest` | binary, plus the seeded input data in a layer of its own |
| hierarchy | `rust/hierarchy` | binary |
| settlement | `rust/settlement` | binary |
| button | `rust/button` | binary |
| counter | `rust/counter` | binary |
| interactions | `rust/interactions` | binary |
| portal-leptos (new) | `rust/portal-leptos` | binary |

Each binary is stripped, carries its native libraries (librdkafka and its compression libraries, ring) inside it, and is run as user 65532:65532 on `debian:bookworm-slim`, with ports 8080 (data) and 8081 (probes) as before. The services log with `println!` to stdout, S-03's `console.log` rule read in Rust; only the desktop client writes to stderr.

## The Leptos holes

portal-next (still Next.js, partial prerendering and streaming, S-02) used to render its three Suspense holes with the React design system. From Chapter 5 each hole asks `portal-leptos` for its HTML:

```
GET /internal/m/{merchant_id}/{period}/{summary|daily|counter}  →  {"html": "...", ...}
```

`portal-leptos` reads settlement (summary and daily) and counter, renders the design system's `DataTable` and `Counter` as portal-next composed them, with Leptos 0.8.23's server rendering (`ssr` only, no `hydrate`: no Leptos code reaches the browser), and answers JSON; the daily hole's answer also carries the payouts the WebGPU chart draws. Two differences from React are closed in `rust/portal-leptos/src/markup.rs`: Leptos's hydration markers (`<!>`) are removed, and text is escaped as react-dom escapes it (`& < > " '`). portal-next inserts each fragment with `<div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: html }} />`: React ignores raw HTML on a Fragment, and `display: contents` keeps the wrapper out of the layout.

Only portal-next may call `portal-leptos` (AuthorizationPolicy `portal-leptos-callers`); counter's data port is now open to `portal-leptos` and api-edge, and portal-next keeps only its probe port. A period page waits for `portal-leptos`'s readiness as for its other dependencies, so with no ready pod it answers 503 before rendering.

C-15 holds through the new hop (`tools/fault-probe.ts`): settlement or counter failing for `portal-leptos`, or `portal-leptos` failing or answering after portal-next's 10 s, ends a page as a truncated 200 (`--expect truncated`); `portal-leptos` not ready gives 503 (`--expect 503`).

## The contract

`tools/contract-golden.ts` writes `testdata/contract/` from the TypeScript kernel: every event as its producer publishes it and as `decodeEvent` reads it, the figures and statement for each case, the HTTP error mapping, the Kafka topic settings and keys, and inputs both kernels must reject. Events the Rust services now produce stay as the literals the TypeScript producers published; each Rust producer's tests pin the same bytes and keys. `//tools:contract_test` checks the files against the TypeScript kernel and `//rust/kernel:contract_test` against the Rust one, so the two cannot drift.

`testdata/contract/markup.json` is the markup contract: `tools/markup-golden.ts` renders 20 fixtures with the real React components through `react-dom/server`, as portal-next composed them before Chapter 5, and `//rust/portal-leptos:unit_test` renders the same fixtures and compares bytes. A class name or markup change on either side fails one of the two tests until both renderers agree. portal-next's `next-render` test serves these fragments in place of `portal-leptos`.

Regenerate with `node tools/contract-golden.ts` after a change to the TypeScript kernel, the design system's components or the fixtures, and commit the result with the change.

`tools/contract-golden.ts`, `tools/contract.test.ts` and `tools/markup-golden.ts` import the kernel and portal-next's `front.ts` by relative path. That is outside the workspace convention (CONTRIBUTING §3) and kept as an open exception on the recommended option; see [PDR-005 §7](../chapters/05-rust.md#7-open-items).

## The Worker

`rust/button-worker` is the statement Worker of Chapter 2 in Rust, on workers-rs 0.9.0, compiled for `wasm32-unknown-unknown` and run by the same workerd (C-09). It handles JavaScript's `Request` and `Response` objects through web-sys, so workerd sees the calls the TypeScript Worker made; the URL is parsed by `new URL()`, workerd's own parser, because the url crate rejected IDNA-invalid hosts the TypeScript Worker forwarded (review of the Worker step). An error it returns reaches workerd, which answers its own 500, as for an exception in the TypeScript Worker; a panic aborts the instance and the shim starts a new one on the next request.

- The build is not worker-build: rules_rust compiles the Wasm, and wasm-bindgen 0.2.130, built by crate_universe from `rust/button-worker/wasm-bindgen-cli/Cargo.lock`, writes the glue (`--target module`). rules_rust_wasm_bindgen 0.75.0's own toolchain is 0.2.121, which refuses a 0.2.130 module, so the root registers `//rust/button-worker:wasm_bindgen_toolchain` before the module's default.
- `js/shim.js` and `js/probes.js` are the hand-written entry points `config.capnp` names; they are under the lint gate (`console.log` only).
- `config.capnp` grew from 27 to 43 lines to embed the glue, the Wasm and its snippets.
- `//tools:button_worker_test` runs the TypeScript Worker's cases against it under workerd: 36 cases byte for byte, before the TypeScript Worker, its Bun bundle and Bazel's Bun download were deleted. The test fails under Bazel if workerd or the bundle is missing; outside Bazel it skips.

## The desktop client

`desktop/dashboard` is the dashboard as a native macOS arm64 app, drawn by Dioxus Native 0.7.10: Blitz lays out the same HTML and the design system's own style sheets (`services/design-system/styles/*.css`, compiled in) with Stylo and Taffy and paints with Vello on wgpu. One rule is the client's own, after them: `nav a::after { content: ""; display: inline-block; width: .8em; }`, an empty box after each period link where its margin should be, because Blitz 0.2.4 ignores an inline element's margin; making the links inline-blocks instead raised them off the line, as Blitz sets an inline-block on it by its bottom. It reads only the public FR-5 API at the portal's ingress (`ACME_DESKTOP_BASE_URL`, default `http://127.0.0.1:8098`), and shows the same screens as the web portal: the index, each merchant's periods and each period's summary, daily table and press counter.

```
dashboard [PATH]                          a window at PATH (default /)
dashboard --dump-html PATH [--press]      the screen at PATH as HTML, no window; --press presses its button first
```

- **The button** opens a save dialog (rfd 0.18, a sheet on the window) and requests the statement only for a chosen path, so a cancelled dialog is no press. The file is written to `.acme-statement.<pid>-<n>.part` in the chosen directory, created before the request (an unwritable directory fails there, with no request), then fsynced and renamed over the target. The outcome is kept per merchant and period and shown on that screen until a new press starts there.
- **The test seam**, the only one: in `--dump-html PATH --press` mode, `ACME_DESKTOP_SAVE_PATH` answers the dialog (an absolute path saves there, empty cancels, unset is refused with exit 2, a relative path is an error). The window never reads it.
- **The fee rate.** The period screen shows the merchant's fee rate, which the public API does not expose. The client derives it from the period's summary: with amount A, fee F and N transactions, the rate in basis points lies in `[10000·F/A, (10000·F + 9999·N)/A]` (each transaction's fee is a floor), computed in `i128`, and is shown only when exactly one integer lies there. With no amount it says the rate is not derivable. All 54 seeded periods give exactly one.
- **The headless dump** resolves the document with Stylo and Taffy and serializes it with its own serializer (`html.rs`), dropping every Dioxus event listener attribute by the event names dioxus-html lists, so parity's extractor reads it as it reads a web page.
- **Under Bazel**: `vello_shaders`'s build script reads its sources through `UNSTABLE_BAZEL_VELLO_SHADERS_CRATE_MANIFEST_PATH`, and `stylo`'s runs rules_python's CPython 3.11 (`@@//desktop:python3`) instead of the host's `python3`. 0.7.10 compiles only with its `hot-reload` feature, which in the default `fastbuild` mode links a development-server client that connects to `DIOXUS_DEVSERVER_IP`/`PORT` if set; `-c opt` compiles it out, so the app is built with `-c opt` (22,976,384 bytes; fastbuild 73,597,736). The tests and `tools/desktop-check.ts` work with either build.

`tools/desktop-check.ts --binary <dashboard>` checks the client against Chapter 0: ① every one of the 73 baseline pages, dumped headless, gives the same `pageFigures` as `baseline/out` (parity's extractor, unchanged); ② through the seam, one press per distributor saves the golden statement byte for byte and raises that merchant's counter by one, a cancel shows nothing and sends nothing, and the directory then holds exactly the saved statements. `--no-press` runs ① alone. ③, the real save dialog, was checked by hand on 2026-12-09, after the measurement, with a `fastbuild` binary wrapped in a local app bundle: on `/m/M001/2026-07.html` its "Download settlement statement (CSV)" button opened the real macOS save panel, proposing `acme-statement-M001-2026-07` in Documents (Finder hides the `.csv` extension by default); Cancel closed it, no file was written, and the counter read 33,805 (M001: 33,782) before and after.

## Image layers

| Image | Base | Layers above it |
|---|---|---|
| ingest, hierarchy, settlement, button, counter, interactions, portal-leptos | `debian:bookworm-slim` (`e67eeead…`, linux/arm64/v8; 28.1 MB) | the stripped binary in `/usr/local/bin` (0.87 MB for portal-leptos to 3.39 MB for hierarchy); ingest adds its input data (1.7 MB) |
| button-worker | `debian:bookworm-slim` | the Debian packages and system files, as in Chapter 4; workerd; the app: the Rust Worker's Wasm, glue and shims |
| portal-next, api-edge | `node:24.11.1-slim` | as in Chapter 4 |

The ten image archives total 490,408,960 bytes (Chapter 4's nine: 766,687,744). The Rust service images are 29.0–31.5 MB each, where the Node service images were 81–82 MB. There is no dependency layer to split off a Rust binary, so a change to any crate rebuilds that binary's one layer. A comment appended to a source file changes nothing, because the binary comes out the same; a comment that moves code to other lines changes the panic locations the binary records (31 bytes of the hierarchy image after the fix's four doc-comment lines). `infra/up.sh` still loads all ten images, whatever changed, into Docker and again into kind.

## Determinism

`tools/determinism.sh` now builds and compares 13 artifacts: the ten images, the Wasm guard and its manifest, and the Worker's Wasm as rustc writes it (`//rust/button-worker:button_worker_wasm`, so that a rustc difference is told from a wasm-bindgen one). It requires `//:images` to name ten images. 13 / 13 in one run (run 1 against runs 2 and 3) in the final gates at `75baaa4`, and in one at `7923c4f` after the hierarchy fix, which `6707a41` then changed by 31 bytes without a further run; Chapter 4's scope holds (one build machine and its Next key secret).

`tools/rust-determinism.sh [--clear-zig-caches] [work directory]` builds `//rust/probe:acme_probe_linux_arm64`, a binary with the services' native code (librdkafka, ring), twice in new, empty output bases and compares the binaries. `--clear-zig-caches` empties zig's caches outside Bazel before each build; they are shared with every zig build on the machine, so it is a flag, not the default.

The Next images' digests changed at the first Chapter 5 commit, as Chapter 4's design makes them: the Next build inputs include `MODULE.bazel`, which every toolchain and crate hub edit touches (`MODULE.bazel` says so in its Chapter 5 block). The hierarchy image's digest changed twice after measurement: with the fix, and again by 31 bytes when four lines of doc comment above a panic moved its recorded line numbers.

## Build host

Still **macOS arm64 only**, now also because the desktop client is a macOS app and its tests run on the host. The images remain linux arm64. Bazel no longer runs Bun (the Worker has no bundle); it runs the host's builds of shellcheck, workerd (in the Worker's test), zig's compiler driver, CPython 3.11 (in `stylo`'s build script) and every crate's build scripts and procedural macros. A cold build of `//:images` compiles server crates for linux arm64 (191) and for the host's build scripts and macros (130), 73 of them for both, and on this laptop drove the load average to 50–100, enough to time out the probes of the cluster running beside it.

## Deployment flow

`./infra/up.sh`, in Chapter 4's order, stopping on the first failure. What Chapter 5 changes:

1. Tool, host and baseline checks; the Bun-side gates; `bazel test //...` (48 test targets).
2. The cluster, Istio and Knative as before.
3. `bazel build //:images` and, for each of the **ten** labels of `//:images` (checked), a load into Docker as `acme/<name>:chapter-5` and an import into kind.
4. `24-transition-counter.yaml` before `25-authorization.yaml`: the narrowed authorization takes counter's data port from portal-next, and a portal-next pod of an earlier image still reads it, so a transition policy (`chapter-5-transition-counter`) keeps that access during the rollout. portal-next's strategy is `Recreate`. After its rollout the policy is deleted once no portal-next pod runs an image other than `acme/portal-next:chapter-5`. If `up.sh` fails or is interrupted, an exit trap removes the transition policies, but keeps counter's while such pods remain (or cannot be listed), and says that the next successful run deletes it. `35-transition.yaml` (Chapter 2's button transition) is applied after ingest, as before.
5. `40-services.yaml` with `portal-leptos`, its ServiceAccount and Service; the Knative revision `api-edge-r5`.
6. A final gate: no transition policy may remain. Istio's proxy check now expects `portal-leptos`'s proxy too.
7. `Chapter 5 ready: http://127.0.0.1:8098/`.

`tools/up-transition.test.ts` runs the marked blocks of `up.sh` (the guard, the policies, the transitions, the ingress switch and the final gate) with `kubectl` and `istioctl` stubbed by shell functions that log their calls, so their order and the trap's decisions are tested without a cluster.

## What changed in the images

- The six service images are Rust: `debian:bookworm-slim` and one binary (ingest also its seeded input data), user 65532:65532, where they were `node:24.11.1-slim` with the sources, `node_modules` and user `node`. The same ports and probes.
- `portal-leptos` is new.
- button-worker serves the Rust Worker's Wasm, glue and shims instead of `worker.js` and `probes.js`; its Debian packages, system files and workerd are Chapter 4's.
- portal-next and api-edge carry new build IDs and keys (their inputs include `MODULE.bazel`); portal-next's period page inserts `portal-leptos`'s fragments.
- api-edge's Knative revision is `api-edge-r5`. Revisions r1 to r4 remain and serve no traffic.

## Run and verify

README §11, Chapter 5, has the commands. In brief:

```sh
bazel test //...                                     # 48 test targets
tools/determinism.sh                                 # exit 0: 13 / 13 (heavy; not an up.sh gate)
tools/rust-determinism.sh --clear-zig-caches         # the Rust native code, twice (heavy)
./infra/up.sh                                        # ten images, tag chapter-5, api-edge-r5
node tools/parity.ts --base-url http://127.0.0.1:8098 --settlement-url http://127.0.0.1:18080 --downloads 3 --static-dir ./static
bazel build -c opt //desktop/dashboard
node tools/desktop-check.ts --binary bazel-bin/desktop/dashboard/dashboard   # presses: 4 per run
```

## Not satisfied literally / open items

1. **Own framework and operating system**: excluded and deferred (README §5, §10), not attempted.
2. **`tools/` imports the kernel and portal-next by relative path**, an open exception to the workspace convention, pending the project owner's decision.
3. **No formatter or linter gates the Rust code.** The server crates were formatted with rustfmt once (`a5a9bbc`); nothing keeps them so, and the desktop and Worker crates were not.
4. **The kubelet's own probe timeout was not reproduced** against the fixed hierarchy.
5. **zig's caches live outside Bazel**; only `--clear-zig-caches` empties them.
6. **Bazel fetches what nothing uses**: zig for a desktop-only build, a nightly rustfmt, and boringssl, curl, lz4, mbedtls, openssl and zstd modules through librdkafka's.
7. **A cold build starves the cluster beside it** on this laptop.
8. **The desktop client is macOS arm64 only and is not an app bundle**; `bazel run -c opt //desktop/dashboard` starts it.
9. **`up.sh` sends all ten images twice on every run** (490 MB), and revisions `api-edge-r1` to `api-edge-r4` remain.
