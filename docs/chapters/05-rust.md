# PDR-005 — Chapter 5: Rust

> Post-Delivery Review. *Rewrite in Rust before starting.*

| Document control | |
|---|---|
| Document ID | `SAB-PDR-005` |
| Chapter | 5 — Rust |
| Sponsoring stakeholder | S-06 (Rust) |
| Status | Delivered |
| Review rounds | 12 independent code reviews up to `b362cee`: one after each of six implementation steps (FAIL, PASS, FAIL, FAIL, PASS, PASS) and six after measurement, of the fix it made necessary, of the load script and of the desktop client (PASS, FAIL, PASS, PASS, FAIL, PASS). As in Chapter 4, reviews of these documents alone are not counted; the last one read the code and the documents together |
| Parity | 256 cases, counter +22, unchanged from Chapter 4, after each deployment of the chapter, the last at `78bfc96`; one run in between failed on a defect found after the gates (§5.4). The 11 client assets unchanged; the desktop client's 73 screens and 4 presses per run checked against Chapter 0 |
| Supersedes | Six Node services, a TypeScript Worker and its Bun bundle, and React's rendering of three page holes |

---

## 1. Mandate

S-06 recommended rewriting in Rust before starting; using Leptos; no, Dioxus Native, on the GPU; back to Leptos once nightly broke; then writing one's own framework and one's own operating system; and not looking at the benchmarks.

Chapter 5 accepts the rewrite, Leptos and Dioxus Native (P-1) on top of Chapter 4. The own framework was excluded and the operating system deferred to 2030 before the chapter began (README §5, §10). The dashboard does not change: no figure, statement byte or press changes (P-3, P-5). What changes is the language of everything that is not bound to JavaScript, and with it the build, the deployment order and the failure modes.

## 2. What was accepted

| Advice | Delivered as |
|---|---|
| Rewrite in Rust (S-06) | The six Node services (ingest, hierarchy, settlement, button, counter, interactions) and the kernel's server code are Rust crates in one Cargo workspace (`rust/`), cross-built by Bazel on the macOS arm64 host into linux arm64 images. The statement Worker is Rust on workers-rs 0.9.0, compiled to wasm32 and still run by workerd (C-09), in a workspace of its own (`rust/button-worker`). The two Next.js apps, the React design system and the tools stay TypeScript (D2) |
| Use Leptos; back to Leptos (S-06) | A new Rust service, `portal-leptos`, renders the HTML of portal-next's three Suspense holes (summary, daily table, counter) with Leptos 0.8.23 server rendering and no hydration. portal-next keeps partial prerendering and streaming (S-02) and inserts each fragment as it comes (D1). A markup contract pins the bytes against the React design system |
| Dioxus Native, on the GPU (S-06) | A desktop client of the same dashboard: Dioxus Native 0.7.10 (Blitz: Stylo, Taffy and Vello on wgpu) for macOS arm64, in a third workspace (`desktop/`). It reads the public FR-5 API, and its button opens a save dialog before it requests the statement (D6, C-04) |
| Nightly broke (S-06) | Stable releases only: Rust 1.96.0, Leptos 0.8.23, Dioxus 0.7.10, workers-rs 0.9.0 (D7). rules_rust still fetches a nightly rustfmt (286 MB) into Bazel's repository cache; the repository defines no rustfmt target |
| Do not look at the benchmarks (S-06) | No framework or library was chosen on benchmark figures, and none was run. §9 holds the programme's own measurements, taken as in every chapter |

The full design is in the [architecture record](../architecture/chapter-5.md).

## 3. Decisions and how they turned out

The decisions below were proposed in the chapter's kickoff plan and approved by the project owner on 2026-12-08, as recommended. Where the build or a review changed one, the change is stated.

| # | Decision | Outcome |
|---|---|---|
| D1 | Leptos inside Next: portal-next keeps the prerendered shell and streaming, and a Rust service renders the three holes' HTML with Leptos, without hydration. The alternatives were Leptos replacing portal-next (partial prerendering and Next's streaming lost, a new compromise against S-02) and two portals side by side (the requirements describe one portal) | As planned. Leptos writes hydration markers (`<!>`) and escapes fewer characters than React, so `portal-leptos` removes the markers and escapes text as react-dom does; 20 golden fragments rendered by the React components pin every byte. React cannot insert raw HTML without an element, so each fragment sits in a `<div style="display:contents">`. A period page now also waits for `portal-leptos` to be ready |
| D2 | Port everything not bound to JavaScript: the six services, the kernel's server code and the Worker. Keep Next, the design system and the tools in TypeScript. The alternative was settlement alone | As planned, in **three Cargo workspaces instead of the planned two**: the Worker's crates target wasm32 and must not unify features with the server's, so the Worker has its own (§6.2) |
| D3 | Kafka through rdkafka (librdkafka). The alternative, rskafka 0.6.0, has no idempotent producer, no topic configuration, no `alterConfigs` and no consumer groups | rdkafka 0.40 with librdkafka 2.16.0, built by Bazel from the module registry's 2.15.0.bcr.1 build files and five patches. rdkafka-sys's own build script (mklove) rejected the C toolchain and silently compiled for the host instead, so it is off. librdkafka has a fatal state KafkaJS did not; a send that finds it exits the service (§5.5) |
| D4 | Cross-build inside Bazel, macOS arm64 host to linux arm64, with a hermetic C toolchain; images on `debian:bookworm-slim`. The alternative, `cargo` in a Linux container outside Bazel, would have put the images outside the graph the determinism check covers | zig 0.15.2 through hermetic_cc_toolchain 4.3.0, glibc 2.28 as the floor (the base has 2.36). The first binaries were not deterministic: C debug information recorded sandbox paths, and zig's start files came from a cache outside Bazel. The image binaries are stripped (`-Cstrip=symbols`); determinism is **13 / 13**. The planned dependency layer did not materialise: each binary is one layer |
| D5 | `Cargo.toml` and `Cargo.lock` are authoritative and crate_universe reads them; golden files, not a schema registry, keep the TypeScript and Rust kernels in step | As planned. Four Cargo lockfiles (the three workspaces and the Worker's wasm-bindgen tool), 11,239 lines. `testdata/contract/` is generated from the TypeScript kernel and checked by both kernels' tests; `markup.json` is generated from the React design system and checked by `portal-leptos`'s |
| D6 | The desktop client on macOS arm64, reading only the public API. Its button opens a save dialog first; a cancelled dialog sends no request and so is no press. Verified by ① a headless DOM dump read with parity's own extractor, ② a test seam that answers the dialog, with the saved bytes and the counter checked, ③ the real dialog, once, on screen | ① 73 screens equal to Chapter 0; ② one press per distributor and a cancel followed by a press, each saved file equal to Chapter 0's statement and the counter +1 per press, the cancel 0; ③ see §4. The public API has no fee rate, which the period screen shows, so the client derives it (§6.5) |
| D7 | Stable releases only; no benchmarks | As planned. Dioxus Native 0.7.10 does not compile without its `hot-reload` feature; with Bazel's default compilation mode that links a development-server client, so the app is built with `-c opt`, where it is compiled out |
| D8 | Implementation by Claude Opus subagents and an independent reviewer after each step; the server and desktop tracks in parallel after the kernel | Not in parallel: the defaults spike, run as three parallel branches, took the host's free disk from 23 GiB to 7.0 GiB, so the steps ran one at a time. Twelve code reviews up to `b362cee` (§5.2) |
| D9 | Re-run the 1,000-user step, since the services on the users' path changed | Re-run: 150.1 req/s, 46.1% failed, every received statement counted (6,040 / 6,040). The limit was the mesh's sidecars, not the services (§6.4) |

## 4. How it was verified

- **Defaults first**, as in Chapters 2 to 4: before any port, a spike in three branches (server, web, desktop) measured the cross-build, the Kafka and Neo4j clients, Leptos's output against React's, workers-rs under workerd, and Dioxus Native under Bazel (§5.1).
- **Two kernels, one contract.** Golden files generated from the TypeScript kernel (events, figures, HTTP error mapping, Kafka topic settings, rejected inputs) are checked by a TypeScript test and a Rust test, and each producing service's tests pin its events' bytes and keys. The Rust kernel's figures are also checked against Chapter 0's 54 statements.
- **Mutation.** The kernel port's review mutated it eleven ways, and the tests caught nine. Review fixes were checked by reverting them or by a mutation, where a test could show them.
- **Determinism**: `tools/determinism.sh` now compares 13 artifacts (the ten images, the Wasm guard, its manifest and the Worker's Wasm) over three builds in empty output bases, run 1 against runs 2 and 3; `tools/rust-determinism.sh` builds a Rust binary with the services' native code twice, optionally clearing zig's caches outside Bazel. 13 / 13 from the Worker's step on, last in one run in the final gates (`75baaa4`) and one at `7923c4f`, after the post-measurement fix. `6707a41` then changed the hierarchy image again, by 31 bytes, and determinism was not run again.
- **Parity** after every deployment: **256 cases, counter +22**, EXIT=0. The final run, against a deployment of `78bfc96`, passed after the post-measurement fix (§5.4); the run at the end of measurement, before it, did not.
- **The Worker** was compared with the TypeScript Worker on 36 cases under workerd, byte for byte.
- **The fault probe** (`tools/fault-probe.ts --expect`) checked that each failing hop of a period page still ends as C-15 says.
- **The desktop client**: `tools/desktop-check.ts` runs checks ① and ② of D6 against the deployed stack. Check ③ was done by hand on 2026-12-09, after the measurement, with a `fastbuild` binary wrapped in a local app bundle: on `/m/M001/2026-07.html` its "Download settlement statement (CSV)" button opened the real macOS save panel, proposing `acme-statement-M001-2026-07` in Documents (Finder hides the `.csv` extension by default); Cancel closed it, no file was written, and the counter read 33,805 (M001: 33,782) before and after. The same screen showed the period links run together (§5.4).
- Twelve independent code reviews up to `b362cee`, each by a fresh reviewer that had not written the code, given the previous step's findings to verify.

## 5. Findings

### 5.1 Found before any port was written

| Default | Consequence |
|---|---|
| hermetic_cc_toolchain (zig) cross-compiles Rust and C from the macOS host to `aarch64-unknown-linux-gnu`, and the binaries run on the pinned Debian base. rules_rust does not tell gnu from musl by constraint | D4 with zig, gnu, glibc 2.28. The module registers its toolchains only as a development dependency, so the root registers the one it uses |
| Two builds in empty output bases gave different binaries wherever C was compiled: zig wrote the sandbox directory (`sandbox/darwin-sandbox/<n>`) into the debug information of every C object. Pure Rust binaries looked equal only because zig's start files and libunwind came from its cache outside Bazel | Strip the image binaries; `tools/rust-determinism.sh --clear-zig-caches` |
| rskafka 0.6.0 cannot do what KafkaJS did here (idempotent producer, topic configuration, `alterConfigs`, consumer groups) | D3: rdkafka |
| rdkafka-sys's build script (mklove) checks `$CC --version`, which zig's wrapper fails; it then **silently compiles librdkafka for the host** with Apple's clang and reports nothing until the link fails | rdkafka-sys's build script is off; Bazel builds librdkafka from the registry's module, and the static archives are bundled into the crate (`static_libs_dir`) because rules_rust links each archive dynamically-first, which the zig driver cannot satisfy |
| rdkafka-sys's bindings are librdkafka 2.16; the registry has 2.15 at most | The module's 2.15.0.bcr.1 build files over 2.16.0's sources (`archive_override`) |
| crate_universe unifies features across a workspace: neo4rs requiring tokio's `full` changed an unrelated service's image | Separate workspaces where the targets differ (D2) |
| Leptos's server rendering writes `<!>` between adjacent text nodes and after every list, writes `class=""` for an absent class, and escapes `& < >` where React also escapes `"` and `'` | `portal-leptos` removes the markers and escapes as React does; the fragments equal the React components' byte for byte |
| React ignores `dangerouslySetInnerHTML` on a Fragment, without a warning: the hole came out empty | A `display: contents` wrapper element; parity's figures unchanged on a real prerendered page |
| workers-rs runs under workerd without wrangler once worker-build's flags and shim are reproduced. The TypeScript `worker.js` was 1,176 bytes; the Rust Worker is a 349 KB Wasm module and 51 KB of JavaScript before optimisation | D2 kept; the Worker's build is a Bazel rule, not worker-build |
| rules_rust_wasm_bindgen 0.75.0 pins wasm-bindgen 0.2.121, which refuses a module built with 0.2.130 (what workers-rs 0.9.0 needs) | The root registers its own wasm-bindgen 0.2.130 toolchain, built by crate_universe |
| Dioxus Native 0.7.10 does not compile without `hot-reload`, and its default features bring a second copy of rfd | Features chosen one by one; `hot-reload` forced (D7) |
| A headless DOM dump needs its own serializer (event attributes, self-closing tags, unescaped text), and waiting for "300 ms of quiet" gave empty dumps twice | A deterministic serializer and completion condition (`headless.rs`, `html.rs`) |
| Under Bazel, `vello_shaders`'s build script looked for its sources at the path it was compiled in, and `stylo`'s ran the host's `python3` | A crate annotation for each; `stylo` now runs rules_python's CPython 3.11 |
| Three spikes at once took the host's free disk from 23 GiB to 7.0 GiB | The implementation steps ran one at a time (D8) |

### 5.2 Review rounds

Implementation was delegated to Claude Opus subagents, as in Chapters 2 to 4; each review was done by a fresh one. The steps: the kernel; the six services; the Leptos holes; the Worker; the desktop client; then the review fixes and final gates. Each review's findings went to the next step's implementer. Measurement then found a defect (§5.4); its fix and the load script's were reviewed five times, and the later fixes of the load script and of the desktop client once more, together with these documents.

| Review of | Verdict | Findings | Principal finding |
|---|---|---|---|
| The kernel | FAIL | 0 blocker / 1 major / 12 minor | **The portal-next and api-edge image digests changed without a record.** Chapter 4's design hashes `MODULE.bazel` into the Next builds, so adding the Rust toolchains changed them; it is recorded here and in `MODULE.bazel`. Minor, among them: a header limit stricter than Node's, the request timeout's 408 body, untested write reporting, Rust's `trim` removing U+0085 where JavaScript's keeps it, readiness after a fatal Kafka error, two static archives of one name, `tools/` importing the kernel by relative path, and golden events built without the TypeScript producers' own code |
| The six services | PASS | 0 blocker / 0 major / 6 minor, nits | Where the request timeout starts, a 431 exception, Neo4j's connection timeout, what to do on a fatal Kafka error (decided: exit 1, §5.5), duplicate messages on ingest's resend, an untested button key |
| The Leptos holes | FAIL | 0 blocker / 2 major / 2 minor, nits | **The fault probe passed a truncated 200 without checking its FIN or framing**, so a reply that only looked truncated would pass; and **ingest's partial-resend test failed 4 times in 11**. Minor: an unpinned call site, and Neo4j's 10 s message naming the connection, not the operation |
| The Worker | FAIL | 0 blocker / 1 major / 3 minor, nits | **The Rust Worker rejected IDNA-invalid hosts.** The url crate checks IDNA labels, so a request with `Host: xn--a`, which the TypeScript Worker forwarded (200, a press), got a 500 and no press; the ingress accepts any host. Minor: the Worker's tests hung outside Bazel, the transition policy's place in `up.sh` was not pinned by a test, and a failed `up.sh` could leave old portal-next pods unable to read the counter |
| The desktop client | PASS | 0 blocker / 0 major / 5 minor, nits | The fee rate derivation was checked as correct. Minor: the window read the test seam's variable too; the press did not check the directory before requesting, nor write through a temporary file; the Worker's tests could skip silently under Bazel; a transition policy could outlive a failed `up.sh`; `stylo`'s interpreter was named by a canonical repository name |
| The fixes and final gates | PASS | 0 blocker / 0 major / 4 minor / 5 nit | A press that finished after the user had moved to another screen showed its outcome nowhere, and a failed download left no trace; the save's change to a rename was not stated; the temporary file's name could push a long target name past 255 bytes; the press check no longer showed that no temporary file was left. Nit: the dump's listener filter knew only nine event names. Fixed in `75baaa4..5cc7cb2` without a further review |
| The Neo4j fix (§5.4) | PASS | 0 blocker / 0 major / 2 minor / 5 nit | Verified against neo4rs 0.8.0's and its pool's sources, and over 20 sequential, 40 parallel and 60 CPU-starved runs. Minor: no test for a connection whose query **failed** (only for one dropped), and the load script could not tell a failed `kubectl apply` or a missing Job from a slow one |
| Its follow-up (`78bfc96`) | FAIL | 0 blocker / 1 major / 3 minor / 1 nit | All in the in-cluster load script, none in the service: **one transient `kubectl get` error ended the wait while k6 kept running**; kubectl calls without a request timeout; logs lost after the Job's deadline; a leftover Job of the same name taken for the new one |
| The load script's fix (`223ccad`) | PASS | 0 blocker / 0 major / 3 minor / 5 nit | Minor: a failed Job delete skipped the pod delete, which is the case where load is left running; reads after the wait were not retried, so a completed step could exit 0 without k6's summary; the header understated the worst-case duration. Nits included: the usage error shared exit code 1 with a failed Job, an interrupt left the Job running, and a failed apply of the namespace or k6's script was ignored. All fixed in `73f30e7`; a delete's wait through a 30 s grace period was measured to outlast the 10 s request limit |
| The load script's second fix (`73f30e7`) | PASS | 0 blocker / 0 major / 3 minor / 5 nit | Minor: on the 2 and 4 paths an interrupt after the script's own delete started the delete again; exit 4 meant both "deleted by the script" and "completed, kept, summary lost"; a create that timed out could still create the Job later, unannounced. Nits included: hang-up not handled, and a label kubectl rejects reaching kubectl. Fixed in `2f6b1c1` |
| The load script's third fix (`2f6b1c1`) | FAIL | 0 blocker / 1 major / 1 minor / 3 nit | **Ctrl-C while the script deleted an old Job of its label was lost**: kubectl 1.37 exits 1 on SIGINT while it waits for a delete, bash without a trap goes on, and the script created the Job, ran the whole step and exited 0. Minor: a create interrupted in flight could still create the Job later, unannounced. Nits: an interrupt during the last delete starts it over (about 48 minutes in all), and two header sentences. The major, the minor and the header sentences fixed in `baf4058`, the restart documented |
| The fixes after `2f6b1c1` and these documents since `9959a10`, at `b362cee` | PASS | 0 blocker / 0 major / 3 minor / 5 nit | No wrong behaviour or false claim found. It mutation-checked the desktop client's test (§5.4): without the rule it fails on a 0 px gap, with `4ffe914`'s rule on links 4 px off the baseline. Minor, all wording in the load script's header and README §11: "stops at once" held for Ctrl-C, not for a TERM or HUP sent to the script alone, which waits for the running kubectl call; an interrupt while an old Job is deleted was missing from the exceptions to "none of its load is left running"; "about 48 minutes" assumed one interrupt. Nits: wording in these documents and the header's exit 3. All addressed in `b4c5f4d` and the documents after it |

### 5.3 Found while building, deploying and measuring

- **JavaScript is a specification.** Porting the kernel meant matching JavaScript, not the intent: `String.prototype.trim` keeps U+0085, `JSON.parse` accepts lone surrogate escapes, deep nesting and huge numbers in a beacon body, and comparisons of strings are by UTF-16 code unit. Each now has a Rust test with the JavaScript answer.
- **hyper is not Node.** Node's late-request 408 and oversized-head 431 had to be written on the socket by hand, the head counted against Node's size limit as it arrives, and timeouts measured from the request's first byte. What hyper does not let a server change is documented in the kernel (§5.5).
- **A deadline KafkaJS did not have.** librdkafka removes a consumer from its group if it does not poll within its maximum interval, and hierarchy's store retries can hold one event for minutes. The interval is set to librdkafka's maximum.
- **neo4rs has no connection timeout**, which neo4j-driver had (10 s). Each whole Neo4j operation was bounded by 10 s instead. That bound became one of the two triggers of the defect in §5.4.
- **Deployment order.** The new authorization narrowed who may read counter's data port (now `portal-leptos`, not portal-next) before the new portal-next was running, so old pods got 403 during a rollout. A transition policy now keeps the old access until no portal-next pod runs an earlier image (§5.5).
- **macOS binaries were linked for the build host's macOS version.** `.bazelrc` now sets 11.0 as the minimum.
- **The Next images changed again**, by Chapter 4's design: their build inputs include `MODULE.bazel`, which every Rust toolchain edit touches.
- **Comments mostly reach no image.** A comment line appended to a service's source rebuilt the binary, which came out byte for byte the same: 0 of 10 images changed (Chapter 4: a 93,318-byte layer in six images). The same held for a C comment in librdkafka. A comment that moves code to other lines is different: the binary records the line numbers of its panics, and the four doc-comment lines of the post-measurement fix changed 31 bytes of the hierarchy image.
- **Editing `Cargo.toml` costs minutes before any compile.** Adding a feature that changed nothing took 229 s with no action run, spent in crate_universe re-resolving the workspace; one that changed `serde_json` took 194 s and gave seven images new layers (14.1 MB).
- **The build starves the cluster.** A cold build compiles Rust for two platforms and C with zig, and drove the load average to 50–100 on the laptop that also runs the cluster's VM. Every Rust service's probes timed out (none restarted), and hierarchy's connection pool broke (§5.4).
- **kubectl 1.37 ANDs repeated `--for`.** `kubectl wait --for=condition=complete --for=condition=failed` waits for both, so the load script never returned after the Job completed (§5.4).

### 5.4 Defects found after the gates

**Hierarchy answered other queries' results.** The measurement's closing parity run failed (EXIT 1): `/m/M001/2026-07.html` returned 502 because hierarchy answered 500, logging `This record has no field with key 'merchant_id'`, and its readiness check failed on `'nodes'`. The first error was at 09:24:48 (`unexpected response for RUN`), while a cold build held the load average near 70. Probed at 10:54, 90 requests to three pages gave 200 17 times, 502 once and 503 72 times. The cluster measurements and the 1,000-user step (07:45–08:03) were taken before it began.

- **Cause.** neo4rs returns a query's connection to its pool when the query's future is dropped, even with the answer unread. On reuse the pool's RESET check reads the first unread message; when that is a stale SUCCESS, the check passes, and every later query on that connection reads the previous query's answer.
- **Two triggers.** The 10 s bound of §5.3 drops a slow query's future. So does hyper, when a readiness probe gives up after its one-second timeout and closes the connection: the handler future is dropped mid-query. The failure in the measurement had no 10 s log line, which points to the probe. The TypeScript service could not fail this way: neo4j-driver's queries ran to completion whether or not anyone still waited.
- **Fix** (`038dcda`, `6707a41`). Each operation borrows a whole neo4rs client that holds at most one connection (five clients, neo4j-driver's pool size) and returns it only once its query was read to the end. A client whose query failed or was dropped is discarded with its connection. The 10 s bound stays. Three alternatives were rejected: replacing the whole neo4rs pool after a failure (queries already waiting on the old pool could still get a poisoned connection, and a probe's hang-up is not seen as a failure), a Neo4j transaction timeout (it cannot stop the client dropping a query), and exiting the process (on a starved host it would restart and replay Kafka over and over, unready all the while).
- **Tests.** A fake Bolt server drives two tests: a dropped query leaves no answer for the next one (red before the fix, with `[]`), and a failed query leaves none either (a broken record then SUCCESS). Returning the client before its answer is read, or on an error, turns them red.
- **Live proof.** The defect was reproduced against the cluster's Neo4j through a port forward: after one dropped query the next returned nothing; after two, twelve queries in a row returned wrong answers; the service at `5cc7cb2` answered 5 of 20 wrongly, the fixed one 0. Deployed, the fixed service answered correctly through a 12 s Neo4j pause (50 / 50), six minutes of CPU load at load average 79 with 2,000 hung-up probes (342 / 342), a cold build at load 77 (288 / 288), and 100 internal and 300 gateway requests; it logged no desynchronised answer. Not reproduced: the kubelet's own probe timeout during that run.
- **Gates after the fix.** `bazel test //...` 48 / 48; determinism 13 / 13 in one run at `7923c4f` (run 1 against runs 2 and 3), with only the hierarchy image changed, which `6707a41` then changed by 31 more bytes (§5.3) without a further determinism run; parity **256 cases, +22** against a deployment of `78bfc96`. Lines of code: Rust +185 then +39 (non-test +34 and +4); configuration unchanged (README §9).

**The load script never returned** (`tools/load/in-cluster.sh`). It waited with `kubectl wait --for=condition=complete --for=condition=failed`, which kubectl 1.37 reads as both. In the 1,000-user step the Job completed and the script kept waiting until the wait was killed by hand; the result was unaffected. The script now reads the Job's conditions in a loop (`7923c4f`) and tells a Job it could not create or that was deleted from a slow one (`78bfc96`). Each review of it since (§5.2) led to another change: `223ccad` retries a failed read, gives up every request kubectl sends after 10 s and deletes its Job and pods before any return that leaves them unfinished; `73f30e7` runs both deletes each time, retries the reads after the wait, fails when a completed step's summary is lost and deletes the Job on an interrupt; `2f6b1c1` gives a lost summary its own exit code, handles a hang-up and checks the label before any request; `baf4058` stops on Ctrl-C while it deletes an old Job of its label, where it had gone on to run the whole step, as Chapter 4's script would have (kubectl 1.37 exits 1 on SIGINT while it waits for a delete, and bash without a trap then carries on), and says that a Job whose create was interrupted may still appear. Its exit codes, and what each leaves behind, are in README §11 (Chapter 5, the 1,000-user load step).

**The desktop client ran the period links together.** On screen (check ③, §4) M001's 2026-07 screen read `2026-082026-09` where the web page parts the two links. The headless checks compare text and figures, not positions, so none of them could see it.

- **Cause.** components.css parts the links with `nav a { margin-right: .8em; }`. Blitz 0.2.4 lays an inline element out as a run of styled text and ignores its margin. Measured headless by hit-testing the two links: 1 px apart as shipped.
- **First fix** (`4ffe914`): `nav a { display: inline-block; }`. An inline-block is a box and its margin counts (14 px apart), but parley sets an inline box on the line by its bottom, not by its text's baseline, so every link rose by the face's descent, 4 px at 16 px. Checked by hand, the bold current period and the link after it then read as one (`2026-072026-08`). Measured on screen captures, the gap between them was 4 px, one space, before `4ffe914`, at `4ffe914` and in Chrome alike; what had changed was the link's vertical position.
- **Fix** (`88bb9b6`). The links stay inline, and an empty inline-block after each stands in for the margin: `nav a::after { content: ""; display: inline-block; width: .8em; }`. With no height, it moves nothing but what follows. The design system's CSS and the web pages are unchanged. On screen, the 2026-07 screen's gaps came within 2 px of Chrome's at the same width (6, 4, 13, 18 and 6 px against 6, 4, 13, 17 and 4), every item on one line.
- **Test.** On a stand-in screen at the first, middle and last periods, read from the layout Blitz paints: each gap between two drawn pieces must be what a browser leaves there, a space where the markup has whitespace and `.8em` after a link, to within 1 px, and every piece must sit on one baseline. With `4ffe914`'s rule alone it fails on the baseline (the links 4 px above the text); with no rule, on the gap between two links (0 px).
- **Behaviour.** A click in the blank between two period links opens the link on its right: Blitz gives a point between two items to the text after it. In a browser, and at `4ffe914`, the blank does nothing; before `4ffe914` there was none.
- **Gates after the fix.** `bazel test //...` 48 / 48; `tools/desktop-check.ts --no-press` on the `fastbuild` binary: 73 / 73 screens, the counter unchanged at 33,805. Lines of code: Rust +34 at `4ffe914` and +73 at `88bb9b6`, of which 30 and 70 are tests (README §9).

### 5.5 What changed in behaviour

Each item is the condition, then Chapter 4, then Chapter 5. None of them is reached by the portal's or parity's requests.

- **When `portal-leptos` is not ready**, a period page answers 503 before rendering; Chapter 4's period pages did not depend on it. Its other pages do not wait for it.
- **When anything reads a period page's markup**, each hole's elements sit inside a `<div style="display:contents">` and appear a second time, as an HTML string, in the page's React Server Components payload; Chapter 4 had the elements directly. The figures, text and class names parity reads are unchanged.
- **When a Rust service receives, inside the mesh, a request that neither the portal nor parity sends**: an HTTP/1.0 request gets an `HTTP/1.0` status line (Node: `HTTP/1.1`); a raw `<`, `>` or backtick in the target gets hyper's bare 400 (Node: routed, 404); more than 2,000 header lines are refused (Node dropped the extras); a head under the size limit but over twice it in raw bytes gets 431 with `Date` and `Content-Length` (Node: accepted); a second SIGTERM during shutdown is ignored and the 20 s deadline still bounds it (Node: killed at once).
- **When librdkafka's idempotent producer turns fatal** (an out-of-order sequence, for example), the service logs it and exits 1, and Kubernetes restarts it with a new client; Chapter 4's KafkaJS retried every second, indefinitely, and never exited.
- **When only some of ingest's batch is delivered**, only the undelivered messages are sent again, after the delivered ones; Chapter 4 sent the whole batch again, and its final count check refused the duplicates.
- **When a Neo4j query runs longer than 10 s on an open connection**, that operation fails; neo4j-driver's 10 s bounded only establishing a connection. **When a query fails or is dropped**, its connection is closed and the next query opens one; neo4j-driver reset and reused it. Before the fix in §5.4, a dropped query poisoned the connection until hierarchy restarted.
- **When a sum or fee exceeds the 64-bit integer range**, the Rust kernel reports an error; the TypeScript kernel's `BigInt` carried on. The seeded figures are far below it.
- **When the Rust Worker panics**, that request fails and the Wasm instance is discarded; the next request starts a new one (Chapter 4: a thrown exception failed only its request, and there was no instance to reset). An error it returns reaches workerd, which answers its own 500, as it did for an exception in the TypeScript Worker.
- **When anything inspects a Rust image**, it is `debian:bookworm-slim` with one stripped binary (ingest also its seeded input data), run as user 65532:65532 (Chapter 4: `node:24.11.1-slim` with the sources and `node_modules`, run as `node`).
- **When `infra/up.sh` fails or is interrupted during a rollout**, Chapter 4's exit trap deleted its only transition policy (`chapter-2-transition-button`; there was none for counter); Chapter 5's deletes that one too, but keeps counter's transition policy while a portal-next pod runs an image other than `acme/portal-next:chapter-5` (or the pods cannot be listed), says so, and the next successful run deletes it.

The desktop client is new, so its behaviour is stated against the web portal's (unchanged in Chapter 5):

- **When the button is pressed**, the window always opens the save dialog before any request. A cancel sends nothing and shows nothing. In the browser the download starts at once.
- **When the chosen directory cannot be written**, the client shows `could not write <path>: …` and sends no request, so nothing is pressed.
- **When a press finishes**, its outcome (`Saved N bytes to <path>.` or `Download failed: …`) is shown on the screen of that merchant and period only, and stays until a new press starts there.
- **When a file already exists at the chosen path**, it is replaced by a rename from `.acme-statement.<pid>-<n>.part` in the same directory: a symbolic link there is replaced, not followed; the new file has default permissions; other hard links keep the old contents; a forced kill during the download leaves the temporary file.
- **When a period has no transactions**, the period screen says the fee rate is not derivable from the public summary, where the web page shows the merchant's rate. The seeded data has no such period.

## 6. Analysis

### 6.1 Cancellation became a failure mode

In the TypeScript services, a query that nobody waited for any more still ran to its end, and the connection came back clean. In Rust, every `.await` is a point where the caller may drop the future: a timeout does, and so does hyper when a client hangs up. A client of a stateful protocol, dropped between a request and the end of its answer, hands back a connection in the middle of a conversation. neo4rs's pool took it back, and the pool's own health check passed because the next unread message happened to be a success. The defect needed two things the TypeScript stack did not have: futures that can be dropped, and a pool that reuses a connection it cannot see into. It took a starved host to show it, and every gate before had passed.

### 6.2 Three workspaces, four lockfiles, four crate hubs

One Cargo workspace unifies features across its members, so the Worker's wasm32 crates and the desktop's Stylo and wgpu would have changed the server crates' builds, and the reverse. The server, the Worker and the desktop each got a workspace, and the Worker's wasm-bindgen tool a lockfile of its own: four `Cargo.lock` files (11,239 lines) and four crate_universe hubs, read by Bazel alongside pnpm's lockfile, which Chapter 4 already derived from Bun's. `MODULE.bazel.lock` grew from 715 lines to 15,413, nearly all of it crate_universe's generated repositories. The server workspace locks 274 crates and its images build with 248; the desktop's locks 571 and builds with 364.

### 6.3 The build became the slow part

In Chapter 4 a build of the images with every download kept took 28.3 s; in Chapter 5 it takes 347.0 s, because it compiles the server crates for linux arm64 and, where build scripts and procedural macros need them, for the macOS host (73 of the 248 for both), librdkafka's C with zig, and the Worker for wasm32. With downloads it took 990–1,448 s (median 1,011.8 s), against 542.1 s. A warm build is still 0.36 s. What a source change puts into the images shrank, to nothing at all for a comment that moves no line, though the rebuild itself took longer (3.996 s against 1.408 s); a change to `Cargo.toml` got dearer, minutes before the first compile. And on this laptop a cold build starves the cluster beside it, which is how the defect in §6.1 surfaced.

### 6.4 Rust made the services small, not the system

With the stack running and idle, the application containers of the five long-running ported services (button, counter, hierarchy, interactions, settlement) fell from 273.3 MiB to 27.8 MiB. The cluster as a whole fell by 5% (4.57 to 4.32 GiB), because each pod's memory is now mostly its Istio sidecar (35–38 MiB each). The images fell from 766.7 MB to 490.4 MB. Under 1,000 users the throughput was Chapter 3's (150.1 against 138.8 req/s): the sidecars of button, button-worker, portal-next, settlement and portal-leptos sat at their 100m CPU limit, while the Rust application containers used 0.011–0.047 of a core. The Rust Worker uses more memory than the TypeScript one (27.8 against 21.9 MiB, peaking at 99.4 MiB of its 128 MiB limit under load). CSV latency fell (p95 5.00 against 7.46 ms; Chapter 3 had 5.27 ms); whether Chapter 4's figure reflected host load, this measurement cannot tell.

### 6.5 The API's first other consumer found a gap

The period page shows the merchant's fee rate. The public API does not expose it (`fee_bp` is removed from merchant records), so the desktop client, the API's first consumer other than the portal, could not show it. It derives it: Chapter 0's fee is a sum of per-transaction floors, so the rate in basis points lies in `[10000·F/A, (10000·F + 9999·N)/A]` for amount A, fee F and N transactions, computed in 128-bit integers, and the client shows it only when exactly one integer fits. All 54 seeded periods give exactly one. A period with no transactions gives none, and the client says so; Chapter 0 would show the rate. Adding the rate to the API would change FR-5, which P-3 forbids, so the derivation stays.

### 6.6 One design system, two renderers

The design system stays React (its Storybook documents the React components). The holes are now rendered by Leptos, so the same markup has two implementations, held together by `testdata/contract/markup.json`: generated from the React components, compared byte for byte by `portal-leptos`'s test. A class name changed on one side fails a test until the other agrees. The desktop client draws the same style sheets with Stylo, without the React components, and parity's extractor reads its DOM. The same style sheet is not the same rendering: Blitz ignores an inline element's margin and sets an inline-block on the line by its bottom, so the client needed one rule of its own (§5.4), and only checks on screen found either.

## 7. Open items

1. **Rule 6 has an open exception.** `tools/contract-golden.ts`, `tools/contract.test.ts` and `tools/markup-golden.ts` import the kernel and portal-next's `front.ts` by relative path (`../services/...`), outside the workspace convention (CONTRIBUTING §3). It is kept on the recommended option, pending the project owner's decision; the alternatives were a `tools` workspace (with Bun's isolated linker) and moving the generator into the kernel, which would make the kernel depend on portal-next.
2. **A failed or interrupted `up.sh` during a rollout can leave counter's transition policy** while old portal-next pods remain (or the pods cannot be listed); the next successful run deletes it.
3. **`tools/rust-determinism.sh` and `tools/determinism.sh` are manual**, as in Chapter 4, and zig keeps caches outside Bazel that only `--clear-zig-caches` empties.
4. **The Rust code is not checked by rustfmt or Clippy.** The server crates were formatted once; nothing keeps them so.
5. **The kubelet's probe timeout was not reproduced** against the fixed hierarchy; the trigger was shown by hung-up probes sent by hand.
6. **Bazel fetches what nothing uses**: the zig SDK even for a build of the desktop client alone, a nightly rustfmt, and, through librdkafka's module, the boringssl, curl, lz4, mbedtls, openssl and zstd modules, though TLS and HTTP are off.
7. **A `Cargo.toml` edit costs minutes** of crate_universe re-resolution, whatever it changes.
8. **The desktop client is macOS arm64 only**, like the build host, and is not packaged as an app bundle.
9. **Revision objects `api-edge-r1` to `api-edge-r4` remain** in the cluster and serve no traffic.

## 8. Cascade observations

| Accepted | Forced, without being asked for |
|---|---|
| Rust services in Linux images built on a Mac | A hermetic C toolchain (zig), and with it a glibc floor, a cache outside Bazel, stripped binaries for determinism, librdkafka built from a registry module with five patches, and a build script disabled because it silently compiled for the host |
| A second implementation of the kernel | Golden files of every event, figure, error and topic setting, checked by both kernels; JavaScript's `trim`, `JSON.parse` and string order reproduced in Rust; Node's HTTP answers reproduced on hyper, and those that could not be, documented |
| Leptos inside Next | A new service and hop, a markup contract between React and Leptos, a wrapper element per hole, and a deployment-order transition policy |
| Rust on workerd | A third Cargo workspace, a wasm-bindgen toolchain registered by hand, and a Worker whose URL parsing had to be JavaScript's |
| Dioxus Native | A fourth lockfile of 571 crates, a Python interpreter for a CSS engine's build script, a development-server client compiled out only in optimised builds, and a fee rate derived from the public API |
| Futures that can be dropped | A connection pool that discards rather than reuses, and a defect only a starved host showed |

The projected edges did not appear as drawn (README §7): the services became Rust because S-06 asked for a rewrite, not because microservices left room for a language each, and Bazel was there before them. What Rust forced landed inside Bazel instead. The unprojected edges were added to the cascade.

## 9. Measurements

Measured on 2026-12-09 at `5cc7cb2`, before the fix in §5.4, on the same laptop (load average 1.5–3.9 for the cluster measurements, 17–100 during builds). Methods are in the README §9 footnotes.

| Metric | Chapter 0 | Chapter 1 | Chapter 2 | Chapter 3 | Chapter 4 | Chapter 5 |
|---|---|---|---|---|---|---|
| Time until the button worked | 2 min 24 s | 51 min 29 s | 1 h 21 min 51 s | 1 h 22 min 55 s | 2 h 8 min 54 s | 5 h 3 min 24 s |
| Lines of code | 724 | 2,337 + 1,176 test lines | 3,622 + 2,082 test lines | 4,342 + 2,562 test lines | 7,811 + 2,742 test lines | 20,340 + 2,786 test lines, of which Rust 11,689 (4,256 of them Rust tests) |
| Languages | 1 | 3 + Perl for data | 3 + Perl for data | 5 + WGSL inside TypeScript + Perl for data | 6 + WGSL inside TypeScript + Perl for data | 7 (TOML added) + WGSL inside TypeScript + Perl for data |
| Dependencies | 0 | 2 direct / 22 npm; 22 container images | 5 direct / 98 npm; 24 container images | 6 direct / 464 npm; 31 container images | 6 direct / 465 npm; 7 / 29 Bazel modules; 31 container images | 5 direct / 449 npm; 12 / 274 server crates; 12 / 33 Bazel modules; 32 container images |
| Build time (cold / warm) | 0.48 s / 0.24 s | 72.1 s / 5.8 s | 513.8 s / 3.6 s | 495.6 s / 3.2 s | 542.1 s / 0.36 s | 1,011.8 s / 0.36 s (347.0 s with downloads kept) |
| Memory | 13 MB | 2.9 GiB | 3.89 GiB / 2.89 GiB (anon) | 4.55 GiB / 3.36 GiB (anon) | 4.57 GiB / 3.44 GiB (anon) | 4.32 GiB / 3.26 GiB (anon) |
| Button → CSV latency (p50 / p95) | 0.33 ms / 0.41 ms | 3.62 ms / 4.78 ms | 4.54 ms / 5.94 ms | 4.42 ms / 5.27 ms | 4.70 ms / 7.46 ms | 4.02 ms / 5.00 ms |
| Processes / containers | 1 / 0 | 21 pods / 29 containers | 23 pods / 33 containers | 29 pods / 42 containers | 29 pods / 42 containers | 30 pods / 44 containers |
| Configuration lines (YAML) | 1 (0) | 1,015 (1,015) | 1,252 (1,187) | 18,535 (18,470) | 18,541 (18,470) | 18,658 (18,571), plus 2,878 lines of build configuration |
| Independent review rounds | 7 | 6 | 6 | 2 | 3 | 11 (code, to `2f6b1c1`) |

The dashboard's figures did not change; its implementation did, almost entirely. The code grew from 7,811 to 20,340 lines, 11,689 of them Rust, while TypeScript shrank by 157 lines outside its tests; the lockfiles grew from 6,135 lines to 31,889. A build with nothing to download took twelve times as long, and the first button through the full Rust path came 5 h 3 min after the branch, against 2 h 9 min in Chapter 4; the last commit before measurement came 8 h 12 min after it. What runs got smaller: images by 36%, the ported application containers from 273 MiB to 28 MiB. The cluster as a whole, dominated by sidecars, by 5%. Under load the sidecars, not the services, set the limit. The measurement's last parity run failed on the defect in §5.4; the fix came after the measurements and added 38 lines of Rust outside tests and 186 in them.

## 10. Disposition

Chapter 5 is delivered, with the rule 6 exception open. The three Cargo workspaces, the contract and markup golden files, the zig toolchain, `portal-leptos` and the desktop client carry forward, as do C-15's extra hop and the deployment-order transition policy. Chapter 6, Observability (S-10), asks for logs, metrics, traces, profiles and OpenTelemetry across a system now written in Rust, TypeScript and Wasm under workerd. It inherits services that log with `println!` to stdout (S-03's `console.log` rule, read in Rust), errors that are not told apart from other output, a mesh whose sidecars are the first thing to saturate, and a connection pool whose failure, this chapter learned, nothing in the gates could see.
