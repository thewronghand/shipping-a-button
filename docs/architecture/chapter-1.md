# Chapter 1 — Architecture, fix round 2

The fixed dashboard now needs seven application contexts, three data stores and a mesh. The figure contract remains [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes), with the comments in [button.pl](../../baseline/button.pl) authoritative. Frozen source and golden files are unchanged.

**Verification status.** The orchestrator deployed `f3abe88` and obtained passing live parity after O-1 through O-4: Docker 29 image imports, Neo4j service-link suppression, Dgraph memory settings and mesh-wide path normalization `NONE`. The review then identified the remaining issues addressed here. Round 2 has offline unit/integration tests, TypeScript checks, YAML parsing and offline Istio validation; its new data-store sidecars, gateway rejection settings, PVC migration and bootstrap recovery still need the orchestrator's cluster run. The 200,001-user experiment and resource/latency measurements remain outstanding. A historical passing parity run does not verify these new changes.

## Context map

```mermaid
flowchart LR
  Browser --> Gateway[Istio ingress]
  Gateway --> Portal[portal: pages and public JSON]
  Gateway --> Button[button: statement delivery and presses]
  Gateway --> Interactions[interactions: browser beacons]
  Portal --> Hierarchy[hierarchy: merchant identity and ancestry]
  Portal --> Settlement[settlement: figures and statement bytes]
  Portal --> Counter[counter: press projection]
  Button --> Settlement
  Ingest[ingest Job: pinned CSV import] --> Kafka[(Kafka: event store)]
  Button --> Kafka
  Interactions --> Kafka
  Kafka --> Hierarchy
  Kafka --> Settlement
  Kafka --> Counter
  Hierarchy --> Neo4j[(Neo4j)]
  Hierarchy --> Dgraph[(Dgraph)]
```

| Context | Owns | Internal reads / writes |
|---|---|---|
| ingest | Translation of immutable, hash-checked input into events | Kafka only; no HTTP server |
| hierarchy | Node identities, names, integer fee registration and parent edges | Both graphs; `GET /internal/merchants`, `GET /internal/m/M001` |
| settlement | Its own fee copy, approved ledger projection, periods, daily totals and CSV bytes | `GET /internal/periods`, `/internal/m/M001/2026-07/{summary,daily,statement.csv}` |
| button | Successful statement delivery and its ButtonPressed fact | Public `GET /m/M001/2026-07.csv`; settlement supplies bytes |
| counter | Press totals | `GET /internal/counter` → `{total, by_merchant}` |
| interactions | Browser interaction admission and publication | `POST /i/{page-viewed,period-selected,button-hovered}` |
| portal | Presentation and the FR-5 public API | Hierarchy, settlement and counter reads inside the mesh |

Applications serve data on **8080** and `GET /healthz`, `/readyz` on **8081**. Services expose the probe port only for internal mesh readiness reads; ingress routes exclusively to 8080. Public `/healthz` and `/readyz` return 404, including while replaying. The probe listener cannot serve data routes. Istio rewrites kubelet HTTP probes to its local agent; it does not create an application plaintext exception.

Portal retains the baseline page and JSON paths: the existing merchant's 301 from `/m/M001` to `/m/M001/`, HTML meta redirects at `/m/M001/` and `/m/M001/index.html`, and 404s for unknown merchants/periods. CSV delivery bypasses portal. Paths are case-sensitive exact allow-lists, with query strings removed without decoding or normalization. The code checks methods before routing: non-GET baseline requests return 405 even for unknown paths.

**Deliberate addition, README C-11 (P-2 (1)).** S-01's interaction topics require the three POST beacon routes absent from S-07's baseline. Valid requests receive 204; malformed JSON/context receives 400 and oversized bodies 413. GET on every `/i/*` returns 404, HEAD/PUT/DELETE return 405, and POST on unknown paths (including `/i/button-pressed`, `/i/` and nested spellings) returns 405, following Chapter 0's method-before-route ordering. These are never presses. Only the three named POST routes extend the method rule.

HTML/CSS, links, tables and number formatting retain Chapter 0's rendering. The footer identifies Chapter 1; the counter caption says “event log”. An inline script sends page-view, period-link-click and button-mouseenter beacons with `navigator.sendBeacon`, and never reports a press. Public merchant JSON omits `fee_bp`. Counter JSON has the same shape as Chapter 0; `counted_at` is the projection read time instead of the last cron build time.

## Event store and retention decision

Kafka 3.9.1 is one KRaft broker/controller, with one partition and replication factor 1 per topic. Auto topic creation is disabled. Every producing and consuming service explicitly ensures all seven topics at startup, retries unavailable/missing-topic operations, and checks for deleted topics during its background broker-health loop. Retention settings are reapplied at startup so existing round-1 beacon topics also migrate. The ingest Job still normally runs before consumers.

**Explicit Chapter 1 decision:** hierarchy, ledger and press history retain `retention.ms=-1`, `retention.bytes=-1`, `cleanup.policy=delete`. These are the durable replay sources; there is no compaction. The three beacon topics retain **24 hours or 256 MiB per partition**, whichever removes closed segments first: `retention.ms=86400000`, `retention.bytes=268435456`. All topics roll segments at **16 MiB or one hour**. The broker checks retention each minute; deletion is asynchronous, so these are not exact hard disk quotas. Beacons are observational records, not inputs to financial or press projections. Chapter 7's audit-retention policy is still future work.

Kafka's new claim is **16 GiB**, `log-kafka-0`, up from 2 GiB. Budgeting one press and all three beacons per user at 1 KiB per record gives `200001 × 4 × 1024 = 819204096` bytes (about 781 MiB), plus roughly tens of MiB of fixture events, indexes, segments and consumer metadata. Sixteen GiB provides substantial headroom for that cohort and repeat tests while bounded beacon retention prevents unlimited beacon growth. This is a sizing assumption, not a guarantee for unlimited actions or infinite press history. kind's local-path provisioner uses host disk, so the VM must actually have free disk beyond the claims; PVC capacity alone is not a host filesystem quota.

| Topic | Type and additional fields | Seed count | Retention |
|---|---|---:|---|
| `hierarchy.nodes.v1` | `DistributorRegistered {distributor_id, name}`; `AgencyRegistered {agency_id, name}`; `MerchantRegistered {merchant_id, name, fee_bp}` | 27 (3 + 6 + 18) | Infinite |
| `hierarchy.edges.v1` | `EdgeAdded {parent_id, child_id}`; distributor → agency or agency → merchant | 24 (6 + 18) | Infinite |
| `ledger.transactions.v1` | `TransactionRecorded {tx_id, merchant_id, date, time, method, status, amount}`; all statuses | 116,796 | Infinite |
| `interaction.button-pressed.v1` | `ButtonPressed {merchant_id, period, occurred_at}` | 0 initially | Infinite |
| `interaction.page-viewed.v1` | `PageViewed {merchant_id?, period?, occurred_at}` | 0 initially | 24 h / 256 MiB |
| `interaction.period-selected.v1` | `PeriodSelected {merchant_id?, period?, occurred_at}` | 0 initially | 24 h / 256 MiB |
| `interaction.button-hovered.v1` | `ButtonHovered {merchant_id?, period?, occurred_at}` | 0 initially | 24 h / 256 MiB |

Every JSON value has `{schema_version: 1, event_id: string, type: string, ...}`. Topic suffixes and envelope versions must match the decoder. Amounts and basis points are integers. Keys are merchant IDs for merchant registrations, transactions, presses and merchant-scoped beacons; other records use their stable identity or event UUID. Input IDs are deterministic (`node:<id>`, `edge:<parent>:<child>`, `transaction:<tx_id>`); interaction IDs are UUIDs. `method` is `card`, `transfer` or `easypay`; `status` is `approved` or `cancelled`; interaction timestamps are server-generated UTC ISO strings. Fee registrations are immutable in v1.

### Import, missing topics and reruns

The Job checks baked CSV bytes against `golden/data.sha256`, then validates **all three input topics before writing**. Each must be an intact partition starting at zero, with either no records or exactly the expected count. Complete topics are skipped; empty ones are imported; partial/unexpected logs fail loudly instead of appending duplicates. The producer is idempotent with all-replica acknowledgements and one in-flight request. Only one input writer is supported (`parallelism: 1`). These topics contain no transactional control records, so their end offsets equal record counts.

Startup topic creation and connections retry instead of exiting with `UNKNOWN_TOPIC_OR_PARTITION`. Background checks recreate deleted topics even when the original producer's startup already passed. Consumer transport/topic failures remove readiness and reconnect/rejoin from the beginning. Before applying new records or becoming ready, each source re-hashes its old prefix from offset zero and compares it with the retained SHA-256 fingerprint. This detects same-name deletion/recreation even if the log has already regrown beyond the old offset before any health poll observes a shrink. Fingerprint state is constant space per partition; no event-ID set is retained. Each admin offset request captures the applied position before issuing the request, so new consumption while its response is in flight cannot be mistaken for truncation. If a source shrinks below that captured offset, source loss is latched for the process: regrowing to the old length cannot clear it. Restore history (reimport/replay for input, a backup for presses), or explicitly acknowledge an experiment reset, then restart the projection. Do not equate “topic exists again” with recovered events. A decode/projection application failure still restarts the process for a clean memory replay, since a partially applied event may have damaged memory.

A crash midway through import is not resumed by guessing a row index. The next import refuses partial input. For a complete local reset, `infra/down.sh` then `infra/up.sh` deletes all history, including presses. To preserve presses, stop projections, inspect/delete only the incomplete input topic, rerun ingest and restart projections. Background creation can recreate it empty; the import barrier still prevents serving incomplete fixture figures. Count validation assumes dedicated input topics and does not detect unauthorized same-count corruption.

The injected ingest Job uses `holdApplicationUntilProxyStarts` and POSTs to local Istio `/quitquitquit` in `finally`, so a classic sidecar does not prevent Job completion.

## Replay, graph repair and readiness

Every projection process uses a fresh consumer group ID, `fromBeginning: true`, and no committed offsets. A reused group with empty memory could skip history ([KafkaJS consumer documentation](https://kafka.js.org/docs/consuming#frombeginning)). Each replica must have the entire projection; manifests use one replica and `Recreate`.

Before consumption, each process captures source end offsets. It advances positions only after applying events and skips repeated offsets within the same partition after successful application. Readiness requires group assignment and reaching every startup end offset, with fixed input barriers of at least 27 nodes, 24 edges and 116,796 ledger records as appropriate. Direct application reads are gated as well as Kubernetes readiness.

* **hierarchy:** replays nodes/edges into Neo4j and Dgraph. Neo4j has an `Acme.id` uniqueness constraint and `MERGE`; Dgraph uses indexed/upsert-protected `acme.id`. Both store child → parent links (`BELONGS_TO` / `acme.parent`). Placeholder nodes allow edge events before registrations. **The hierarchy projection performs the legacy repair:** initialization queries `valueType(n.fee_bp)`; any non-integer stored rate causes deletion of only its `Acme` Neo4j nodes/relationships before replay from Kafka. It does not delete Kafka or Dgraph data. New writes use `neo4j.int(bp)`. Reads require both `INTEGER NOT NULL` and a Neo4j integer object before safe conversion, so FLOAT 330.0 can no longer pass equality with integer 330. Every merchant read queries both stores and compares identity, ancestry and integer fees; disagreement fails loudly. Dgraph schema introspection compares only owned predicates and their types/indexes/directives; `/alter` runs only when they differ ([Dgraph schema queries](https://www.dgraph.io/dql/predicate-indexing/)). HTTP status is checked before parsing JSON, retaining plain-text Envoy errors such as `Dgraph 503: no healthy upstream`.
* **settlement:** replays all rates and ledger rows into empty memory. Approved transactions wait for their rates; cancelled rows advance offsets without contributing figures. Readiness requires all 18 merchant rates, startup barriers and no pending rates. Fees are individually truncated with safe integer arithmetic before daily aggregation, and settlement is two UTC calendar days after the transaction. Periods use transaction months. CSV bytes remain UTF-8/LF with exact ordering and TOTAL rows, including zero totals for empty merchant periods. The largest fee product is `500000 × 350 = 175000000`, safely below `2^53`.
* **counter:** starts at zero and tails ButtonPressed after replay. Its deduplication state is the next offset for the single press partition, with a constant-size SHA-256 state for recovery integrity, held by the shared replay code; there is no UUID set growing with users. Producer idempotence prevents retry duplicates within a session; a repeated event published at a different offset is a distinct log record, not silently deduplicated. Startup with an empty press topic still requires joining the group. No beacon affects totals.
* **portal:** process readiness is independent of downstream availability. Each recognized route checks only the services it reads, with a **2 s cache**, coalesced concurrent checks and a **1 s timeout** per dependency. Index/merchant-list/slash redirect use hierarchy; period-list and figure APIs use settlement; counter API uses counter; merchant landing uses hierarchy + settlement; a period HTML page uses all three. Unknown paths and methods do not fan out. Thus counter replay does not 503 merchant-list or summary APIs. The cached checks use internal probe port 8081; data reads still propagate an upstream 503 as 503, rather than 502.

Publishers and projections check broker metadata in background every 2 s and expire a successful health sample after at most 5 s; readiness does not depend on CONNECT/DISCONNECT events alone. Network request timeouts and polling can delay detection, so readiness is a short cached availability indication, not a proof that the next publish will succeed. No public request performs a broker-health fan-out.

There are no snapshots or external offset tables. Graph loss is recoverable from Kafka; Kafka-volume loss destroys history. A single broker and host do not provide fault tolerance.

### Node 24 and KafkaJS timers (O-9)

This warning is **not request-timeout arithmetic**. KafkaJS 2.2.4 initializes `RequestQueue.throttledUntil = -1` and, even with no pending requests, schedules `setTimeout` with `throttledUntil - Date.now()`. That produces the epoch-sized negative delay observed live; Node 24 warns and clamps it to 1 ms, causing repeated idle scheduling. See the [pinned KafkaJS source](https://github.com/tulios/kafkajs/blob/v2.2.4/src/network/requestQueue/index.js).

The workspace `postinstall` applies an exact, idempotent patch: do not schedule when the pending queue is empty; clamp the remaining delay to zero. It fails if the pinned source changes unexpectedly. The Docker dependency stage copies this patch before `npm ci --omit=dev`, so local and image installs receive it. No dependency or global warning suppression is added. An offline test instantiates the installed queue, verifies no idle timer and rejects any negative delay while requests are pending.

## What a press means now

Only button produces ButtonPressed. It obtains the complete statement from settlement before writing a public 200 with the baseline CSV content type and attachment filename. Listeners precede `writeHead`/`end`; `error`, destroyed response or premature `close` means no event. Only `finish` with `writableFinished` and no stream error permits one UUID event keyed by merchant. Node's [HTTP finish event](https://nodejs.org/docs/latest-v24.x/api/http.html#event-finish_2) means bytes reached the OS, not that the client read them. `end()` alone is insufficient. Graceful shutdown drains active handlers/publications before disconnecting producers.

Two limits remain:

1. **Envoy moves the observable peer.** Node writes to the sidecar, then ingress, then client. A client reset can arrive after Node successfully wrote to Envoy, even if the client received nothing. An immediate reset after complete headers races the writer and has no deterministic 0/1 expectation from client timing alone. Parity uses ordered cases: reset before completing headers (+0), and reset after the write-derived event becomes visible without client reads (+1). A local socket test delays settlement until after reset and checks that the failed write produces no press.
2. **HTTP and Kafka do not commit atomically.** Failure after `finish` but before durable acknowledgement can lose a press. Retry uses the same event and producer session; graceful shutdown drains work, but there is no durable delivery outbox. Publishing earlier would count failed writes. This failure window remains; no exactly-once crash-time claim is made.

Raw-header limits also cross different parsers. Node uses an 8,192-byte limit and five-second header/request timeouts; Envoy adds forwarding headers and its own limits. Malformed or near-limit requests can be rejected at a different hop/status. Parity includes 3,000- and 6,000-character queries, safely within the intended envelope.

## Placement, data-store mesh and probes

Both `acme` and `acme-data` enable sidecar injection. All seven applications and the three stores use `holdApplicationUntilProxyStarts`. A **single mesh-wide STRICT PeerAuthentication**, `infra/mtls.yaml`, rejects plaintext at participating inbound proxies. Auto-mTLS provides outbound encryption; the redundant namespace policy and `ISTIO_MUTUAL` rule, and all three TLS DISABLE rules, are removed. `up.sh` explicitly deletes their old installed objects as well as the old path filters. There is no data-store compromise: S-01 is accepted under P-1.

* **Kafka:** a headless governing Service publishes not-ready addresses so DNS/metadata can bootstrap before readiness. The single broker advertises `kafka-0.kafka.acme-data.svc.cluster.local:9092`; that endpoint is the injected broker Pod, so client metadata never sends traffic outside the mesh. The local KRaft controller binds **127.0.0.1:9093** and is not a Service port. Single-broker self/controller traffic stays local. Inter-workload TCP to 9092 uses sidecar mTLS. Lightweight `bash` exec probes open the real loopback 9092 listener, bypassing proxy interception and avoiding a JVM launch every 15 s. A listening socket is not full broker readiness; startup/admin retries handle leader establishment.
* **Neo4j:** Bolt uses port 7687 through TCP sidecar mTLS. Clients use direct `bolt://` rather than a routing URL advertising other hosts. `enableServiceLinks: false` remains essential: the image would otherwise parse injected `NEO4J_PORT_*` variables as configuration. Its exec probes open loopback Bolt directly, so neither plaintext kubelet traffic nor the proxy alone can satisfy the probe. Authentication remains disabled for the local synthetic database; access now requires mesh transport rather than an exposed plaintext Service.
* **Dgraph:** standalone still runs zero and alpha together, with local internal traffic. Alpha HTTP 8080 passes through the sidecar. Its `/health` HTTP probes are explicitly rewritten through the Istio agent under STRICT, as are the applications' 8081 probes ([Istio probe behavior](https://istio.io/latest/docs/ops/configuration/mesh/app-health-check/)). O-3 is preserved: 3 GiB container limit, **1024 MiB GOMEMLIMIT per Go process**, 256 MiB alpha cache, `GOMAXPROCS=2`. The local admin API is inside the mesh and has no ingress route.

mTLS authenticates/encrypts workload transport; database-level authorization is not supplied by a PeerAuthentication. The disk-copy migration Job has injection disabled because it only mounts two local PVCs and makes no network connections; it is not a database service or a plaintext store-traffic exception.

## Where the mesh changed the contract

**O-4: normalization.** Istio's default `BASE` removed dot segments before routing, so `/m/M001/./2026-07.csv` and `/m/M001/../M001/2026-07.csv` became counted canonical downloads. `meshConfig.pathNormalization.normalization: NONE` is now the **single source** of path normalization. It also leaves repeated slashes and escaped slashes unchanged: slash merging and decoding belong to stronger normalization modes, not `NONE` ([Istio behavior](https://istio.io/latest/docs/ops/best-practices/security/#customize-your-system-on-path-normalization)). The [Istio listener implementation](https://github.com/istio/istio/blob/1.31.2/pilot/pkg/networking/core/listener_builder.go) sets `normalize_path=false`, leaves `merge_slashes=false` and sets escaped slashes to `KEEP_UNCHANGED`. Both redundant `chapter-1-raw-paths` EnvoyFilters are removed. Dot, repeated-slash and escaped-slash spellings therefore remain 404, +0 at every HTTP hop.

**Item 2: absolute form.** One minimal ingress-only EnvoyFilter sets HTTP/1 [`allow_absolute_url: false`](https://www.envoyproxy.io/docs/envoy/v1.35.4/api-v3/config/core/v3/protocol.proto#config-core-v3-http1protocoloptions). It does not override normalization. The codec leaves absolute-form targets intact, and Envoy's connection manager rejects non-relative `:path` with **404** before routing ([Envoy implementation](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_impl.cc)). Both the ingress authority and `evil.example`, on both `.html` and `.csv`, must return 404 with press delta 0, matching Chapter 0. These exact expected statuses still need cluster verification against the installed Envoy.

**Item 2: fragments, README C-12, P-2 (1).** Istio's bootstrap defaults override Envoy fragment rejection with stripping, independently of `NONE` ([Istio bootstrap source](https://github.com/istio/istio/blob/1.31.2/pkg/bootstrap/config.go)). Set `meshConfig.defaultConfig.runtimeValues[envoy.reloadable_features.http_reject_path_with_fragment]="true"` and restart the gateway. Envoy's [fragment handling](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_utility.cc) then returns **400 before routing**. For raw `/m/M001/2026-07.html#frag` and `/m/M001/2026-07.csv#frag`, Chapter 0 returns 404; both chapters count zero. The flag rejects literal `#` anywhere, including `/m/M001/2026-07.{html,csv}?q=x#frag`: Chapter 0 strips the query and returns 200 (CSV +1), while Chapter 1 rejects with 400, +0. This exact difference is registered, not represented as literal parity. Percent-encoded `%23` remains an ordinary escaped spelling and is not this runtime flag's literal-fragment case.

Gateway request-target rejection and bootstrap runtime settings are version-sensitive; the orchestrator must inspect the installed listener/runtime and run the raw parity cases. No code fallback should quietly accept a rewritten CSV if these settings fail.

## Resource budget from the manifests

The following values were regenerated from `infra/k8s/{10-data,30-ingest,40-services}.yaml` plus `infra/istio.yaml`, including sidecar annotation overrides. `istioctl manifest generate -f infra/istio.yaml` was also checked offline with client 1.31.2: istiod and ingress each render one replica with the stated requests/limits and HPA min=max=1. CPU is millicores; memory is MiB. Each row **includes its sidecar**, except istiod/ingress which are already complete containers.

| Workload | CPU request | CPU limit | Memory request | Memory limit |
|---|---:|---:|---:|---:|
| Kafka + proxy | 260m | 1100m | 832 | 1408 |
| Neo4j + proxy | 260m | 850m | 832 | 1664 |
| Dgraph + proxy | 260m | 1100m | 1600 | 3200 |
| hierarchy + proxy | 60m | 350m | 128 | 384 |
| settlement + proxy | 60m | 350m | 128 | 384 |
| button + proxy | 60m | 350m | 128 | 384 |
| counter + proxy | 60m | 350m | 128 | 384 |
| interactions + proxy | 60m | 350m | 128 | 384 |
| portal + proxy | 60m | 350m | 128 | 384 |
| istiod | 100m | 300m | 256 | 512 |
| ingress gateway | 50m | 200m | 128 | 256 |
| **Steady total** | **1290m** | **5650m** | **4416 (4.3125 GiB)** | **9344 (9.125 GiB)** |
| Temporary ingest + proxy | +60m | +300m | +192 | +384 |
| **Total with ingest** | **1350m** | **5950m** | **4608 (4.5 GiB)** | **9728 (9.5 GiB)** |

Every sidecar requests 10m / 64 MiB and limits 100m / 128 MiB. Main containers retain Kafka's 512 MiB heap, Neo4j's 256–512 MiB heap/256 MiB page cache, Dgraph's settings above, and Node's 160 MiB old-space cap. The migration copy Job separately requests 10m / 64 MiB and limits 100m / 128 MiB; Kafka is stopped and ingest has not started while it runs, so it does not raise the totals above the ingest peak.

These container limits fit the **6 CPU / 12 GB VM**. System pods, Docker, kernel and OS need the remaining RAM (about 1.7 GiB if “12 GB” is decimal, 2.5 GiB if the VM uses 12 GiB); requests and limits are budgets, not measured RSS. Actual load bottlenecks still require measurement. Fresh PVC requests are 16 GiB Kafka + 1 GiB Neo4j + 2 GiB Dgraph = **19 GiB** disk; an upgraded environment retains the old 2 GiB Kafka backup as well.

## Bootstrap and recovery

Requires Node 24, npm, core Perl, a running Docker daemon, kind, kubectl and istioctl. No pre-created cluster, installed mesh or pre-pulled image is required. Use the installed istioctl's matching distribution; manifests are hand-written. `up.sh` explicitly targets `kind-shipping-a-button`.

1. Generate/hash-check the ignored fixture outputs and run `npm ci`, tests and typecheck.
2. Create the missing kind cluster using `infra/kind.yaml`.
3. Install/reconcile Istio using `infra/istio.yaml`; apply mesh-wide STRICT `infra/mtls.yaml`; restart/wait for ingress so bootstrap runtime flags take effect.
4. Pull absent pinned images, build applications and load images using `docker save | docker exec ... ctr images import` without `--all-platforms` (O-1).
5. Apply injection-enabled namespaces and the ingress codec filter. Remove previously installed redundant policies, TLS DISABLE rules and both path filters.
6. If upgrading round 1, stop Kafka, copy its old claim into `log-kafka-0` using `15-kafka-volume-migration.yaml`, and retain `data-kafka-0`. The copy marker is written only on success, so interrupted copying can be rerun. Recreate the immutable StatefulSet claim template and convert the old governing Service to headless without deleting history. kind's provisioner cannot expand a bound claim in place.
7. Apply/wait for all stores. After the controller observes a template generation, delete a pod still using its old revision before waiting for rollout. This recovers OrderedReady StatefulSets stuck on a crash-looping prior template (O-2), while retaining volumes.
8. Run/wait for the idempotency-checking ingest Job, apply/restart all applications to pick up fixed local image tags, wait for readiness, then apply ingress routes.

Any failed bootstrap command or rollout/Job timeout prints pod names/status, describes, current and previous container/init-container logs, and pod events for `istio-system`, `acme-data` and `acme` (O-10). The script has not executed in this round; failure diagnostics and live recovery must be exercised by the orchestrator. Bootstrap is a maintenance operation: do not send concurrent button traffic while migrating/restarting.

The hierarchy application, rather than `up.sh`, repairs legacy Neo4j FLOAT rates during initialization and replays them as integers. This makes the repair apply to a normal hierarchy restart as well as a deployment.

## Run and verify

```sh
cd services
npm ci
npm test
npx tsc --noEmit
cd ..
./infra/up.sh
```

Prepare Chapter 0's API output for reference and forward settlement directly in another terminal:

```sh
perl baseline/button.pl build
kubectl --context kind-shipping-a-button -n acme port-forward service/settlement 18080:8080
```

```sh
node tools/parity.ts \
  --base-url http://127.0.0.1:8098 \
  --settlement-url http://127.0.0.1:18080 \
  --downloads 3
```

Port-forwarding is operator/debug access, not an application plaintext exception. Internal statement reads have no press side effect. Historical press counts are allowed: parity compares **110 public JSON endpoints by value**, `/api/counter.json` **by shape only**, then uses total/per-merchant deltas. Do not run concurrent button traffic; the test's successful downloads remain in history and subsequent runs start from that new count.

| Parity case | Expected result | Press delta |
|---|---|---:|
| All 54 internal CSVs and reconstructed summary TSV | Exact golden hashes/bytes | 0 |
| 110 public JSON endpoints | Equal `baseline/out/api` | 0 |
| `/api/counter.json` | Exact field shape and integer types; timestamp is a string | 0 |
| `GET /m/M001` | 301, `Location: /m/M001/` | 0 |
| Three canonical CSV downloads | 200, baseline headers and complete golden bytes | +3 |
| CSV query `?q=` with 3,000 and 6,000 `x` characters | 200 and golden bytes, each | +1 each |
| `/M/M001/2026-07.csv`, `/m/m001/2026-07.csv`, `/m/M001/2026-07.CSV`, `/m/M001/2026-07.csv/` | 404 each | 0 |
| `/m/M999/2026-07.csv`, `/m/M001/2026-13.csv` | 404 each | 0 |
| `/m/M001/./2026-07.csv`, `/m/M001/../M001/2026-07.csv`, `/m//M001/2026-07.csv` | 404 each, sent as raw targets | 0 |
| `/m%2fM001/2026-07.csv`, `/m%2FM001/2026-07.csv`, `/m%5cM001/2026-07.csv` | 404 each | 0 |
| Public `/healthz`, `/readyz` | 404 each | 0 |
| `http://127.0.0.1:8098/m/M001/2026-07.{html,csv}` and `http://evil.example/m/M001/2026-07.{html,csv}` as raw targets | 404 each (use the supplied ingress authority if different) | 0 |
| `/m/M001/2026-07.{html,csv}#frag` as raw targets | 400 each; C-12 records baseline 404 | 0 |
| `/m/M001/2026-07.{html,csv}?q=x#frag` as raw targets | 400 each; C-12 records baseline 200 (CSV +1) | 0 |
| GET on the seven `/i/*` spellings below | 404 each | 0 |
| HEAD or PUT on the same seven spellings | 405 each | 0 |
| POST `{}` to `/i/page-viewed`, `/i/period-selected`, `/i/button-hovered` | 204 each (C-11) | 0 |
| POST to `/i/unknown`, `/i/button-pressed`, `/i/`, `/i/unknown/nested` | 405 each | 0 |
| Reset before completing headers, no reads | No completed statement response | 0 |
| Complete headers, no reads, reset after confirmed write-derived event | Successful server write despite no client reads | +1 |

The seven beacon-path spellings are `/i/page-viewed`, `/i/period-selected`, `/i/button-hovered`, `/i/unknown`, `/i/button-pressed`, `/i/` and `/i/unknown/nested`. With `--downloads 3`, the final **total delta is +6**, all for M001, all other merchant deltas zero. With `--downloads N`, it is `N + 3`. An immediate complete-header reset remains an explicitly unasserted race.

`infra/down.sh` removes Chapter 1 resources and `acme-data`, including the new Kafka claim and any retained migration backup. **It resets all application history.** Cluster, Istio, `acme` and the mesh-wide STRICT policy remain.

## Round-2 review coverage and remaining verification

Offline tests cover golden figures/CSV bytes, integer/date arithmetic, stored Neo4j integer writes and FLOAT detection/rebuild, unchanged Dgraph schemas and plain-text upstream errors, replay barriers/offset deduplication, recovery prefix integrity, concurrent offset sampling, missing-topic creation and retention, KafkaJS timers on Node 24, separated probes, cached readiness/dependency selection, raw `/./` button rejection, failed writes and beacon method ordering. Final local results on Node 24.11.1: **`npm test` 21/21, exit 0; `npx tsc --noEmit` exit 0**. A clean staged production `npm ci --omit=dev` also exited 0 and applied the timer patch. Independent diff review passed after full-client recovery simulations confirmed unchanged-prefix replay, changed-prefix rejection and concurrent offset sampling. YAML parsing, `bash -n`, `git diff --check`, offline Istio validation and manifest rendering passed; these do not replace deployment or verify live sidecar injection.

| Review items | Round-2 response |
|---|---|
| 1 | Neo4j integer writes, stored-type assertions, automatic projection rebuild |
| 2; O-4 | Mesh normalization source, supported codec/runtime rejection, README C-12, raw parity expectations |
| 3 | Separate 8081 probes; public 404; offline port separation test |
| 4 | Baseline method ordering except the registered POST beacon addition C-11 |
| 5; 11 | All stores injected under one STRICT policy; auto-mTLS; no TLS DISABLE rules or redundant path filters |
| 6 | Route-specific cached readiness; no per-request three-service fan-out |
| 7 | Constant-space partition-offset deduplication, no UUID set |
| 8 | Infinite financial/press sources, bounded beacons, 16 GiB claim and lossless upgrade path |
| 9; 10 | Regenerated CPU/memory table including sidecars/control plane; updated deployment status and bootstrap |
| 12; O-5; O-6 | HTTP errors before JSON, schema alter only on actual differences |
| 13; 14 | Preserve upstream 503; background broker health rather than connection events alone |
| 15 | Headless Kafka Service, lightweight loopback exec probes |
| 16 | Execute `/./` test using a raw HTTP request |
| O-1; O-2; O-3 | Preserve live fixes; add StatefulSet revision recovery and safe store probes |
| O-7; O-8; O-9; O-10 | Missing-topic recovery, shape-only counter parity, checked timer patch, pod/log/event diagnostics |

The orchestrator must still verify fresh-cluster bootstrap, repeat bootstrap with retained presses, the old-to-new Kafka PVC copy, Neo4j FLOAT repair on real existing nodes, no repeated Dgraph index rebuild, all store sidecars/STRICT mTLS and rejection of a plaintext client, broker outage/deleted-topic recovery, installed ingress codec/runtime behavior and every parity case above. Resource usage, throughput and the point of failure at 200,001 users remain measurements to be collected.
