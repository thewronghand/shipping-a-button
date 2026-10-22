# Chapter 1 — Architecture, fix round 3

The fixed dashboard now needs seven application contexts, three data stores and a mesh. The figure contract remains [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes), with the comments in [button.pl](../../baseline/button.pl) authoritative. Frozen source and golden files are unchanged.

**Verification status.** Round 2 (`8ab8b44`) is deployed: the Kafka volume was migrated to `log-kafka-0`, `data-kafka-0` was retained, store sidecars/STRICT mTLS were verified and live parity passed. The round-2 review identified ten further findings, addressed by this round-3 working tree. Round 3 passes offline tests and TypeScript checks; its ingress HTTP/1.0 settings, identity policies, Kafka timing/re-join behavior and new parity cases still need the orchestrator's deployment. The 200,001-user experiment and resource/latency measurements remain outstanding. Historical parity does not verify these new changes.

## Context map

```mermaid
flowchart LR
  Browser --> Gateway[Istio ingress]
  Gateway --> Portal[portal: pages and public JSON]
  Gateway --> Button[button: statement delivery and presses]
  Gateway --> Interactions[interactions: hover beacon]
  Portal --> Hierarchy[hierarchy: merchant identity and ancestry]
  Portal --> Settlement[settlement: figures and statement bytes]
  Portal --> Counter[counter: press projection]
  Portal --> Kafka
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
| interactions | Browser hover admission and publication | `POST /i/button-hovered` |
| portal | Presentation, server-observed views/period selections and the FR-5 public API | Hierarchy, settlement and counter reads; page/period publication to Kafka |

Applications serve data on **8080** and `GET /healthz`, `/readyz` on **8081**. Services expose the probe port only for internal mesh readiness reads; ingress routes exclusively to 8080. Public `/healthz` and `/readyz` return 404, including while replaying. The probe listener cannot serve data routes. Istio rewrites kubelet HTTP probes to its local agent; it does not create an application plaintext exception.

Portal retains the baseline page and JSON paths: the existing merchant's 301 from `/m/M001` to `/m/M001/`, HTML meta redirects at `/m/M001/` and `/m/M001/index.html`, and 404s for unknown merchants/periods. CSV delivery bypasses portal. Paths are case-sensitive exact allow-lists, with query strings removed without decoding or normalization. For methods admitted by the ingress codec, the application checks methods before readiness and routing: non-GET baseline requests return 405 even for unknown paths and during replay. Envoy rejects unrecognized/lowercase method tokens earlier with 400 (README C-13).

**Deliberate addition, README C-11 (P-2 (1)).** Only `POST /i/button-hovered` extends S-07's method rule, since the server cannot observe a hover. Valid beacons receive 204; malformed JSON/context receives 400 and oversized bodies 413. GET on every `/i/*` returns 404. For codec-admitted methods, HEAD/PUT/DELETE return 405, and POST on every other path, including `/i/page-viewed`, `/i/period-selected`, `/i/button-pressed`, `/i/` and nested spellings, returns 405 before the readiness gate. Hover beacons never count as presses.

HTML/CSS, links, tables and number formatting retain Chapter 0's rendering. The footer identifies Chapter 1; the counter caption says “event log”. The inline script sends only a button-mouseenter beacon with `navigator.sendBeacon`. Portal publishes `PageViewed` after successfully writing a 200 HTML index, merchant meta-redirect or period page. Only period-page GETs also publish `PeriodSelected`, including direct navigation, reloads and ignored query strings; the GET is the server-observable selection. HTTP 301 slash redirects, JSON APIs, invalid routes, failed writes and non-GETs publish neither event. Context contains merchant/period when present, keys use merchant IDs and IDs/timestamps are generated server-side. Portal has a Kafka publisher and its broker health participates in readiness. Public merchant JSON omits `fee_bp`. Counter JSON retains Chapter 0's shape; `counted_at` is the projection read time instead of the last cron build time.

## Event store and retention decision

Kafka 3.9.1 is one KRaft broker/controller, with one partition and replication factor 1 per topic. Auto topic creation is disabled. Every producing and consuming service explicitly ensures all seven topics at startup, retries unavailable/missing-topic operations, and checks for deleted topics during its background broker-health loop. Retention settings are reapplied at startup so existing round-1 beacon topics also migrate. The ingest Job still normally runs before consumers.

**Explicit Chapter 1 decision:** hierarchy, ledger and press history retain `retention.ms=-1`, `retention.bytes=-1`, `cleanup.policy=delete`. These are the durable replay sources; there is no compaction. The three observational interaction topics retain **24 hours or 256 MiB per partition**, whichever removes closed segments first: `retention.ms=86400000`, `retention.bytes=268435456`. All topics roll segments at **16 MiB or one hour**. The broker checks retention each minute; deletion is asynchronous, so these are not exact hard disk quotas. Beacons are observational records, not inputs to financial or press projections. Chapter 7's audit-retention policy is still future work.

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

Startup topic creation and connections retry instead of exiting with `UNKNOWN_TOPIC_OR_PARTITION`. Background checks recreate deleted topics even when the producer's startup already passed. Each admin offset request captures the applied position before issuing the request, so consumption while its response is in flight cannot be mistaken for truncation. If a source shrinks below that captured offset, source loss is latched for the process: regrowing to the old length cannot clear it. Restore history (reimport/replay for input, a backup for presses), or explicitly acknowledge an experiment reset, then restart the projection. Do not equate “topic exists again” with recovered events. A decode/projection application failure still restarts the process for a clean memory replay, since a partially applied event may have damaged memory.

**Every assignment uses verified replay.** On the first `GROUP_JOIN` and every subsequent one, including KafkaJS-internal re-joins and monitor-initiated reconnects, readiness is cleared, the current applied prefix/fingerprint is snapshotted and every source partition is explicitly sought to offset zero. Previously applied bytes are re-hashed without re-applying effects; only a matching complete prefix permits new records or readiness. A skipped or changed prefix latches failure. Thus same-name deletion/regrowth is checked on every re-join, even when no health poll observed a shrink. Repeated offsets within uninterrupted consumption are skipped only after successful application; that shortcut never replaces re-join verification. Fingerprint state is constant space per partition; the counter's separate bounded ID window is described below.

Kafka requests time out after **30 s**; consumer fetch long-polls wait at most **1 s**, leaving **29 s** for broker scheduling, network and both CPU-limited sidecar hops. Consumer sessions allow **60 s**, with KafkaJS's 3 s heartbeat interval. This replaces the former 5.1 s request deadline around a 5 s poll. Verification intentionally re-reads the prefix on a re-join; stable membership avoids making full replay routine.

A crash midway through import is not resumed by guessing a row index. The next import refuses partial input. For a complete local reset, `infra/down.sh` then `infra/up.sh` deletes all history, including presses. To preserve presses, stop projections, inspect/delete only the incomplete input topic, rerun ingest and restart projections. Background creation can recreate it empty; the import barrier still prevents serving incomplete fixture figures. Count validation assumes dedicated input topics and does not detect unauthorized same-count corruption.

The injected ingest Job uses `holdApplicationUntilProxyStarts` and explicitly requests `sidecar.istio.io/nativeSidecar: "true"`, matching the installed Istio 1.31.2 injection. Its `istio-proxy` is a restartable init container, so Kubernetes terminates it after the application exits. No `/quitquitquit` call or exit environment flag is needed.

## Replay, graph repair and readiness

Every projection process uses a fresh consumer group ID, `fromBeginning: true`, and no committed offsets. A reused group with empty memory could skip history ([KafkaJS consumer documentation](https://kafka.js.org/docs/consuming#frombeginning)). Each replica must have the entire projection; manifests use one replica and `Recreate`.

Before consumption, each process captures source end offsets. It advances positions only after applying events and skips repeated offsets within the same partition after successful application. Readiness requires group assignment, successful prefix verification and reaching every startup end offset. Each consumed fixture topic must have both its latest observed end offset and applied position **exactly** equal to its expected count: 27 nodes, 24 edges and 116,796 ledger records, as appropriate. Settlement depends on nodes/ledger; hierarchy depends on nodes/edges. A shorter source stays unready; an over-complete source latches failure, and an extra record is rejected before projection mutation. End offsets are sampled at startup and on the 2 s broker-health loop; readiness also expires if that loop has not succeeded for 5 s. Direct application reads are gated as well as Kubernetes readiness.

* **hierarchy:** replays nodes/edges into Neo4j and Dgraph. Neo4j has an `Acme.id` uniqueness constraint and `MERGE`; Dgraph uses indexed/upsert-protected `acme.id`. Both store child → parent links (`BELONGS_TO` / `acme.parent`). Placeholder nodes allow edge events before registrations. **The hierarchy projection performs the legacy repair:** initialization queries `valueType(n.fee_bp)`; any non-integer stored rate causes deletion of only its `Acme` Neo4j nodes/relationships before replay from Kafka. It does not delete Kafka or Dgraph data. New writes use `neo4j.int(bp)`. Reads require both `INTEGER NOT NULL` and a Neo4j integer object before safe conversion, so FLOAT 330.0 can no longer pass equality with integer 330. Every merchant read queries both stores and compares identity, ancestry and integer fees; disagreement fails loudly. Dgraph schema introspection compares only owned predicates and their types/indexes/directives; `/alter` runs only when they differ ([Dgraph schema queries](https://www.dgraph.io/dql/predicate-indexing/)). HTTP status is checked before parsing JSON, retaining plain-text Envoy errors such as `Dgraph 503: no healthy upstream`.
* **settlement:** replays all rates and ledger rows into empty memory. Approved transactions wait for their rates; cancelled rows advance offsets without contributing figures. Readiness requires all 18 merchant rates, exact node/ledger counts, startup barriers and no pending rates. Fees are individually truncated with safe integer arithmetic before daily aggregation, and settlement is two UTC calendar days after the transaction. Periods use transaction months. CSV bytes remain UTF-8/LF with exact ordering and TOTAL rows, including zero totals for empty merchant periods. The largest fee product is `500000 × 350 = 175000000`, safely below `2^53`.
* **counter:** starts at zero and tails ButtonPressed after replay. Offset/fingerprint verification prevents re-applying the same log position. A separate LRU set deduplicates **262,144 event IDs** across different offsets and producer sessions. This holds one full 200,001-user cohort plus 62,143 distinct presses of headroom, and bounds retained UUID state independently of total history/users. Every sighting refreshes the ID; only the oldest is evicted at capacity. A retry is deduplicated while fewer than 262,144 other distinct IDs have appeared since its last sighting. Replay uses the same deterministic event order, with no wall-clock expiration. Duplicates beyond that window may count again; this is a bounded retry guarantee, not infinite exactly-once storage. The button generates one UUID after its successful response write; the publisher freezes that wire value once and reuses it on every retry, including after a reconnect resets the idempotent producer session. No beacon affects totals.
* **portal:** process readiness requires its Kafka publisher; it is independent of downstream read availability. Each recognized route checks only the services it reads, with a **2 s cache**, coalesced concurrent checks and a **1 s timeout** per dependency. Index/merchant-list/slash redirect use hierarchy; period-list and figure APIs use settlement; counter API uses counter; merchant landing uses hierarchy + settlement; a period HTML page uses all three. Unknown paths and methods do not fan out. Thus counter replay does not 503 merchant-list or summary APIs. The cached checks use internal probe port 8081; data reads still propagate an upstream 503 as 503, rather than 502.

Publishers and projections check broker metadata in background every 2 s and expire a successful health sample after at most 5 s; readiness does not depend on CONNECT/DISCONNECT events alone. Network request timeouts and polling can delay detection, so readiness is a short cached availability indication, not a proof that the next publish will succeed. No public request performs a broker-health fan-out.

There are no snapshots or external offset tables. Graph loss is recoverable from Kafka; Kafka-volume loss destroys history. A single broker and host do not provide fault tolerance.

### Node 24 and KafkaJS timers (O-9)

This warning is **not request-timeout arithmetic**. KafkaJS 2.2.4 initializes `RequestQueue.throttledUntil = -1` and, even with no pending requests, schedules `setTimeout` with `throttledUntil - Date.now()`. That produces the epoch-sized negative delay observed live; Node 24 warns and clamps it to 1 ms, causing repeated idle scheduling. See the [pinned KafkaJS source](https://github.com/tulios/kafkajs/blob/v2.2.4/src/network/requestQueue/index.js).

The workspace `postinstall` applies an exact, idempotent patch: do not schedule when the pending queue is empty; clamp the remaining delay to zero. It fails if the pinned source changes unexpectedly. The Docker dependency stage copies this patch before `npm ci --omit=dev`, so local and image installs receive it. No dependency or global warning suppression is added. An offline test instantiates the installed queue, verifies no idle timer and rejects any negative delay while requests are pending.

## What a press means now

Only button produces ButtonPressed. It obtains the complete statement from settlement before writing a public 200 with the baseline CSV content type and attachment filename. Listeners precede `writeHead`/`end`; `error`, destroyed response or premature `close` means no event. Only `finish` with `writableFinished` and no stream error permits one UUID event keyed by merchant. Node's [HTTP finish event](https://nodejs.org/docs/latest-v24.x/api/http.html#event-finish_2) means bytes reached the OS, not that the client read them. `end()` alone is insufficient. Graceful shutdown drains active handlers/publications before disconnecting producers.

Two limits remain:

1. **Envoy moves the observable peer.** Node writes to the sidecar, then ingress, then client. A client reset can arrive after Node successfully wrote to Envoy, even if the client received nothing. An immediate reset after complete headers races the writer and has no deterministic 0/1 expectation from client timing alone. Parity uses ordered cases: reset before completing headers (+0), and reset after the write-derived event becomes visible without client reads (+1). A local socket test delays settlement until after reset and checks that the failed write produces no press.
2. **HTTP and Kafka do not commit atomically.** Failure after `finish` but before durable acknowledgement can lose a press. Retry uses the same serialized event ID/value across producer sessions; the bounded counter ID window suppresses retry duplicates. Graceful shutdown drains work, but there is no durable delivery outbox. Publishing earlier would count failed writes. This failure window remains; no exactly-once crash-time claim is made.

Raw-header limits also cross different parsers. Node uses an 8,192-byte limit and five-second header/request timeouts; Envoy adds forwarding headers and its own limits. Malformed or near-limit requests can be rejected at a different hop/status. Parity includes 3,000- and 6,000-character queries, safely within the intended envelope.

## Placement, data-store mesh and probes

Both `acme` and `acme-data` enable sidecar injection. All seven applications and the three stores use `holdApplicationUntilProxyStarts`. A **single mesh-wide STRICT PeerAuthentication**, `infra/mtls.yaml`, rejects plaintext at participating inbound proxies. Auto-mTLS provides outbound encryption; the redundant namespace policy and `ISTIO_MUTUAL` rule, and all three TLS DISABLE rules, are removed. `up.sh` explicitly deletes their old installed objects as well as the old path filters. There is no data-store compromise: S-01 is accepted under P-1.

* **Kafka:** a headless governing Service publishes not-ready addresses so DNS/metadata can bootstrap before readiness. The single broker advertises `kafka-0.kafka.acme-data.svc.cluster.local:9092`; that endpoint is the injected broker Pod, so client metadata never sends traffic outside the mesh. The local KRaft controller binds **127.0.0.1:9093** and is not a Service port. Single-broker self/controller traffic stays local. Inter-workload TCP to 9092 uses sidecar mTLS. Lightweight `bash` exec probes open the real loopback 9092 listener, bypassing proxy interception and avoiding a JVM launch every 15 s. A listening socket is not full broker readiness; startup/admin retries handle leader establishment.
* **Neo4j:** Bolt uses port 7687 through TCP sidecar mTLS. Clients use direct `bolt://` rather than a routing URL advertising other hosts. `enableServiceLinks: false` remains essential: the image would otherwise parse injected `NEO4J_PORT_*` variables as configuration. Its exec probes open loopback Bolt directly, so neither plaintext kubelet traffic nor the proxy alone can satisfy the probe. Application-level authentication stays disabled for local synthetic data; only the hierarchy mesh identity is authorized on Bolt 7687. Browser HTTP 7474 has no allow rule.
* **Dgraph:** standalone still runs zero and alpha together, with local internal traffic. Alpha HTTP 8080 passes through the sidecar. Its `/health` HTTP probes are explicitly rewritten through the Istio agent under STRICT, as are the applications' 8081 probes ([Istio probe behavior](https://istio.io/latest/docs/ops/configuration/mesh/app-health-check/)). O-3 is preserved: 3 GiB container limit, **1024 MiB GOMEMLIMIT per Go process**, 256 MiB alpha cache, `GOMAXPROCS=2`. Application-level authentication stays disabled for local synthetic data. The admin API shares 8080 and is authorized only for the hierarchy mesh identity; there is no ingress route.

Each application, store and the disk-copy Job has its own ServiceAccount (`05-identities.yaml`). Namespace-wide empty ALLOW policies in both `acme` and `acme-data` deny inbound access by default; `25-authorization.yaml` admits only these caller identities and destination ports ([Istio policy semantics](https://istio.io/latest/docs/reference/config/security/authorization-policy/)):

| Destination | Allowed callers | Ports |
|---|---|---|
| Kafka | ingest, hierarchy, settlement, counter, button, interactions, portal in `acme` | 9092 |
| Neo4j | hierarchy | 7687 |
| Dgraph (including `/alter`) | hierarchy | 8080 |
| hierarchy, counter | portal | 8080, 8081 |
| settlement | portal; button | portal: 8080/8081; button: 8080 |
| portal, button, interactions | `istio-system/istio-ingressgateway-service-account` | 8080 |

Portal needs Kafka for server-side view/period events. The ingress gateway's dedicated account comes from the Istio profile. No other workload identity or inbound port is admitted. HTTP methods are checked by the applications, preserving 405 responses; the authorization layer restricts callers and ports. Rewritten kubelet probes reach the local Istio agent, requiring no plaintext policy exception. **Mesh identity is the access control** for the unauthenticated synthetic Neo4j/Dgraph applications; STRICT PeerAuthentication alone would supply no authorization. The disk-copy migration Job has injection disabled because it only mounts two local PVCs and makes no network connections; its dedicated identity has no allow rule.

## Where the mesh changed the contract

**O-4: normalization.** Istio's default `BASE` removed dot segments before routing, so `/m/M001/./2026-07.csv` and `/m/M001/../M001/2026-07.csv` became counted canonical downloads. `meshConfig.pathNormalization.normalization: NONE` is now the **single source** of path normalization. It also leaves repeated slashes and escaped slashes unchanged: slash merging and decoding belong to stronger normalization modes, not `NONE` ([Istio behavior](https://istio.io/latest/docs/ops/best-practices/security/#customize-your-system-on-path-normalization)). The [Istio listener implementation](https://github.com/istio/istio/blob/1.31.2/pilot/pkg/networking/core/listener_builder.go) sets `normalize_path=false`, leaves `merge_slashes=false` and sets escaped slashes to `KEEP_UNCHANGED`. Both redundant `chapter-1-raw-paths` EnvoyFilters are removed. Dot, repeated-slash and escaped-slash spellings therefore remain 404, +0 at every HTTP hop.

**Item 2: absolute form.** One minimal ingress-only EnvoyFilter sets HTTP/1 [`allow_absolute_url: false`](https://www.envoyproxy.io/docs/envoy/v1.39.0/api-v3/config/core/v3/protocol.proto#config-core-v3-http1protocoloptions). It does not override normalization. The codec leaves absolute-form targets intact, and Envoy's connection manager rejects non-relative `:path` with **404** before routing ([Envoy implementation](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_impl.cc)). Both the ingress authority and `evil.example`, on both `.html` and `.csv`, must return 404 with press delta 0, matching Chapter 0. These statuses passed the round-2 cluster parity run; the round-3 ingress changes must preserve them.

**Item 2: fragments, README C-12, P-2 (1).** Istio's bootstrap defaults override Envoy fragment rejection with stripping, independently of `NONE` ([Istio bootstrap source](https://github.com/istio/istio/blob/1.31.2/pkg/bootstrap/config.go)). Set `meshConfig.defaultConfig.runtimeValues[envoy.reloadable_features.http_reject_path_with_fragment]="true"` and restart the gateway. Envoy's [fragment handling](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_utility.cc) then returns **400 before routing**. For raw `/m/M001/2026-07.html#frag` and `/m/M001/2026-07.csv#frag`, Chapter 0 returns 404; both chapters count zero. The flag rejects literal `#` anywhere, including `/m/M001/2026-07.{html,csv}?q=x#frag`: Chapter 0 strips the query and returns 200 (CSV +1), while Chapter 1 rejects with 400, +0. This exact difference is registered, not represented as literal parity. Percent-encoded `%23` remains an ordinary escaped spelling and is not this runtime flag's literal-fragment case.

**HTTP/1 compatibility, README C-13, P-2 (1).** [Istio's version table](https://istio.io/latest/docs/releases/supported-releases/#supported-envoy-versions) maps 1.31.x to Envoy's release/v1.39. The ingress filter now sets `accept_http_10: true` and `default_host_for_http_10: "127.0.0.1:8098"` using the [1.39 protocol options](https://www.envoyproxy.io/docs/envoy/v1.39.0/api-v3/config/core/v3/protocol.proto#config-core-v3-http1protocoloptions). Raw HTTP/1.0 GETs with and without Host must return 200 for the periods API, HTML and CSV; only CSV adds one press, matching Chapter 0.

The same API has no HTTP/1.1 default-authority option. The [1.39 connection manager](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_impl.cc) rejects missing Host before filters/routing; the HTTP/1.0 default does not apply. Even the documented early-header mutation extension runs later, inside [`mutateRequestHeaders`](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_utility.cc), after that Host check. Unknown/lowercase methods are rejected by the codec. Its [versioned protocol schema](https://github.com/envoyproxy/envoy/blob/v1.39.0/api/envoy/config/core/v3/protocol.proto) contains `allow_custom_methods`, but explicitly hides it and marks it work in progress; it is absent from the supported generated API. Header-validator method options do not supply a supported override for this codec path. We retain the observed rejection instead of relying on that hidden field. C-13 enumerates every asserted request form: Host-less HTTP/1.1 periods API/HTML **200/+0 → 400/+0**, CSV **200/+1 → 400/+0**; `FOO` and `get` on CSV or `/missing`, HTTP/1.0 or HTTP/1.1 with Host, **405/+0 → 400/+0**. Those exact raw cases are in parity. This codec boundary qualifies the application's 405 rule.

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

Requires Node 24, npm, core Perl, a running Docker daemon, kind, kubectl and **istioctl 1.31.x**. No pre-created cluster, installed mesh or pre-pulled image is required. The kind node is pinned to `kindest/node:v1.35.8@sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0`, from the [kind v0.33.0 release](https://github.com/kubernetes-sigs/kind/releases/tag/v0.33.0). Existing clusters are retained. `up.sh` checks the client first, checks any existing control plane before installation, and verifies every reported control-plane version after installation before any `kubectl apply`; all must be released 1.31.x versions. On a fresh cluster the checked client installs the missing plane before that verification. Manifests are hand-written; the script explicitly targets `kind-shipping-a-button`.

1. Generate/hash-check the ignored fixture outputs and run `npm ci`, tests and typecheck.
2. Create the missing kind cluster using `infra/kind.yaml`.
3. Install/reconcile Istio using `infra/istio.yaml`; apply mesh-wide STRICT `infra/mtls.yaml`; restart/wait for ingress so bootstrap runtime flags take effect.
4. Pull absent pinned images, build applications and load images using `docker save | docker exec ... ctr images import` without `--all-platforms` (O-1).
5. Apply injection-enabled namespaces, dedicated identities, default-deny/caller authorization policies and the ingress codec filter. Remove previously installed redundant policies, TLS DISABLE rules and both path filters.
6. If upgrading round 1, stop Kafka, copy its old claim into `log-kafka-0` using `15-kafka-volume-migration.yaml`, and retain `data-kafka-0`. The copy marker is written only on success, so interrupted copying can be rerun. Recreate the immutable StatefulSet claim template and convert the old governing Service to headless without deleting history. kind's provisioner cannot expand a bound claim in place.
7. Apply/wait for all stores. After the controller observes a template generation, delete a pod still using its old revision before waiting for rollout. This recovers OrderedReady StatefulSets stuck on a crash-looping prior template (O-2), while retaining volumes.
8. Run/wait for the idempotency-checking ingest Job, apply/restart all applications to pick up fixed local image tags, wait for readiness, then apply ingress routes.

Any failed bootstrap command or rollout/Job timeout prints pod names/status, describes, current and previous container/init-container logs, and pod events for `istio-system`, `acme-data` and `acme` (O-10). The round-2 bootstrap and migration ran successfully. The changed round-3 script and policies have not executed here; version failures, diagnostics and live recovery must be exercised by the orchestrator. Bootstrap is a maintenance operation: do not send concurrent button traffic while migrating/restarting.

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
| Raw `GET /api/periods.json HTTP/1.0`, with and without Host | 200 each | 0 |
| Raw `GET /m/M001/2026-07.html HTTP/1.0`, with and without Host | 200 each | 0 |
| Raw `GET /m/M001/2026-07.csv HTTP/1.0`, with and without Host | 200 and golden bytes each | +1 each |
| Raw `GET /api/periods.json HTTP/1.1` and `GET /m/M001/2026-07.html HTTP/1.1`, without Host | 400 each; C-13 records baseline 200/+0 | 0 |
| Raw `GET /m/M001/2026-07.csv HTTP/1.1`, without Host | 400; C-13 records baseline 200/+1 | 0 |
| Raw `{FOO,get} {/m/M001/2026-07.csv,/missing} HTTP/{1.0,1.1}`, with Host (eight combinations) | 400 each; C-13 records baseline 405/+0 | 0 |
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
| POST `{}` to `/i/button-hovered` | 204 (C-11) | 0 |
| POST to `/i/button-hovered`: `invalid`, `{"merchant_id":"m001"}`, 4,097 `x` bytes | 400, 400, 413 respectively (C-11) | 0 |
| POST to `/i/page-viewed`, `/i/period-selected`, `/i/unknown`, `/i/button-pressed`, `/i/`, `/i/unknown/nested` | 405 each | 0 |
| Reset before completing headers, no reads | No completed statement response | 0 |
| Complete headers, no reads, reset after confirmed write-derived event | Successful server write despite no client reads | +1 |

The seven beacon-path spellings are `/i/page-viewed`, `/i/period-selected`, `/i/button-hovered`, `/i/unknown`, `/i/button-pressed`, `/i/` and `/i/unknown/nested`. With `--downloads 3`, the final **total delta is +8**, all for M001, all other merchant deltas zero. With `--downloads N`, it is `N + 5`. An immediate complete-header reset remains an explicitly unasserted race.

`infra/down.sh` removes Chapter 1 resources, workload identities/authorization policies and `acme-data`, including the new Kafka claim and any retained migration backup. **It resets all application history.** Cluster, Istio, `acme` and the mesh-wide STRICT policy remain.

## Round-3 review coverage and remaining verification

Offline validation on Node 24.11.1: **`npm test` 31/31, exit 0; `npx tsc --noEmit` exit 0**. Tests cover golden figures/CSV/HTML, every-group-join prefix verification (including another re-join mid-verification) and changed/skipped-prefix rejection, concurrent end-offset sampling, exact node/edge/ledger readiness, extra-record rejection before projection mutation, the bounded press-ID window and producer-session retry identity, server-side view/period publication, hover-only admission, and method-before-readiness behavior. YAML parsing, shell syntax, offline Istio validation and profile rendering also pass. Manifest checks confirm all 11 distinct workload identities, 1,232 caller/destination/port combinations and the rendered gateway account. The extracted version gate accepts 1.31.x and rejects incompatible/mixed clients/control planes and missing planes. All 245 baseline/golden file bytes and modification times remain unchanged. No Docker or kubectl command was run in this fix round.

| Round-2 review item | Round-3 response |
|---|---|
| 1 | Enable ingress HTTP/1.0/default Host; check Envoy 1.39 supported options; register exact C-13 exceptions; raw protocol/method parity cases; qualify 405 claims |
| 2 | 30 s request timeout, 1 s long-poll, 60 s sessions; full verified replay after every group join |
| 3 | Synchronous GROUP_JOIN handler snapshots fingerprints and seeks every partition to zero, including internal re-joins; no unverified prefix skipping |
| 4 | Exact input end/applied counts; 262,144-entry LRU press-ID dedupe; stable serialized producer retries |
| 5 | Portal publishes view/period topics from successful HTML GETs; only hover remains a public beacon; C-11 narrowed |
| 6 | Dedicated workload ServiceAccounts; default deny and required caller/port policies in both namespaces; mesh identity controls synthetic graph access |
| 7 | Digest-pinned kind node; client/existing/new control-plane 1.31.x assertions before resource application |
| 8 | Record deployed round-2 parity and retained Kafka migration backup; distinguish pending round-3 deployment |
| 9 | Document native injected sidecars; remove obsolete Job quit call/flag |
| 10 | Method guards before readiness, including rejected POST `/i/*`; offline unready-service tests |

The independent diff review on 2026-10-22 passed with zero findings across all 32 changed files. Tests and typecheck were rerun successfully on the same date; live validation remains pending.

The orchestrator must deploy round 3 and run every parity case above; inspect the ingress listener's HTTP/1.0/default-host/absolute-target settings and bootstrap fragment flag. Exercise fresh/repeat bootstrap, version rejection, native-sidecar Job completion, retained presses and both Kafka PVCs. Verify permitted identity pairs, rejection of unlisted mesh identities and plaintext clients, hierarchy-only graph administration and rewritten probes. Run broker faults (including acknowledgement loss/session reconnect), explicit and internal consumer re-joins, topic deletion/regrowth and over-complete fixture topics; confirm every re-join verifies its prefix and readiness stays closed on corruption. Observe **30+ minutes** without heartbeat evictions, unmatched responses or replay-induced public 503s. Resource usage, throughput and the 200,001-user failure point remain measurements to collect.
