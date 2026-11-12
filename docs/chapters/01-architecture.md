# PDR-001 — Chapter 1: Architecture

> Post-Delivery Review. *How is this scalable?*

| Document control | |
|---|---|
| Document ID | `SAB-PDR-001` |
| Chapter | 1 — Architecture |
| Sponsoring stakeholder | S-01 (Architecture) |
| Status | Delivered |
| Review rounds | 6 (FAIL, FAIL, FAIL, FAIL, PASS, PASS) |
| Parity | 190 cases, 54 statements byte-exact, counter delta exact |
| Supersedes | One Perl script and a cron job |

---

## 1. Mandate

S-01 asked whether the button scales before anything existed, and specified the answer in advance: microservices, a bounded context for the button, two graph databases (Neo4j **and** Dgraph), a Kafka topic per interaction, event-sourced edges, and a service mesh with mutual TLS. It also asked about user 200,001.

Chapter 1 accepts all of it (P-1) and rebuilds the dashboard of Chapter 0 without changing a single figure, byte or press (P-3, P-5).

## 2. What was delivered

Seven TypeScript services on Node 24, on a local Kubernetes cluster (kind) inside Istio with STRICT mutual TLS.

| Context | Owns |
|---|---|
| ingest | Publishing Chapter 0's data as events, once |
| hierarchy | Distributors, agencies and merchants, projected into **both** Neo4j and Dgraph and compared on every read |
| settlement | Figures and statements, rebuilt from the ledger topic, ready only at the exact input count |
| button | The statement download — the button's own bounded context — and the press event |
| counter | Presses, deduplicated by event ID |
| interactions | The one browser beacon that cannot be observed server-side: hover |
| portal | The same HTML and JSON API as Chapter 0 |

Every event lives in Kafka with infinite retention; every projection is rebuilt by replaying from offset zero. Each service has its own identity, and the mesh denies every call that is not explicitly allowed. Money is `BigInt` throughout. The full design is in the [architecture record](../architecture/chapter-1.md).

## 3. How it was verified

- `tools/parity.ts` drives the live cluster and compares it with the frozen baseline: all 54 statements byte for byte, 110 JSON endpoints value for value, and 115 raw HTTP cases — each with Chapter 0's expected status and press delta, sent byte for byte over a socket.
- Two soak tests of 35 minutes each: 0 non-200 responses in 2,469 requests, no Kafka group evictions, no restarts.
- Six independent reviews, each by a reviewer with no knowledge of the previous ones.

## 4. Findings

### 4.1 Review rounds

| Round | Verdict | Principal finding |
|---|---|---|
| 1 | FAIL | Neo4j stored the fee rate as a float while Dgraph stored an integer; the cross-check passed because the driver read 330.0 back as 330. Absolute-form request targets reached the button as canonical paths. Health probes were publicly routable. |
| 2 | FAIL | HTTP/1.0 — the protocol Chapter 0 itself speaks — was refused with 426. Kafka consumers had 100 ms of timeout margin through two sidecars, lost group membership every few minutes, replayed from zero, and the portal returned public 503s while every pod reported Ready. |
| 3 | FAIL | Pipelined and keep-alive requests counted three presses where Chapter 0 counts one; header blocks near 8 KB were refused; incomplete headers were never timed out. Chapter 0's parser is deliberately lenient and Envoy is deliberately strict, and malformed input can be varied without end. **The project owner set the boundary here:** well-formed HTTP/1.x must match exactly; malformed input is registered once (C-14). |
| 4 | FAIL | `HTTP/1.2` was accepted. A well-formed GET carrying `Upgrade: websocket` received `request failed` instead of the page, while the application had written the correct bytes. Oversized headers had been filed as malformed when they are not. |
| 5 | PASS | A Rust filter, compiled to WebAssembly, now inspects raw bytes before Envoy's HTTP codec. Remaining: a leading empty line bypassed it, and the compiled payload contained the maintainer's home directory. |
| 6 | PASS | Delta review. The payload rebuilds byte for byte from three different paths. |

### 4.2 Found on first deployment, before any review

| Finding | Cause |
|---|---|
| Images could not be loaded into the cluster | Docker's containerd store keeps one platform of a multi-platform image; kind imports all of them |
| Neo4j refused to start | Kubernetes injects `NEO4J_PORT_7687_TCP_PORT` for a Service named `neo4j`; the Neo4j image treats every `NEO4J_*` variable as a setting |
| Dgraph was OOMKilled | Its standalone image runs two Go processes, each honouring the same memory limit |
| `/m/M001/./2026-07.csv` was a press | **Istio normalises paths by default.** The mesh turned a path Chapter 0 rejects into one it counts |

### 4.3 Found while measuring

- **A laptop shut down uncleanly; etcd's write-ahead log failed its checksum and the control plane never came back.** The volumes were backed up, the cluster was rebuilt from nothing in 7 minutes 10 seconds, and parity passed on the new cluster. Chapter 0 survives a power cut by being started again.
- **One thousand users from the laptop took down the VM's port forwarder** before the cluster noticed anything. See §6.

## 5. Analysis

### 5.1 The mesh is a second implementation of HTTP

Chapter 0's HTTP is one regular expression over a request line. Putting Envoy in front of the same contract meant proving, setting by setting, that a second, far more capable HTTP implementation behaved like the first: path normalisation, absolute-form targets, fragments, HTTP/1.0, Host-less requests, method tokens, pipelining, keep-alive, header limits, upgrades, `Expect: 100-continue`, unsupported versions, leading empty lines.

Each of these had a sensible, secure default. Each default changed what counts as a press. None of them produced an error; they produced a different number.

### 5.2 Defaults are opinions

The most expensive findings were not bugs in the implementation. They were defaults in the platform — Istio's path normalisation, Envoy's WebSocket upgrades, the Neo4j image's environment parsing, Kubernetes service links — each reasonable on its own, each silently in conflict with a contract written for one Perl process. The mesh arrived with its own stakeholders.

### 5.3 What the event log bought

Twice the cluster was knocked over (a corrupted control plane, a collapsed port forwarder) and twice the figures and the press count came back intact, because every projection rebuilds itself from the log. That is the strongest argument for S-01's architecture in this chapter. It was also needed only because of S-01's architecture.

### 5.4 Where to stop

Round 3 established something the README did not anticipate: a contract written against a lenient parser cannot be reproduced exhaustively by a strict one, because the space of malformed input has no end. The register (C-14) now draws the line at RFC 9112 origin-form. Every later chapter inherits that line.

## 6. What if we have 200,001 users?

Measured on one laptop. Each virtual user opens the statement page, presses the button and pauses for a second.

| Users | Load from | Failed | Presses received / counted | What gave way first |
|---|---|---|---|---|
| 100 | laptop | 5.8% | 2,371 / 2,371 | Nothing, though p95 was already 3.0 s |
| 1,000 | laptop | 97.4% | 1,694 / 1,697 | The laptop-to-VM port forwarder |
| 1,000 | cluster | 52.7% | 5,516 / 5,516 | The ingress gateway at its 0.2-CPU limit (p50 4.5 s) |
| 5,000 | cluster | 96.4% | 1,480 / 1,588 | The ingress gateway, OOMKilled five times at 256 MiB |
| 200,001 | cluster | — | 0 / 0 | The load generator, OOMKilled while creating its users |

The answer to S-01's question is a single pod. Everything S-01 asked for sits behind one ingress gateway, sized to fit a laptop, and it is the limit of the system long before any microservice, graph database or partition is. Chapter 0's one-request-per-connection behaviour, reproduced exactly as P-5 requires, makes every request a new TCP connection, which is what took down the port forwarder.

The press contract held exactly while the system held. When it failed, it counted presses that users never received (+3, +108): the server wrote the response successfully into connections that were already failing. Chapter 0's contract says so in as many words: the server cannot know.

User 200,001 did not arrive. The tool simulating the users could not hold them in memory.

## 7. Cascade observations

| Accepted | Forced, without being asked for |
|---|---|
| A service mesh | Proving its HTTP behaves like Chapter 0's, setting by setting; four new Compromise Register entries (C-11 to C-14) |
| The mesh, again | A gateway filter Envoy's configuration could not express — **written in Rust**, compiled to WebAssembly, stored as base64 **inside YAML** — and then a reproducible-build procedure, because no reviewer can read the YAML |
| Microservices with STRICT mTLS | A ServiceAccount per service and an authorization policy per caller-callee pair |
| An event log as the source of truth | Exact-count readiness, replay-prefix verification, consumer-group timing, press deduplication, a volume migration job |
| Two graph databases | A comparison on every read, including value types, because the two disagreed about 330 and 330.0 |
| Kubernetes on a laptop | Pinned digests for every image, a pinned Istio patch version, and a cold-bootstrap script that a fresh machine can run |

Two chapters arrived early: Rust (Chapter 5) and YAML generation (Chapter 9).

## 8. Measurements

| Metric | Chapter 0 | Chapter 1 |
|---|---|---|
| Time until the button worked | 2 min 24 s | 51 min 29 s |
| Cold bootstrap, nothing to button | — | 7 min 10 s |
| Lines of code | 724 | 2,337 + 1,176 test lines |
| Languages | 1 | 3 + Perl for data |
| Dependencies | 0 | 2 direct / 22 npm; 22 container images |
| Build time (cold / warm) | 0.48 s / 0.24 s | 72.1 s / 5.8 s |
| Memory | 13 MB | 2.9 GiB |
| Button → CSV latency (p50 / p95) | 0.33 ms / 0.41 ms | 3.62 ms / 4.78 ms |
| Processes / containers | 1 / 0 | 21 pods / 29 containers |
| Configuration lines (YAML) | 1 (0) | 1,015 (1,015) |
| Longest configuration line | 103 characters (the crontab entry) | 28,754 characters |
| Independent review rounds | 7 | 6 |

## 9. Disposition

Chapter 1 is delivered. Its HTTP boundary, BigInt arithmetic model and parity suite carry forward. Chapter 2, Stack & Runtime (S-02), replaces Node with Node, Bun and Cloudflare Workers, adds streaming SSR and partial pre-rendering, and will be held to the same 190 cases.
