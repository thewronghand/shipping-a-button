# Chapter 1 — Architecture, implementation round 1

The fixed dashboard now needs seven application contexts, three data stores and a mesh. The figure contract remains [Chapter 0 §3](../chapters/00-baseline.md#3-the-contract-this-chapter-establishes), with the comments in [button.pl](../../baseline/button.pl) authoritative. No frozen source or golden file is changed. This round supplies an implementation and local verification; cluster startup, mesh verification and measurements remain with the orchestrator.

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
| ingest | Translation of the immutable, hash-checked input into events | Kafka only; no HTTP server |
| hierarchy | Node identities, names, fee registration and parent edges | Both graphs; `GET /internal/merchants`, `GET /internal/m/M001` |
| settlement | Its own fee copy, approved ledger projection, periods, daily totals and CSV bytes | `GET /internal/periods`, `/internal/m/M001/2026-07/{summary,daily,statement.csv}` |
| button | The successful delivery of a statement and the resulting ButtonPressed fact | Only public `GET /m/M001/2026-07.csv`; settlement supplies bytes |
| counter | Press totals | `GET /internal/counter` → `{total, by_merchant}` |
| interactions | Browser interaction admission and publication | `POST /i/{page-viewed,period-selected,button-hovered}` |
| portal | Presentation and the FR-5 public API | Calls hierarchy, settlement and counter inside the mesh |

All HTTP applications also expose `GET /healthz` and `/readyz`. The portal exposes precisely the baseline page and JSON paths, including the 301 from an existing `/m/M001` to `/m/M001/`, the HTML meta redirect at `/m/M001/` and `/m/M001/index.html`, and 404s for unknown merchants or periods. Non-GET requests to baseline routes return 405. Query strings are stripped without decoding or normalizing the raw path. CSV downloads never pass through the portal.

The HTML/CSS, links, tables and numeric formatting are copied from Chapter 0. The two deliberate text changes identify Chapter 1 in the footer and say “event log” in the counter caption. An inline script sends page-view, period-link-click and button-mouseenter beacons with `navigator.sendBeacon`; it never reports a button press. Public merchant JSON omits `fee_bp` exactly as the baseline does. Public counter JSON adds `counted_at`; its value is the current projection read time, rather than a cron build time.

## Event store and schemas

Kafka 3.9.1 runs one KRaft broker/controller. Its controller voter uses localhost; clients use the advertised Kafka Service. That Service publishes not-ready addresses so the broker's own readiness CLI can follow advertised metadata before Kubernetes marks it ready. Every topic has **one partition**, replication factor 1, `retention.ms=-1`, `retention.bytes=-1` and `cleanup.policy=delete`. There is no compaction: registering the same merchant is not permission to discard earlier history. Auto topic creation is disabled. `ingest` creates all seven topics explicitly before application consumers start.

All values are JSON objects with `{schema_version: 1, event_id: string, type: string, ...}`. Topic version suffixes and the envelope version must both match the decoder. Amounts and basis points are JSON integers. Kafka keys are merchant IDs for merchant events, transactions, presses and merchant-scoped beacons; other records use their stable node/edge identity, and unscoped beacons use their event ID.

| Topic | Type and additional fields | Seed count |
|---|---|---:|
| `hierarchy.nodes.v1` | `DistributorRegistered {distributor_id, name}`; `AgencyRegistered {agency_id, name}`; `MerchantRegistered {merchant_id, name, fee_bp}` | 27 (3 + 6 + 18) |
| `hierarchy.edges.v1` | `EdgeAdded {parent_id, child_id}`; distributor → agency or agency → merchant | 24 (6 + 18) |
| `ledger.transactions.v1` | `TransactionRecorded {tx_id, merchant_id, date, time, method, status, amount}`; **all statuses** | 116,796 |
| `interaction.button-pressed.v1` | `ButtonPressed {merchant_id, period, occurred_at}` | 0 initially |
| `interaction.page-viewed.v1` | `PageViewed {merchant_id?, period?, occurred_at}` | 0 initially |
| `interaction.period-selected.v1` | `PeriodSelected {merchant_id?, period?, occurred_at}` | 0 initially |
| `interaction.button-hovered.v1` | `ButtonHovered {merchant_id?, period?, occurred_at}` | 0 initially |

`method` is `card`, `transfer` or `easypay`; `status` is `approved` or `cancelled`; `date` is `YYYY-MM-DD`, `time` is `HH:MM:SS`, and `period` is `YYYY-MM`. Interaction timestamps are UTC ISO strings generated by the owning server. Input event IDs are deterministic (`node:<id>`, `edge:<parent>:<child>`, `transaction:<tx_id>`); interaction event IDs are UUIDs. Fee registrations are immutable in v1. A future rate-change event must specify effective-date semantics rather than silently recomputing old transactions.

### Import and reruns

The Job checks the baked input bytes against the baked copy of `golden/data.sha256`. It validates **all three input topics before writing**. For each topic, an intact log starting at offset zero with exactly its expected record count is skipped; an empty topic is imported; an intermediate or unexpected count fails loudly. The producer uses idempotence, acknowledgements from all replicas and one in-flight request, so retried sends within that producer session do not append duplicates. Only one Job instance/writer is supported (`parallelism: 1`). Input topics contain no transactional control records, so their end offsets are their record counts.

A completed import can be rerun without adding events. A crash in the middle of a topic is intentionally **not** resumed by guessing how many rows made it to Kafka: its next run refuses to append. Completed earlier topics remain safe. Recovery for this local experiment is `infra/down.sh` followed by `infra/up.sh`, which erases application history, including presses. To retain presses, an operator can instead stop the projections, remove only the incomplete input topic with Kafka's CLI, rerun the Job and restart every projection. That requires inspecting the failed topic first. Count checking assumes the dedicated input topics have no other writers; it does not detect same-count corruption by an unauthorized writer.

The Job retains its own sidecar and uses `holdApplicationUntilProxyStarts`. In `finally`, it POSTs to the local Istio agent's `/quitquitquit` endpoint so a classic sidecar does not keep the Job alive after the import finishes or fails.

## Replay, projection consistency and readiness

Each projection process uses a **new consumer group ID**, `fromBeginning: true`, and no committed offsets. Reusing a group with a fresh in-memory projection would skip history: `fromBeginning` only applies when a committed offset does not take precedence. See the [KafkaJS consumer documentation](https://kafka.js.org/docs/consuming#frombeginning). Every running replica must hold its own entire projection; these manifests intentionally use one replica and `Recreate`.

Before starting consumption, the process records each source partition's end offset via the admin API. It tracks the next offset **after applying** each message. Readiness requires group assignment and reaching every captured end offset. For fixed input topics, the target is additionally at least the known full fixture count. Thus starting before the Job completes cannot bless an empty or partial fixture. Every normal HTTP endpoint also gates on readiness; bypassing a Kubernetes Service cannot obtain partial figures. A consumer crash removes readiness and exits the process, allowing a clean replay. Repeated offsets during an in-process rebalance are skipped only after their earlier application succeeded.

* **hierarchy:** replays all nodes and edges into both databases. Neo4j uses a unique `Acme.id` constraint and `MERGE`; Dgraph uses indexed, upsert-protected `acme.id` and HTTP upsert mutations. Both represent the logical parent → child edge as a child's parent link (`BELONGS_TO` / `acme.parent`). Edge events can arrive before node events: placeholder endpoints get their names and kinds when node events arrive. These add-only v1 projections can be replayed over existing graph data idempotently, or rebuilt from empty graph volumes without touching Kafka. No reads use a memory fallback. Every merchant list/detail read queries **both** graphs, flattens and sorts their results and compares all identity, ancestry and fee fields. Disagreement raises HTTP 500 with both projections in the error. A failed write to either graph prevents the event's offset from advancing; replay repairs an earlier write to just one graph.
* **settlement:** starts with empty memory, consumes node registrations for rates and every ledger row, and buffers approved transactions whose rate has not arrived yet. Cancelled rows advance the ledger offset but contribute no figures. Readiness requires both startup barriers, all 18 merchant rates and an empty pending-rate buffer. Approved transactions belong to the transaction month, settle two UTC calendar days later, and have their fee truncated individually before daily aggregation. The fee product is checked as a safe integer, the remainder is subtracted, and division is exact because the result is divisible by 10,000. The fixture's largest product is only `500000 × 350 = 175000000`; even total fixture amounts are far below `2^53`. Statements are UTF-8, LF, no BOM/quoting, ordered daily rows plus a trailing `TOTAL` row and final LF. Empty merchant periods still have the zero TOTAL row. Only globally existing periods are public routes.
* **counter:** starts at zero, replays all ButtonPressed events, deduplicates event IDs in memory, then tails the log. Its startup barrier also works for an empty press topic: it must join before becoming ready. It counts no browser beacon. Totals are eventually consistent with Kafka publication, rather than refreshed by cron. Restarting the counter rebuilds totals from the full press history.
* **portal:** readiness additionally checks hierarchy, settlement and counter readiness over mesh HTTP. Button and interactions require their connected Kafka producer. `/healthz` is process liveness, distinct from replay readiness.

There are no snapshots or external offset tables. Loss of graph volumes is recoverable from Kafka; loss of Kafka's volume loses history. Infinite retention is a log configuration, not an infinite disk: the local claim is 2 GiB. Broker replication factor 1 and a single machine do not provide fault tolerance.

## What a press means now

Only the button context can produce ButtonPressed. It first obtains the full statement from settlement. A missing merchant/period or failed upstream produces no 200 and no press. It attaches listeners **before** `writeHead`/`end`; `error`, an already destroyed response or `close` before completion resolves the write as failed. Only the response's `finish` event, with `writableFinished` true and no stream error, allows publication. Each successful response gets one UUID and is keyed by merchant ID. The response carries the baseline `text/csv; charset=utf-8` and `attachment; filename="acme-statement-M001-2026-07.csv"` headers. Query strings have no effect on route matching or counting.

Node documents `finish` as the point at which the last response bytes have been handed to the operating system; it does not certify client receipt ([Node 24 HTTP documentation](https://nodejs.org/docs/latest-v24.x/api/http.html#event-finish_2)). Calling `end()` alone is insufficient, and counting a request or a client-side click would violate the contract. `Connection: close` matches the baseline's response policy. Graceful shutdown waits for active handlers, including their post-response publications, before disconnecting producers.

There are two concrete limits to equivalence:

1. **Envoy moves the observable peer.** The Node socket terminates at its sidecar, then at the ingress, then at the client. A client reset may occur after Node has successfully written to Envoy. That is a press under the application-write rule, even if the external client receives nothing. With a direct Perl socket the same reset might reach the writer sooner. End-to-end receipt was never part of Chapter 0's contract, but abort timing is now separated by two additional buffers. An immediate reset after complete headers is a race, with no universally correct expected 0/1 value inferable from the client alone. The live checker instead tests two ordered cases: reset before completing headers (0), and a complete request with no reads, reset after the write-derived event is observable (1). A local socket test also delays settlement until the client has reset and verifies that a failed response write produces nothing.
2. **HTTP and Kafka cannot commit atomically.** A process or broker failure after `finish` and before a durable Kafka acknowledgement can lose a press. Publication retries are idempotent within a producer session, and graceful shutdown drains work, but there is no durable outbox here. Moving publication before `finish` would count failed responses. Perfect crash-time equivalence would require a durable delivery journal and reconciliation with the response writer. This is an explicit remaining architectural failure window, not an exactly-once claim. The no-failure parity scenario must still match precisely.

The baseline's 8,192-byte raw-header limit and five-second header timeout also meet different parsers here. Node uses an 8,192-byte parser limit and five-second request/header timeouts; Envoy adds its own limits and forwarding headers. Bytes near the limit and malformed HTTP can be rejected at a different hop/status. The checker uses 3,000- and 6,000-character queries, comfortably past the baseline's old 2,048-character regression and within the limits including mesh headers.

## Placement, routing and mTLS

All seven applications, including ingest, are in injection-enabled `acme`. An explicit namespace STRICT PeerAuthentication supplements the existing mesh-wide STRICT policy, and a DestinationRule selects `ISTIO_MUTUAL` for `*.acme.svc.cluster.local`. Portal → hierarchy/settlement/counter, button → settlement and ingress → applications are sidecar-to-sidecar mTLS. HTTP probe rewriting is left enabled so kubelet probes work under STRICT policy. There is no plaintext exception for an `acme` application.

Kafka, Neo4j and the Dgraph standalone zero/alpha pair live in injection-disabled `acme-data`. This avoids extra proxy resource usage and protocol/startup complications on a 6 CPU / 12 GiB VM. Three explicit DestinationRules disable TLS **only for those data-store destinations**. Their ClusterIP ports are not exposed through ingress or NodePorts. Store traffic is plaintext outside the mesh; the mesh-wide STRICT setting is enforced by participating proxies and cannot encrypt or protect an uninjected destination by itself. This placement is the data-store exception allowed by the task, not a claim that all cluster traffic is encrypted. Neo4j authentication is disabled for this isolated synthetic local profile, and Dgraph standalone exposes its local admin API; this is not a shared-cluster deployment profile.

One Gateway and VirtualService route the case-sensitive CSV regex to button, `/i/` to interactions and everything else to portal. Ingress retries are set to zero so a retried delivery cannot create another press invisibly. The two `chapter-1-raw-paths` EnvoyFilters preserve dot segments, repeated slashes and escaped slashes at the gateway and application inbound listeners. Otherwise Envoy's default normalization could turn a forbidden path such as `/m/M001/./2026-07.csv` into a counted canonical route before Node checks it. These filters are version-sensitive integration points for the orchestrator to verify against the installed Istio.

| Workload | Memory request / limit | Main memory settings |
|---|---|---|
| Kafka | 768 MiB / 1,280 MiB | 512 MiB Java heap |
| Neo4j | 768 MiB / 1,536 MiB | 256–512 MiB heap, 256 MiB page cache |
| Dgraph standalone | 1,024 MiB / 2,048 MiB | 512 MiB alpha cache, 1,536 MiB Go soft memory limit |
| Each of six HTTP services | 64 MiB / 256 MiB | Node old-space cap 160 MiB |
| ingest Job | 128 MiB / 256 MiB | Same Node cap; batched publication |
| Each application sidecar | 64 MiB / 128 MiB | Explicit annotations |

Steady application/store memory requests total 3.25 GiB; limits total 7 GiB, leaving room for the cluster, Istio control plane and OS. The temporary Job and its sidecar add at most 384 MiB in limits. PVCs survive Pod restarts. CPU requests are small and limits bound each workload; actual resource use and the 200,001-user experiment still require measurement by the orchestrator.

## Run and verify

Requirements: Node 24, npm, core Perl, Docker, kind and kubectl, plus the already configured cluster/Istio from the task. The task's four pinned images must already be present in host Docker (`apache/kafka:3.9.1`, `neo4j:5.26-community`, `dgraph/standalone:v23.1.1`, `node:24-slim`). The scripts explicitly select Kubernetes context `kind-shipping-a-button`; they never change the current context or create/delete the cluster.

```sh
cd services
npm ci
npm test
npx tsc --noEmit
cd ..
./infra/up.sh
```

`up.sh` generates and hash-checks the ignored baseline data, runs local tests/typecheck, builds each parameterized image with Node's built-in type stripping, loads application **and pinned store** images into kind, applies the handwritten manifests, waits for stores and the ingest Job, restarts projections to pick up rebuilt local tags, and waits for all Deployments before exposing ingress. It does not install or change Istio. Source data is copied only into the ingest image. A repeat up retains the event log and historical press count.

For live parity, prepare the baseline API and forward directly to settlement in a separate terminal:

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

Port-forwarding is an operator/debug path into the Pod, not an application-to-application plaintext exception. The internal statement endpoint has no press side effect. The checker compares all 54 internal CSV hashes, reconstructs the exact summary TSV, compares all 111 public JSON endpoints to `baseline/out/api` ignoring only `counted_at`, checks the 301 and invalid raw spellings, then exercises the counter with normal downloads, long queries and the two reset cases. Each case prints its expected count and reasoning; the checker waits for eventual counter convergence and asserts both total and per-merchant deltas. With `--downloads 3`, the expected delta is 6.

Run this full comparison on a fresh application event log without concurrent browser traffic: API counter value-equality deliberately fails if earlier downloads are already recorded, just as a nonzero baseline counter would differ from zero. The checker itself leaves its six successful presses in history; a second full run requires a reset or a reference counter reflecting the same history. It never rewrites golden files or erases a counter to make the comparison pass.

```sh
./infra/down.sh
```

`down.sh` removes the named Chapter 1 resources, the three application PVCs and `acme-data`. **It resets all application history.** It retains `acme` (including its pre-existing injection label), the cluster, Istio and the orchestrator's mesh-wide policy. Local images and ignored generated data remain available.

## Review boundary

Local automated checks cover golden bytes, integer/date rules, replay readiness, response-write rejection, beacon admission and the rendered baseline pages. The live tool is supplied for orchestrator execution. Docker builds, Kubernetes admission/storage/probes, Dgraph/Neo4j integration, actual mTLS negotiation and the EnvoyFilter behavior have not been executed in this round because the implementation agent is not permitted to run Docker or kubectl. They must be checked before calling the chapter delivered. The post-write publication gap, proxy-dependent reset behavior and parser-boundary differences above should feed the chapter report explicitly.
