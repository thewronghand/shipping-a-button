# Chapter 1 — Architecture, final cleanup round 6

The fixed dashboard now needs seven application contexts, three data stores and a mesh. The figure contract remains [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes), with the comments in [button.pl](../../baseline/button.pl) authoritative. Frozen source and golden files are unchanged.

**Verification status, 2026-10-22.** Rounds 1–5 are deployed. Round 2 (`8ab8b44`) migrated Kafka to `log-kafka-0` while retaining `data-kafka-0`; round 3 (`2df63ae`) verified identity-policy enforcement, retained history, exact fixture barriers, replay-prefix checks and integer graph rates. **Round 5 passed deployed parity: 174 cases, +22 presses; independent review PASS (0 CRITICAL / 0 HIGH), 2026-10-22.** The round-3 soak ran **35 minutes: 0 non-200 / 1,236 requests, 0 Kafka evictions, 0 unmatched responses, 0 restarts**. Round 5 closed the version, upgrade, header-limit and interim-response gaps. **Round 6 is deployed and verified (2026-10-22): 190 parity cases, +22; delta review PASS.** It rejects a leading empty line, isolates guard host-call failures, makes the Wasm build independent of the checkout path (SHA-256 `579e517a7f932abb7517faa466c0affd92136e7eb7b3bc5165d830d31d1430bd`, reproduced from three different paths) and adds sixteen raw fixtures. A second 35-minute soak with the Wasm guard in place (round 5) recorded **0 non-200 / 1,233 requests, 0 Kafka evictions, 0 unmatched responses, 0 service or gateway restarts**. The 200,001-user experiment and resource/latency measurements remain outstanding.

The required contract boundary is well-formed HTTP/1.x requests (RFC 9112 origin-form with a version): reproduce Chapter 0's status, statement bytes and press delta. Malformed input is not chased byte by byte; it is registered once in README C-14. Oversized headers and unsupported explicit versions are well-formed contract inputs, not malformed-input exceptions. Existing C-11–C-13 remain registered. Later chapters follow this same boundary.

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

### Reference arithmetic for later chapters

Amounts, per-transaction fees, payouts, daily figures and period totals are **BigInt integer minor units** throughout the TypeScript services. CSV amounts are parsed directly from decimal text into BigInt. Basis points and nonmonetary counts remain validated nonnegative safe integers; the rate is converted to BigInt before multiplying money. Fee calculation is `amount * BigInt(fee_bp) / 10000n`: nonnegative integer division truncates each transaction's fee before aggregation. Payout is `amount - fee`; no money calculation or sum uses Number, floating point or a safe-integer ceiling. Date and period rules are unchanged.

Kafka and every internal/public JSON response retain **unquoted JSON integer numbers**. Node 24's `JSON.rawJSON` serializes a BigInt's decimal text directly; the parser reviver recovers money fields from their original source tokens, never from a rounded Number. `amount`, `fee` and `payout` therefore remain exact even beyond `2^53 - 1`; counts, rates and strings retain their existing wire types. Portal uses the same parser/serializer between services and formats BigInt directly for HTML. The 54 golden CSV hashes and summary TSV bytes, all summary/daily JSON values and baseline HTML figures remain the reference for subsequent language/runtime changes.

**Ordering for later chapters:** sort merchant IDs, ISO dates and periods in ascending code-unit order (`<` / `>` or the default string sort), with no locale collation or case folding. These keys are ASCII, so this is identical to Chapter 0's byte-wise Perl `cmp`. Preserve that ASCII byte order across languages; introducing non-ASCII order keys requires an explicit portable encoding/order rule, rather than a host locale default.

### Import, missing topics and reruns

The Job checks baked CSV bytes against `golden/data.sha256`, then validates **all three input topics before writing**. Each must be an intact partition starting at zero, with either no records or exactly the expected count. Complete topics are skipped; empty ones are imported; partial/unexpected logs fail loudly instead of appending duplicates. The producer is idempotent with all-replica acknowledgements and one in-flight request. Only one input writer is supported (`parallelism: 1`). These topics contain no transactional control records, so their end offsets equal record counts.

Startup topic creation and connections retry instead of exiting with `UNKNOWN_TOPIC_OR_PARTITION`. Background checks recreate deleted topics even when the producer's startup already passed. Each admin offset request captures the applied position before issuing the request, so consumption while its response is in flight cannot be mistaken for truncation. If a source shrinks below that captured offset, source loss is latched for the process: regrowing to the old length cannot clear it. Restore history (reimport/replay for input, a backup for presses), or explicitly acknowledge an experiment reset, then restart the projection. Do not equate “topic exists again” with recovered events. Decode failures and non-store projection failures still restart the process for a clean memory replay, since a partially applied event may have damaged memory. Hierarchy's idempotent store writes instead retry the same event with backoff, without advancing its Kafka position until both writes succeed.

**Every assignment uses verified replay.** On the first `GROUP_JOIN` and every subsequent one, including KafkaJS-internal re-joins and monitor-initiated reconnects, readiness is cleared, the current applied prefix/fingerprint is snapshotted and every source partition is explicitly sought to offset zero. Previously applied bytes are re-hashed without re-applying effects; only a matching complete prefix permits new records or readiness. A skipped or changed prefix latches failure. Thus same-name deletion/regrowth is checked on every re-join, even when no health poll observed a shrink. Repeated offsets within uninterrupted consumption are skipped only after successful application; that shortcut never replaces re-join verification. Fingerprint state is constant space per partition; the counter's separate bounded ID window is described below.

Kafka requests time out after **30 s**; consumer fetch long-polls wait at most **1 s**, leaving **29 s** for broker scheduling, network and both CPU-limited sidecar hops. Consumer sessions allow **60 s**, with KafkaJS's 3 s heartbeat interval. This replaces the former 5.1 s request deadline around a 5 s poll. Verification intentionally re-reads the prefix on a re-join; stable membership avoids making full replay routine.

A crash midway through import is not resumed by guessing a row index. The next import refuses partial input. For a complete local reset, `infra/down.sh` then `infra/up.sh` deletes all history, including presses. To preserve presses, stop projections, inspect/delete only the incomplete input topic, rerun ingest and restart projections. Background creation can recreate it empty; the import barrier still prevents serving incomplete fixture figures. Count validation assumes dedicated input topics and does not detect unauthorized same-count corruption.

The injected ingest Job uses `holdApplicationUntilProxyStarts` and explicitly requests `sidecar.istio.io/nativeSidecar: "true"`, matching the installed Istio 1.31.2 injection. Its `istio-proxy` is a restartable init container, so Kubernetes terminates it after the application exits. No `/quitquitquit` call or exit environment flag is needed.

## Replay, graph repair and readiness

Every projection process uses a fresh consumer group ID, `fromBeginning: true`, and no committed offsets. A reused group with empty memory could skip history ([KafkaJS consumer documentation](https://kafka.js.org/docs/consuming#frombeginning)). Each replica must have the entire projection; manifests use one replica and `Recreate`.

Before consumption, each process captures source end offsets. It advances positions only after applying events and skips repeated offsets within the same partition after successful application. Readiness requires group assignment, successful prefix verification and reaching every startup end offset. Each consumed fixture topic must have both its latest observed end offset and applied position **exactly** equal to its expected count: 27 nodes, 24 edges and 116,796 ledger records, as appropriate. Settlement depends on nodes/ledger; hierarchy depends on nodes/edges. A shorter source stays unready; an over-complete source latches failure, and an extra record is rejected before projection mutation. End offsets are sampled at startup and on the 2 s broker-health loop; readiness also expires if that loop has not succeeded for 5 s. Direct application reads are gated as well as Kubernetes readiness.

* **hierarchy:** replays nodes/edges into Neo4j and Dgraph. Neo4j has an `Acme.id` uniqueness constraint and `MERGE`; Dgraph uses indexed/upsert-protected `acme.id`. Both store child → parent links (`BELONGS_TO` / `acme.parent`). Placeholder nodes allow edge events before registrations. **The hierarchy projection performs the legacy repair:** initialization queries `valueType(n.fee_bp)`; any non-integer stored rate causes deletion of only its `Acme` Neo4j nodes/relationships before replay from Kafka. It does not delete Kafka or Dgraph data. New writes use `neo4j.int(bp)`. Reads require both `INTEGER NOT NULL` and a Neo4j integer object before safe conversion, so FLOAT 330.0 can no longer pass equality with integer 330. Every merchant read queries both stores and compares identity, ancestry and integer fees; disagreement fails loudly. Dgraph schema introspection compares only owned predicates and their types/indexes/directives; `/alter` runs only when they differ ([Dgraph schema queries](https://www.dgraph.io/dql/predicate-indexing/)). HTTP status is checked before parsing JSON, retaining plain-text Envoy errors such as `Dgraph 503: no healthy upstream`.
* **settlement:** replays all rates and ledger rows into empty memory. Approved transactions wait for their rates; cancelled rows advance offsets without contributing figures. Readiness requires all 18 merchant rates, exact node/ledger counts, startup barriers and no pending rates. Fees use the BigInt arithmetic model above; settlement is two UTC calendar days after the transaction. Periods use transaction months. CSV bytes remain UTF-8/LF with exact ordering and TOTAL rows, including zero totals for empty merchant periods.
* **counter:** starts at zero and tails ButtonPressed after replay. Offset/fingerprint verification prevents re-applying the same log position. A separate LRU set deduplicates **262,144 event IDs** across different offsets and producer sessions. This holds one full 200,001-user cohort plus 62,143 distinct presses of headroom, and bounds retained UUID state independently of total history/users. Every sighting refreshes the ID; only the oldest is evicted at capacity. A retry is deduplicated while fewer than 262,144 other distinct IDs have appeared since its last sighting. Replay uses the same deterministic event order, with no wall-clock expiration. Duplicates beyond that window may count again; this is a bounded retry guarantee, not infinite exactly-once storage. The button generates one UUID after its successful response write; the publisher freezes that wire value once and reuses it on every retry, including after a reconnect resets the idempotent producer session. No beacon affects totals.
* **portal:** process readiness requires its Kafka publisher; it is independent of downstream read availability. Each recognized route checks only the services it reads, with a **2 s cache**, coalesced concurrent checks and a **1 s timeout** per dependency. Index/merchant-list/slash redirect use hierarchy; period-list and figure APIs use settlement; counter API uses counter; merchant landing uses hierarchy + settlement; a period HTML page uses all three. Unknown paths and methods do not fan out. Thus counter replay does not 503 merchant-list or summary APIs. The cached checks use internal probe port 8081; data reads still propagate an upstream 503 as 503, rather than 502.

Publishers and projections check broker metadata in background every 2 s and expire a successful health sample after at most 5 s; readiness does not depend on CONNECT/DISCONNECT events alone. Network request timeouts and polling can delay detection, so readiness is a short cached availability indication, not a proof that the next publish will succeed. No public request performs a broker-health fan-out.

Hierarchy initialization and every projection write retry with exponential backoff from **250 ms to 5 s**, capped thereafter. Repeating an event is safe after either store already accepted it (`MERGE` / indexed upsert); it is not marked applied until both finish. The retry loop heartbeats Kafka between attempts. Probes start before initialization, so a store outage leaves liveness available and readiness closed. Readiness additionally caches cheap count queries for **2 s**: both graphs must answer with exactly **27 nodes and 24 parent edges**. An unavailable or emptied store closes readiness and application reads instead of returning projection data as Ready. After graph-volume loss, restore the store/schema and restart hierarchy to replay Kafka; count checks do not themselves rebuild a lost projection.

There are no snapshots or external offset tables. Graph loss is recoverable from Kafka; Kafka-volume loss destroys history. A single broker and host do not provide fault tolerance. Public error bodies are terse (`not found`, `bad gateway`, `internal error`, `unavailable`); upstream addresses, store errors and projection disagreement details appear only in logs.

### Node 24 and KafkaJS timers (O-9)

This warning is **not request-timeout arithmetic**. KafkaJS 2.2.4 initializes `RequestQueue.throttledUntil = -1` and, even with no pending requests, schedules `setTimeout` with `throttledUntil - Date.now()`. That produces the epoch-sized negative delay observed live; Node 24 warns and clamps it to 1 ms, causing repeated idle scheduling. See the [pinned KafkaJS source](https://github.com/tulios/kafkajs/blob/v2.2.4/src/network/requestQueue/index.js).

The workspace `postinstall` applies an exact, idempotent patch: do not schedule when the pending queue is empty; clamp the remaining delay to zero. It fails if the pinned source changes unexpectedly. The Docker dependency stage copies this patch before `npm ci --omit=dev`, so local and image installs receive it. No dependency or global warning suppression is added. An offline test instantiates the installed queue, verifies no idle timer and rejects any negative delay while requests are pending.

*Chapter 4: there is no Dockerfile. Bun's install still applies this patch through the workspace `postinstall`; the images take KafkaJS from Bazel's rules_js tree, which applies the same change from `services/patches/kafkajs@2.2.4.patch`, and `tools/kafkajs-patch.test.ts` requires the two to give identical bytes. See [Chapter 4](chapter-4.md#two-lockfiles).*

*Chapter 5: the Rust services no longer run KafkaJS; they use librdkafka through rdkafka. portal-next still publishes its beacons (`PageViewed`, `PeriodSelected`) with KafkaJS through the TypeScript kernel, so the patch and its test stay; `tools/contract-golden.ts` also writes the kernel's topic settings into the contract both kernels are checked against. See [Chapter 5](chapter-5.md#the-kernel-and-the-services).*

## What a press means now

Application code assigns ButtonPressed publication only to button; Kafka topic authorization does not enforce that ownership (see the identity table below). Button obtains the complete statement from settlement before writing a public 200 with the baseline CSV content type and attachment filename. Listeners precede `writeHead`/`end`; `error`, destroyed response or premature `close` means no event. Only `finish` with `writableFinished` and no stream error permits one UUID event keyed by merchant. Node's [HTTP finish event](https://nodejs.org/docs/latest-v24.x/api/http.html#event-finish_2) means bytes reached the OS, not that the client read them. `end()` alone is insufficient. Graceful shutdown drains active handlers/publications before disconnecting producers, subject to the deadline below.

Two limits remain:

1. **Envoy moves the observable peer.** Node writes to the sidecar, then ingress, then client. A client reset can arrive after Node successfully wrote to Envoy, even if the client received nothing. An immediate reset after complete headers races the writer and has no deterministic 0/1 expectation from client timing alone. Parity uses ordered cases: reset before completing headers (+0), and reset after the write-derived event becomes visible without client reads (+1). A local socket test delays settlement until after reset and checks that the failed write produces no press.
2. **HTTP and Kafka do not commit atomically.** The loss window starts at successful HTTP `finish` and ends at Kafka's durable acknowledgement. A crash, SIGKILL or broker outage spanning termination can lose a press even though the client already received the CSV. Retry uses the same frozen event ID/value across producer sessions; the bounded counter ID window suppresses retry duplicates. There is no durable delivery outbox; publishing earlier would count failed writes.

On SIGINT/SIGTERM, publisher readiness closes and a **single ten-second publication deadline starts before HTTP close/drain**. Already admitted handlers may publish within that remaining time. At the deadline, abortable waits settle even if `producer.send` or metadata recovery is hung; no new retry starts. Every unresolved or later event logs `Lost event acknowledgement at shutdown` with its exact `event_id`, topic and `delivery: "unknown; event may be lost"`. Kafka might already have accepted an unacknowledged record, so this is a list for reconciliation, not proof of non-delivery. Normal-operation retries remain unbounded while the process lives. HTTP shutdown retains its **20-second hard process deadline** for all drain/cleanup work; abrupt termination before logging can still lose both the event and this diagnostic. The same bounded shutdown applies to portal/hover publications. Offline tests exercise hung sends, hung recovery, acknowledgement within grace and events finishing after the deadline; broker-outage/SIGTERM verification remains a cluster task.

The ingress and application both enforce one request per connection. Envoy's [`max_requests_per_connection: 1`](https://www.envoyproxy.io/docs/envoy/v1.39.0/api-v3/config/core/v3/protocol.proto#config-core-v3-httpprotocoloptions) disables downstream keep-alive; the inbound sidecar uses it too. Node admits only the first request on a socket before any asynchronous readiness check and replies with `Connection: close`. This guards the sidecar→app hop as well as ingress; sending three CSV requests in a pipeline or attempting sequential keep-alive must produce one 200 and one press, then close. `maxRequestsPerSocket` alone would generate extra 503 replies to pipelined requests, so the application admission guard discards subsequent dispatches instead.

Ingress [`request_headers_timeout: 5s`](https://www.envoyproxy.io/docs/envoy/v1.39.0/api-v3/extensions/filters/network/http_connection_manager/v3/http_connection_manager.proto#extensions-filters-network-http-connection-manager-v3-httpconnectionmanager) returns 408 for an incomplete header block. Round 5 lowers ingress `max_request_headers_kb` from 16 to **8**. Forwarding overhead is reserved only at inbound sidecars (**24 KiB**) and Node (**32 KiB**). Both Envoy hops permit 8,192 header fields so the default 100-field limit cannot reject small well-formed blocks. Node retains five-second header/request timeouts. Gateway 431 local replies map to 400. The exact raw byte guard and Balsa accounting are described below; oversized headers are removed from C-14.

## Placement, data-store mesh and probes

Both `acme` and `acme-data` enable sidecar injection. All seven applications and the three stores use `holdApplicationUntilProxyStarts`. A **single mesh-wide STRICT PeerAuthentication**, `infra/mtls.yaml`, rejects plaintext at participating inbound proxies. Auto-mTLS provides outbound encryption; the redundant namespace policy and `ISTIO_MUTUAL` rule, and all three TLS DISABLE rules, are removed. `up.sh` explicitly deletes their old installed objects as well as the old path filters. There is no data-store compromise: S-01 is accepted under P-1.

* **Kafka:** a headless governing Service publishes not-ready addresses so DNS/metadata can bootstrap before readiness. The single broker advertises `kafka-0.kafka.acme-data.svc.cluster.local:9092`; that endpoint is the injected broker Pod, so client metadata never sends traffic outside the mesh. The local KRaft controller binds **127.0.0.1:9093** and is not a Service port. Single-broker self/controller traffic stays local. Inter-workload TCP to 9092 uses sidecar mTLS. Lightweight `bash` exec probes open the real loopback 9092 listener, bypassing proxy interception and avoiding a JVM launch every 15 s. A listening socket is not full broker readiness; startup/admin retries handle leader establishment.
* **Neo4j:** Bolt uses port 7687 through TCP sidecar mTLS. Clients use direct `bolt://` rather than a routing URL advertising other hosts. `enableServiceLinks: false` remains essential: the image would otherwise parse injected `NEO4J_PORT_*` variables as configuration. Its exec probes open loopback Bolt directly, so neither plaintext kubelet traffic nor the proxy alone can satisfy the probe. Application-level authentication stays disabled for local synthetic data; only the hierarchy mesh identity is authorized on Bolt 7687. Browser HTTP 7474 has no allow rule.
* **Dgraph:** standalone still runs zero and alpha together, with local internal traffic. Alpha HTTP 8080 passes through the sidecar. Its `/health` HTTP probes are explicitly rewritten through the Istio agent under STRICT, as are the applications' 8081 probes ([Istio probe behavior](https://istio.io/latest/docs/ops/configuration/mesh/app-health-check/)). O-3 is preserved: 3 GiB container limit, **1024 MiB GOMEMLIMIT per Go process**, 256 MiB alpha cache, `GOMAXPROCS=2`. Application-level authentication stays disabled for local synthetic data. The admin API shares 8080 and is authorized only for the hierarchy mesh identity; there is no ingress route.

Each application, store and the disk-copy Job has its own ServiceAccount (`05-identities.yaml`). All 11 dedicated accounts and their pod templates set `automountServiceAccountToken: false`; no application requires Kubernetes API access. Istio retains its explicitly projected identity token for mTLS. Namespace-wide empty ALLOW policies in both `acme` and `acme-data` deny inbound access by default; `25-authorization.yaml` admits only these caller identities and destination ports ([Istio policy semantics](https://istio.io/latest/docs/reference/config/security/authorization-policy/)):

| Destination | Allowed callers | Ports |
|---|---|---|
| Kafka | ingest, hierarchy, settlement, counter, button, interactions, portal in `acme`; connection authorization only, no topic ACLs | 9092 |
| Neo4j | hierarchy | 7687 |
| Dgraph (including `/alter`) | hierarchy | 8080 |
| hierarchy, counter | portal | 8080, 8081 |
| settlement | portal; button | portal: 8080/8081; button: 8080 |
| portal, button, interactions | `istio-system/istio-ingressgateway-service-account` | 8080 |

Portal needs Kafka for server-side view/period events. The ingress gateway's dedicated account comes from the Istio profile. No other workload identity or inbound port is admitted. HTTP methods are checked by the applications, preserving 405 responses; the authorization layer restricts callers and ports. Rewritten kubelet probes reach the local Istio agent, requiring no plaintext policy exception. **Mesh identity is the access control** for the unauthenticated synthetic Neo4j/Dgraph applications; STRICT PeerAuthentication alone would supply no authorization. The disk-copy migration Job has injection disabled because it only mounts two local PVCs and makes no network connections; its dedicated identity has no allow rule.

**Kafka topic ownership is code-enforced only.** All seven allowed identities can connect to 9092; the broker has no SASL/topic ACL authorizer. Portal or interactions could publish a forged ButtonPressed record if their code were changed or compromised. Mesh mTLS and the TCP authorization policy do not inspect topic names. The identity table therefore describes connection rights, not broker-enforced producer/consumer roles. Topic authorization remains outside this chapter's implemented protection.

## Where the mesh changed the contract

**O-4: normalization.** Istio's default `BASE` removed dot segments before routing, so `/m/M001/./2026-07.csv` and `/m/M001/../M001/2026-07.csv` became counted canonical downloads. `meshConfig.pathNormalization.normalization: NONE` is now the **single source** of path normalization. It also leaves repeated slashes and escaped slashes unchanged: slash merging and decoding belong to stronger normalization modes, not `NONE` ([Istio behavior](https://istio.io/latest/docs/ops/best-practices/security/#customize-your-system-on-path-normalization)). The [Istio listener implementation](https://github.com/istio/istio/blob/1.31.2/pilot/pkg/networking/core/listener_builder.go) sets `normalize_path=false`, leaves `merge_slashes=false` and sets escaped slashes to `KEEP_UNCHANGED`. Both redundant `chapter-1-raw-paths` EnvoyFilters are removed. Dot, repeated-slash and escaped-slash spellings therefore remain 404, +0 at every HTTP hop.

**Item 2: absolute form.** The ingress EnvoyFilter sets HTTP/1 [`allow_absolute_url: false`](https://www.envoyproxy.io/docs/envoy/v1.39.0/api-v3/config/core/v3/protocol.proto#config-core-v3-http1protocoloptions). It does not override normalization. The codec leaves absolute-form targets intact, and Envoy's connection manager rejects non-relative `:path` with **404** before routing ([Envoy implementation](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_impl.cc)). Both the ingress authority and `evil.example`, on both `.html` and `.csv`, return 404 with press delta 0, matching Chapter 0 in deployed rounds 2–5.

**Item 2: fragments, README C-12, P-2 (1).** Istio's bootstrap defaults override Envoy fragment rejection with stripping, independently of `NONE` ([Istio bootstrap source](https://github.com/istio/istio/blob/1.31.2/pkg/bootstrap/config.go)). Set `meshConfig.defaultConfig.runtimeValues[envoy.reloadable_features.http_reject_path_with_fragment]="true"` and restart the gateway. Envoy's [fragment handling](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_utility.cc) then returns **400 before routing**. For raw `/m/M001/2026-07.html#frag` and `/m/M001/2026-07.csv#frag`, Chapter 0 returns 404; both chapters count zero. The flag rejects literal `#` anywhere, including `/m/M001/2026-07.{html,csv}?q=x#frag`: Chapter 0 strips the query and returns 200 (CSV +1), while Chapter 1 rejects with 400, +0. This exact difference is registered, not represented as literal parity. Percent-encoded `%23` remains an ordinary escaped spelling and is not this runtime flag's literal-fragment case.

**HTTP/1 compatibility, README C-13, P-2 (1).** [Istio's version table](https://istio.io/latest/docs/releases/supported-releases/#supported-envoy-versions) maps 1.31.x to Envoy's release/v1.39. The ingress filter now sets `accept_http_10: true` and `default_host_for_http_10: "127.0.0.1:8098"` using the [1.39 protocol options](https://www.envoyproxy.io/docs/envoy/v1.39.0/api-v3/config/core/v3/protocol.proto#config-core-v3-http1protocoloptions). Raw HTTP/1.0 GETs with and without Host must return 200 for the periods API, HTML and CSV; only CSV adds one press, matching Chapter 0.

The same API has no HTTP/1.1 default-authority option. The [1.39 connection manager](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_impl.cc) rejects missing Host before filters/routing; the HTTP/1.0 default does not apply. Even the documented early-header mutation extension runs later, inside [`mutateRequestHeaders`](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_utility.cc), after that Host check. Unknown/lowercase methods are rejected by the codec. Its [versioned protocol schema](https://github.com/envoyproxy/envoy/blob/v1.39.0/api/envoy/config/core/v3/protocol.proto) contains `allow_custom_methods`, but explicitly hides it and marks it work in progress; it is absent from the supported generated API. Header-validator method options do not supply a supported override for this codec path. We retain the observed rejection instead of relying on that hidden field. C-13 enumerates every asserted request form: Host-less HTTP/1.1 periods API/HTML **200/+0 → 400/+0**, CSV **200/+1 → 400/+0**; `FOO` and `get` on CSV or `/missing`, HTTP/1.0 or HTTP/1.1 with Host, **405/+0 → 400/+0**. Those exact raw cases are in parity. This codec boundary qualifies the application's 405 rule.

Gateway request-target rejection and bootstrap runtime settings are version-sensitive; the orchestrator must inspect the installed listener/runtime and run the raw parity cases. No code fallback should quietly accept a rewritten CSV if these settings fail.

### Round-5 ingress envelope

**Explicit versions.** With `accept_http_10`, Envoy's [1.39 codec maps every non-1.1 version to Http10](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/http1/codec_impl.cc#L844). Neither HTTP Lua's protocol accessor nor a header validator can recover the original token. Disabling HTTP/1.0 would break its required 200/+1 behavior. A supported pre-codec solution exists: Istio 1.31.2 [builds the network Wasm filter and V8 runtime](https://github.com/istio/proxy/blob/1.31.2/bazel/extension_config/extensions_build_config.bzl#L200). `20-mesh.yaml` inserts that filter immediately before the gateway's HTTP connection manager on port 8080. Its streaming raw guard rejects every single-digit `HTTP/d.d` version except 1.0/1.1, including 1.2, 1.9, 2.0 and explicit 0.9, before routing. All return **400/+0**, as Chapter 0 does; no version exception is registered. Version-less malformed input retains its existing C-14 behavior.

The guard source is [http1-guard.rs](../../infra/envoy/http1-guard.rs), a small infrastructure Wasm module using the raw Proxy-Wasm 0.2.1 ABI with no crate dependencies. Application services remain TypeScript on Node 24 with type stripping. The module is embedded as `inline_bytes` in the hand-written EnvoyFilter; deployment needs no compiler or module download. From the repository root, the reproducible-build command is `node tools/build-http1-guard.ts`, using Rust 1.96.0 and its `wasm32-unknown-unknown` target. The builder passes `--remap-path-prefix=<repo root>=.` to rustc. The round-6 decoded payload SHA-256 is **`579e517a7f932abb7517faa466c0affd92136e7eb7b3bc5165d830d31d1430bd`**; rebuilding from a different absolute checkout path produced identical bytes. `grep -aF '/Users/'` on the decoded payload returned exit 1 with no matches. The offline Node suite instantiates the actual embedded bytes, checks all 100 version tokens on API/HTML/CSV, fragmented lines, interleaved connections and boundary sizes. It does not substitute for testing the updated Envoy host ABI live.

*Chapter 4: `tools/build-http1-guard.ts` is gone. rules_rust builds the guard, `bazel test //...` fails if the committed payload differs from that build, and `bazel run //:http1_guard_yaml` rewrites it. The source path recorded in the binary lost its leading `./`, so 223 of the 21,527 bytes differ: SHA-256 `78e1b1669fcba1a23a9701d2f90482064388c9a90f164e997b6708fb0ad1a4fa`. See [The Wasm guard](chapter-4.md#the-wasm-guard).*

The guard passes partial headers straight through, preserving HCM's five-second timer and one-request-per-connection rule. It keeps per-connection parsing state only until the first complete head and frees it on connection deletion; a missing entry is treated as already complete. A rejected chunk is replaced with invalid NUL syntax using [Envoy's supported downstream-buffer replacement ABI](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/extensions/common/wasm/context.cc#L144); the following HCM emits its normal framed 400 local reply. Round 6 also rejects a leading empty line, including fragmented CRLF, so it cannot disable subsequent version inspection: API/HTML/CSV return **400/+0**, matching Chapter 0 (error bodies may differ; C-14). Non-zero buffer host statuses call [`proxy_close_stream(DOWNSTREAM)`](https://github.com/proxy-wasm/spec/tree/main/abi-versions/v0.2.1#proxy_close_stream) and keep only that connection paused across later callbacks without panicking or aborting the VM, even if the close call fails. VM failure remains fail-closed. No rejected request can reach the button handler.

**8,192 raw bytes, no residual band.** The previous explanation based only on HeaderMap sizes was wrong. Envoy [passes the KiB limit to Balsa](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/http1/codec_impl.cc#L537), which [sets its raw framer limit](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/http1/balsa_parser.cc#L185). The [pinned QUICHE framer](https://github.com/google/quiche/blob/02cb2a7d57669ee66cffaefb5f57a2410b755205/quiche/balsa/balsa_frame.cc#L1068) counts the request line, header syntax/whitespace and terminating blank line; a completed 8,192-byte head fits, 8,193 does not. The network guard independently counts those raw bytes, excluding body and subsequent pipelined requests. Round-5 deployed parity confirmed the offline guard and frozen-parser results at 8,191/8,192/8,193/8,194/12,000/32,768, plus 8,192 bytes carried in the query: **200 through 8,192; 400/+0 above it**, with no oversized-admission residual. Round 6 must preserve these boundaries.

**Upgrades.** Both ingress and inbound HTTP codecs set [`ignore_http_11_upgrade`](https://github.com/envoyproxy/envoy/blob/v1.39.0/api/envoy/config/core/v3/protocol.proto#L529) to a regex matching all tokens. The codec removes Upgrade and the Connection upgrade token before Istio can select its websocket upgrade chain. This handles `websocket` and arbitrary `foo` equally: API/HTML 200/+0 with their normal bodies; CSV 200/+1 with golden bytes. Merely disabling `upgrade_configs` would reject upgrades instead of serving the baseline response.

**Expect.** Both HCM patches set `proxy_100_continue: true` and use `early_header_mutation_extensions` to remove Expect. [Automatic 100 replies precede header mutation](https://github.com/envoyproxy/envoy/blob/v1.39.0/source/common/http/conn_manager_impl.cc#L1431), so the proxy flag is necessary as well as removal. The early mutation extension is [included in Istio 1.31.2](https://github.com/istio/proxy/blob/1.31.2/bazel/extension_config/extensions_build_config.bzl#L443). No Expect header reaches Node; parity demands exactly one final 200 response with the normal body, API/HTML +0 and CSV +1.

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

Requires Node 24, npm, core Perl, a running Docker daemon, kind, kubectl and **istioctl 1.31.2**. No pre-created cluster, installed mesh or pre-pulled image is required. The kind node is pinned to `kindest/node:v1.35.8@sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0`, from the [kind v0.33.0 release](https://github.com/kubernetes-sigs/kind/releases/tag/v0.33.0). Existing clusters are retained. `up.sh` checks the client first, checks any existing control plane before installation, and verifies every reported control-plane version after installation before any `kubectl apply`; all must be exactly 1.31.2. On a fresh cluster the checked client installs the missing plane before that verification. After all rollouts it also requires the ingress, three stores and six application proxies to report **exactly 1.31.2** in `dataPlaneVersion`, rejecting absent or mismatched proxies and any other reported proxy version. Manifests are hand-written; the script explicitly targets `kind-shipping-a-button`.

The following registry manifest/index digests were resolved and SHA-256 checked against Docker Hub on 2026-10-22. The same pins appear in manifests, bootstrap pulls and the Dockerfile as applicable; version tags are labels and cannot change the selected bytes. Locally built `acme/*:chapter-1` images are rebuilt/loaded by bootstrap with pull policy Never.

*Chapter 4: the Dockerfile is gone; rules_oci pulls the `node:24.11.1-slim` base by the same digest (`MODULE.bazel`), as its linux/arm64/v8 image, and Bazel builds the images. See [Image layers](chapter-4.md#image-layers).*

*Chapter 5: only portal-next and api-edge still use the `node:24.11.1-slim` base. The six services are Rust binaries on `debian:bookworm-slim`, pinned by digest in `MODULE.bazel` as for button-worker. See [Image layers](chapter-5.md#image-layers).*

| Upstream image | Digest |
|---|---|
| `apache/kafka:3.9.1` (including the migration Job) | `sha256:4ceccc577f03f51f6af8dbfda55194d0d892f4fa7913ffbded567ce3895622ed` |
| `neo4j:5.26-community` | `sha256:eaee4488d580749ce332bd028f5be3917edf91f562d76c5443a51c08ec347b1f` |
| `dgraph/standalone:v23.1.1` | `sha256:6528847c4a9cb94c3329d798ced4da5d5cfd38cd0d39f84ab66f845391456054` |
| `node:24.11.1-slim` (both build stages) | `sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57` |
| `kindest/node:v1.35.8` | `sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0` |
| `istio/pilot:1.31.2` | `sha256:cc1376dfd15b82c2e1a5dae72c3064503391bc20969805c7901ed823dad94e94` |
| `istio/proxyv2:1.31.2` (gateway, sidecars and iptables init) | `sha256:de2028fe8f4cd36231f1a903218800f1ea2bdda7b8de49fb602d0bb399598256` |

The Istio pins are multi-platform manifest indexes for linux/amd64 and linux/arm64. `values.pilot.image`, `values.global.proxy.image` and `values.global.proxy_init.image` supply full image references; Istio's versioned templates preserve them rather than appending a tag. Offline `istioctl manifest generate` confirms the pilot/gateway pins and injector values. Existing store pods using an older injected proxy image are recreated after store rollout without deleting their volumes; application/gateway rollouts likewise refresh injection.

1. Generate/hash-check the ignored fixture outputs and run `npm ci`, tests and typecheck.
2. Create the missing kind cluster using `infra/kind.yaml`.
3. Install/reconcile Istio using `infra/istio.yaml`; apply mesh-wide STRICT `infra/mtls.yaml`; restart/wait for ingress so bootstrap runtime flags take effect.
4. Pull Istio pilot/proxy, Kafka, Neo4j, Dgraph and the Node base by digest on every run. Pull the same Istio/store digests into kind's containerd so their original registry manifests/digest identities are retained. Build the local application images and load them using `docker save | docker exec ... ctr images import` without `--all-platforms` (O-1). A fresh kind node is pulled/created by its pinned digest as well.
5. Apply injection-enabled namespaces, dedicated identities, default-deny/caller authorization policies and the ingress codec filter. Remove previously installed redundant policies, TLS DISABLE rules and both path filters.
6. If upgrading round 1, stop Kafka, copy its old claim into `log-kafka-0` using `15-kafka-volume-migration.yaml`, and retain `data-kafka-0`. The copy marker is written only on success, so interrupted copying can be rerun. Recreate the immutable StatefulSet claim template and convert the old governing Service to headless without deleting history. kind's provisioner cannot expand a bound claim in place.
7. Apply/wait for all stores. After the controller observes a template generation, delete a pod still using its old revision before waiting for rollout. This recovers OrderedReady StatefulSets stuck on a crash-looping prior template (O-2), while retaining volumes.
8. Run/wait for the idempotency-checking ingest Job, apply/restart all applications to pick up fixed local image tags, wait for readiness, then apply ingress routes and assert all required data-plane proxy versions.

Any failed bootstrap command or rollout/Job timeout prints pod names/status, describes, current and previous container/init-container logs, and pod events for `istio-system`, `acme-data` and `acme` (O-10). The orchestrator deployed rounds 1–5, including the retained Kafka migration history, live authorization-policy checks, Istio image pins, store proxy refresh, data-plane gate and ingress guard. Round 5 passed 174 parity cases / +22 and independent review PASS on 2026-10-22. Round 6 was deployed and passed 190 parity cases / +22 on 2026-10-22. Store outage/recovery fault tests and a fresh soak remain to be recorded. Bootstrap is a maintenance operation: do not send concurrent button traffic while migrating/restarting.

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

The raw contract and C-14 cases, including round-6 additions, are listed below.

The seven beacon-path spellings are `/i/page-viewed`, `/i/period-selected`, `/i/button-hovered`, `/i/unknown`, `/i/button-pressed`, `/i/` and `/i/unknown/nested`. Round 4's deployed result was **147 cases / +21**. Round 5 passed **174 cases / +22** with `--downloads 3` on 2026-10-22, all for M001 and zero for other merchants; independent review **PASS (0 CRITICAL / 0 HIGH)**. Round 6 adds sixteen zero-press cases and passed **190 cases / +22** on 2026-10-22. With `--downloads N`, its press delta remains `N + 19`. An immediate complete-header reset remains an explicitly unasserted race.

`infra/down.sh` removes Chapter 1 resources, workload identities/authorization policies and `acme-data`, including the new Kafka claim and any retained migration backup. **It resets all application history.** Cluster, Istio, `acme` and the mesh-wide STRICT policy remain.

## Round-6 raw parity cases

`tools/raw-http.ts` defines **57 contract cases and 46 C-14 cases** (103 raw cases, up from round 5's 99). Each records both chapters' expected status and press delta; ingress must produce exactly one complete response then close. Every +1 CSV is checked against its golden SHA-256 and every case checks the cumulative counter. Upgrade/Expect API bodies must equal an ordinary GET byte for byte; HTML bodies must also equal an ordinary GET except for the counted-at timestamp, with counters unchanged. This preserves the existing Chapter 1 footer/beacon and current counter rather than comparing dynamic HTML to a stale build. The offline suite runs all 103 against a temporary unmodified Chapter 0 parser, checking access-log press deltas and exact baseline Upgrade/Expect bodies. It writes no frozen-tree output. API below means `/api/periods.json`, HTML means `/m/M001/2026-07.html`, and CSV means `/m/M001/2026-07.csv`.

| Contract fixture | Cases | Expected status / press delta per case |
|---|---:|---|
| Three pipelined CSV requests, HTTP/1.0 and HTTP/1.1, `Connection: keep-alive` | 2 | One 200 / +1, then close |
| Three sequential keep-alive CSV attempts, HTTP/1.0 and HTTP/1.1 | 2 | One 200 / +1, then close |
| API and HTML, client header blocks of 7,851, 7,852, 8,191 and 8,192 bytes | 8 | 200 / +0 |
| CSV, the same four client header sizes | 4 | 200 / +1 |
| API and HTML, 150 small headers (below 8,192 client bytes) | 2 | 200 / +0 |
| CSV, 150 small headers (below 8,192 client bytes) | 1 | 200 / +1 |
| CSV query, exactly 8,192 client header bytes | 1 | 200 / +1 |
| Incomplete CSV headers, socket left open | 1 | 408 after 5 s / +0 |
| API, HTML and CSV, 8,193/8,194/12,000/32,768 raw client bytes | 12 | 400 / +0, no statement bytes; no C-14 exception |
| API, HTML and CSV, explicit HTTP/1.2, 1.9, 2.0, 0.9, with Host | 12 | 400 / +0, no statement bytes; matches Chapter 0 |
| API, HTML and CSV, explicit HTTP/1.2 without Host | 3 | 400 / +0, version rejected before routing |
| API and HTML, `Connection: Upgrade`, `Upgrade: websocket` or `foo` | 4 | One 200 / +0, normal API/HTML bytes |
| CSV, same two upgrade tokens | 2 | One 200 / +1, golden statement bytes |
| API and HTML, `Expect: 100-continue` | 2 | One 200 / +0, normal bytes, no interim 100 |
| CSV, `Expect: 100-continue` | 1 | One 200 / +1, golden bytes, no interim 100 |

| Registered C-14 fixture | Cases | Chapter 0 status / delta | Chapter 1 expected status / delta |
|---|---:|---|---|
| Version-less API and HTML request lines | 2 | 400 / +0 | 200 / +0 |
| Version-less CSV request line | 1 | 400 / +0 | 200 / +1 |
| API, HTML and CSV, leading `\r\n` before `GET <target> HTTP/2.0` (round 6; error bodies may differ) | 3 | 400 / +0 | 400 / +0 |
| API and HTML query bytes `0x80`, `0xff`, `0x7f` | 6 | 200 / +0 | 400 / +0 |
| CSV query, the same three bytes | 3 | 200 / +1 | 400 / +0 |
| API, HTML and CSV path, the same three bytes | 9 | 404 / +0 | 400 / +0 |
| API and HTML, header line without a colon | 2 | 200 / +0 | 400 / +0 |
| CSV, header line without a colon | 1 | 200 / +1 | 400 / +0 |
| API and HTML, header control byte `0x00`, `0x01`, `0x7f` | 6 | 200 / +0 | 400 / +0 |
| CSV, the same three header control bytes | 3 | 200 / +1 | 400 / +0 |
| API and HTML, Content-Length with Transfer-Encoding | 2 | 200 / +0 | 400 / +0 |
| CSV, Content-Length with Transfer-Encoding | 1 | 200 / +1 | 400 / +0 |
| API, HTML and CSV targets without leading slash | 3 | 404 / +0 | 400 / +0 |
| CONNECT `/missing` and `/m/M001/2026-07.csv` | 2 | 405 / +0 | 400 / +0 |
| CONNECT `host.example:443` | 1 | 405 / +0 | 404 / +0 |
| Asterisk-form `OPTIONS * HTTP/1.1` (round 6) | 1 | 405 / +0 | 404 / +0 |

These raw cases add **14** expected presses at ingress: **13 contract** and **one registered C-14** (version-less CSV). Round-5 deployed parity passed **174 cases / +22** on 2026-10-22. Round 6 adds fifteen leading-empty-line fixtures (HTTP/2.0, and HTTP/1.0/1.1 with CRLF or LF) and one asterisk-form fixture under the existing C-14 registration, all **+0**: `--downloads 3` passed **190 cases / +22** on 2026-10-22. Existing malformed-input expectations remain unchanged. The contract's error result here is status/delta: ingress local error bodies are `request failed\n`, not CSV bytes.

## Review coverage and remaining verification

Round-5 offline validation on Node 24.11.1: **`npm test` 51/51, exit 0; `npx tsc --noEmit` exit 0**. Deployed parity then passed **174 cases / +22**, with independent review **PASS (0 CRITICAL / 0 HIGH), 2026-10-22**. Existing golden figures, BigInt, JSON, graph retry/readiness, replay and identity-independent checks remain covered. Checks execute the embedded Wasm module for all raw version tokens and head boundaries, exercise fragmented/interleaved connections, require single-response framing, check exact data-plane gate rejection/coverage, and bound publication shutdown with logged event IDs (including SIGTERM after a completed HTTP 200). Round 6 additionally checks leading empty lines, non-zero host statuses without VM traps, missing/deleted contexts and all **103** raw cases against the frozen parser in a temporary copy. Its Wasm payload is identical across two absolute checkout paths and contains no `/Users/` string. Round-5 YAML parsing, shell syntax, offline Istio validation and manifest generation were checked.

**Round-6 offline validation, Node 24.11.1: `npm test` 53/53, exit 0; `npx tsc --noEmit` exit 0.** All 245 baseline/golden files retain their bytes and modification times, with no files added or removed. Round 6 was deployed and passed 190 parity cases / +22 on 2026-10-22.

| Round-4 review item | Round-5 response; cluster status |
|---|---|
| 1 | Supported network Wasm guard rejects explicit versions other than 1.0/1.1 before HCM; 15 raw contract fixtures; deployed and verified in round 5 |
| 2 | Codec ignores every Upgrade token at ingress and inbound; six fixtures require normal API/HTML/golden CSV bytes and press deltas; deployed parity passed |
| 3 | Ingress 8 KiB plus raw byte guard; sidecar/Node reserve forwarding overhead; deployed 8,192 and adjacent boundary fixtures passed with no residual band; oversized rows removed from C-14 |
| 4 | Proxy 100 handling plus early removal of Expect; three fixtures require exactly one response; deployed parity passed |
| 5 | Round 5 deployed 2026-10-22: 174 cases/+22, independent review PASS; round-3 35-minute soak with 0 non-200/1,236, 0 evictions, 0 unmatched, 0 restarts; round-5 soak 0 non-200/1,233, 0 gateway restarts; round 6 deployed, 190 cases/+22 |
| 6 | Verified pilot/proxy manifest-index digests; pinned pilot, gateway, sidecar and iptables init; refreshed store proxies; required every expected data-plane version after rollout; deployed in round 5 |
| 7 | Ten-second global shutdown publication deadline before HTTP drain; log every unacknowledged event ID; explicit finish-to-ack loss window; offline hang/signal tests pass, live outage test pending |
| 8 | Identity table explicitly limits Kafka policy to TCP connection authorization; topic ownership is code-enforced, no topic ACLs |
| 9 | Code-unit comparison replaces localeCompare; ascending ASCII byte ordering is the rule for later chapters |

The orchestrator must deploy round 6's rebuilt guard and run the expanded parity suite (**178 cases, +22** expected with three normal downloads). The three leading-empty-line cases must return **400/+0** and `OPTIONS * HTTP/1.1` must return **404/+0**. Preserve round 5's verified raw version rejection, both upgrade tokens, single-response Expect cases and all boundary sizes: 8,192-byte heads including long queries pass; 8,193/8,194 and well-above-limit heads return 400/+0. Check connection-local host-failure handling with the updated ABI import. No well-formed size exception is registered.

Pinned pilot/proxy identities, refreshed store pods and the post-rollout data-plane gate were deployed in round 5; retain Kafka press history during round 6. During a broker outage after a completed CSV 200, signal button and confirm each unacknowledged ID is logged by the ten-second publication deadline, with the overall hard exit bounded at 20 seconds. Reconcile any uncertain acknowledgements by event ID; this does not add an outbox. Repeat store startup/half-write recovery, readiness, identity/plaintext and replay/topic-loss checks as needed, then record a fresh soak. Resource usage, latency/throughput and the 200,001-user failure point remain unmeasured. Docker and kubectl were not run during this round-6 coding session; deployment/parity/review and soak results above are the supplied round-5 and round-3 evidence. Round 6 was deployed and passed 190 parity cases / +22 on 2026-10-22.
