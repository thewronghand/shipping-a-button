# FR-5 API Reference

| Document control | |
|---|---|
| Document ID | `SAB-API-001` |
| Requirement | FR-5: an API serving FR-1 to FR-4 |
| Implementation | `services/api-edge` (Chapter 2 onwards) |
| Reference implementation | `baseline/button.pl` (Chapter 0, frozen) |
| Status | Describes the code as of Chapter 5 |

The API is read-only, unauthenticated and small. It has five routes. Its figures are identical in every chapter (P-5); only the machinery behind them changes.

## 1. Where it runs

| Chapter | Base URL | Served by |
|---|---|---|
| 0 | `http://127.0.0.1:8097` | `perl baseline/button.pl serve`, from files written by `build` |
| 2 | `http://127.0.0.1:8098` | Istio ingress gateway, route prefix `/api/` → `api-edge` (Deployment) |
| 3 onwards | `http://127.0.0.1:8098` | Istio ingress gateway, route prefix `/api/` → Knative activator → `queue-proxy` → `api-edge` (Knative Service, revision `api-edge-r3` in Chapter 3, `api-edge-r4` in Chapter 4 and `api-edge-r5` from Chapter 5, scales to zero) |

From Chapter 3 (S-03, serverless), `api-edge` runs as a Knative Service (`infra/k8s/45-api-edge.yaml`). The ingress sends every `/api/` request to the revision's public Service, whose endpoints are always Knative's activator (`target-burst-capacity: -1`); the activator starts a Pod if there is none (a cold start adds several seconds to that request), then proxies to the Pod's `queue-proxy` on port 8012, which forwards to `api-edge`. The ingress removes Knative's probe headers (`K-Network-Probe`, `K-Network-Hash`, `K-Kubelet-Probe`) and `User-Agent` first, so a client cannot get a Knative probe reply instead of the API's.

Chapter 4 (S-05) changed how the `api-edge` image is built (by Bazel, from the same sources), not what it serves. Its revision is renamed `api-edge-r4` because Knative needs a new name when the template changes, here the image tag. Every request and response below is as in Chapter 3; Chapter 4's parity run passed all 256 cases ([PDR-004](chapters/04-build.md)).

Chapter 5 (S-06) rewrote the services behind the API in Rust: `hierarchy`, `settlement` and `counter` are Rust binaries. `api-edge` itself is unchanged, still Next.js, now as revision `api-edge-r5`. Every request and response below is as in Chapter 4; Chapter 5's final parity run passed all 256 cases ([PDR-005](chapters/05-rust.md)). The API also has its first consumer besides the portal: the desktop client (README C-04) reads `merchants.json`, `periods.json`, `counter.json` and each period's `summary.json` and `daily.json`, and downloads statements through the Button's route (§5).

From Chapter 2, `api-edge` is a Next.js 16.5.0 app whose route handlers run with `runtime = 'edge'` (C-02). A Node front server in the same process checks method and path before Next sees the request, and buffers the response so that it is framed with `Content-Length` (see `services/api-edge/src/front.ts`). The handlers read from three internal services: `hierarchy` (merchants), `settlement` (periods and figures) and `counter` (presses).

## 2. Common behaviour

**Method.** `GET` only. Any other method, `HEAD` included, returns `405` with body `GET only`.

**Path.** Paths are matched exactly against the patterns below, on the raw path: there are no trailing-slash, case, index, dot-segment (`/./`, `/../`), doubled-slash or percent-encoded (`%2F`, `%5C`, `%2E`) variants. A well-formed path that matches no route returns `404` `not found`, as in Chapter 0. From Chapter 3 a path with invalid percent-encoding (`%` not followed by two hex digits, e.g. `/api/%`, `/api/periods.json%zz`) returns `400` from the activator instead (see Error responses).

**Query string.** Ignored, as in Chapter 0. `/api/periods.json?x=1` is `/api/periods.json`.

**Request headers.** No request header changes the response. Conditional (`If-*`) and Next.js control headers (`RSC`, `Next-*`, `X-Nextjs-*` and similar) are removed before Next sees the request.

**Successful responses.** Every `200` and every error that `api-edge` writes passes through the activator and `queue-proxy` unchanged; the header set below is what the client receives.

| Header | Value | Set by |
|---|---|---|
| `Content-Type` | `application/json; charset=utf-8` | `api-edge` |
| `Content-Length` | Body length in bytes | `api-edge` |
| `Connection` | `close` | `api-edge` |
| `Date`, `Server`, `x-envoy-upstream-service-time` | | Ingress gateway |

That is the complete set of header names; there is no `Cache-Control`, `ETag`, `Vary` or `Transfer-Encoding`. Parity asserts the exact set (`tools/raw-http.ts`), so a header added by a future Next.js or Envoy default is a parity failure. The body is one JSON value followed by a newline (`\n`).

**Error responses.** Errors written by `api-edge` carry `Content-Type: text/plain`, `Content-Length` and `Connection: close`, plus the ingress headers above. The body is a fixed phrase followed by a newline; internal details are logged, never returned.

| Status | Body | When |
|---|---|---|
| `404` | `not found` | Path matches no route; merchant ID or period does not exist; a backing service answered 404 |
| `405` | `GET only` | Method other than `GET` |
| `500` | `internal error` | Unexpected failure in `api-edge` |
| `502` | `bad gateway` | A backing service was unreachable, timed out (10 s) or answered a status other than 404 or 503 |
| `503` | `unavailable` | A backing service the route needs is not ready (readiness probe, cached for 2 s), or it answered 503 |

Two other components can answer before `api-edge`; their replies are registered in README §6 and checked by parity's raw fixtures (`tools/raw-http.ts`):

| Status | Body | Headers | From | When |
|---|---|---|---|---|
| `400`, `408`, `501` | Envoy's own | `Content-Length`, `Content-Type`, `Date`, `Server`, `Connection` | Ingress gateway | Malformed or unusual request forms (C-12, C-13, C-14), on any route: the gateway decides before routing |
| `400` | `400 Bad Request`, no trailing newline | `Content-Type: text/plain; charset=utf-8`, `Transfer-Encoding: chunked` (no `Content-Length`), plus the ingress headers | Knative activator (Chapter 3) | Invalid percent-encoding in an `/api/` path (C-14). Only on `/api/`: the same path under `/m/` still reaches its service and returns `404`, as in Chapter 0 |
| None: connection closed with no response | None (zero bytes) | None | Ingress gateway (Chapter 1 onwards) | The client half-closes (sends FIN) immediately after a complete request (C-13), on any route. The gateway does not support a half-closed downstream and closes the connection; Chapter 0 answers normally. Only the immediate FIN is pinned: a FIN after the gateway has finished the response leaves a normal response, and a FIN in between can close the connection after the request was forwarded upstream (inferred, not probed) |

The activator's `400` is the only API response not framed with `Content-Length`; it is a C-14 entry, not part of the contract for well-formed requests. Any request that is well-formed under RFC 9112 reaches `api-edge` and gets Chapter 0's status and values (JSON formatting aside, see below), with one exception: a well-formed request whose client half-closes the connection immediately after sending it gets no response at all (C-13, the last row above).

**JSON formatting.** Chapter 0 pretty-prints with sorted keys; Chapters 1 onwards emit compact JSON with keys in the order listed below. Key order and whitespace are not part of the contract. Values are.

## 3. Money encoding

All monetary fields (`amount`, `fee`, `payout`) are **JSON integers in the minor unit**. They are never strings, never fractional and never in exponent notation.

Servers hold money as `BigInt` from parse to serialisation and write each value as a raw JSON number token (`JSON.rawJSON`), so a value beyond 2^53 − 1 is written exactly rather than rounded. Clients SHOULD parse these fields without passing them through an IEEE 754 double. In Node 24, for example:

```js
const value = JSON.parse(text, (key, entry, context) =>
  ["amount", "fee", "payout"].includes(key) ? BigInt(context.source) : entry);
```

With the seeded data every value fits comfortably in a double. The encoding exists so that correctness does not depend on that.

From Chapter 5 the services that compute the figures (`settlement` and the kernel it uses) are Rust and hold money as 64-bit integers with checked arithmetic: a sum or fee beyond 2^63 − 1 is an error, where `BigInt` would carry on. `api-edge`, which writes the responses, still uses `BigInt` as above. The seeded figures are far below either limit.

Rates are integers in basis points; they are used to compute fees and are not exposed by the API (`fee_bp` is removed from merchant records). The fee on each approved transaction is `amount × fee_bp / 10000`, truncated; a day's `fee` is the sum of its transactions' fees, and `payout = amount − fee`. Cancelled transactions are excluded from every figure.

From Chapter 5 the desktop client shows a period's rate, as the portal's period page does, by deriving it from this API: with `amount` A, `fee` F and `transactions` N from §4.4, the rate lies between 10000·F / A and (10000·F + 9999·N) / A basis points, and the client shows it only when exactly one whole number lies in that range (true of every seeded period). A period with no transactions gives no range, and the client says the rate cannot be derived. This is a client-side inference, not part of the API.

`transactions` (a count) is an ordinary JSON integer.

## 4. Routes

### 4.1 `GET /api/merchants.json`

All merchants with their agency and distributor (the tenant hierarchy, README §4.2), in ascending `merchant_id` order. Backed by `hierarchy`.

```json
[
  {
    "merchant_id": "M001",
    "merchant_name": "…",
    "agency_id": "…",
    "agency_name": "…",
    "distributor_id": "…",
    "distributor_name": "…"
  }
]
```

All fields are strings. Merchant IDs match `M` followed by three digits.

### 4.2 `GET /api/periods.json`

Every settlement period (calendar month) that has at least one approved transaction for any merchant, ascending. Backed by `settlement`.

```json
{ "periods": ["2026-07", "…"] }
```

### 4.3 `GET /api/counter.json` (FR-4)

How many times the Button (FR-3) has been pressed, in total and per merchant. Backed by `counter`.

```json
{"total":3,"by_merchant":{"M001":2,"M007":1},"counted_at":"2026-12-04 07:15:00 UTC"}
```

| Field | Type | Meaning |
|---|---|---|
| `total` | integer | Presses across all merchants |
| `by_merchant` | object | Merchant ID → presses. Merchants with no presses are absent, not zero. |
| `counted_at` | string | `YYYY-MM-DD HH:MM:SS UTC` |

A press is, broadly, a statement CSV download (§5) answered `200`; the exact rule for downloads interrupted mid-response is set out in the architecture documents under `docs/architecture/` and enforced by parity. From Chapter 1 each press is an event on Kafka and `counter` is a projection of that topic; Chapter 0 counts `200` CSV lines in its access log.

`counted_at` differs by chapter and is excluded from parity: in Chapter 0 it is the time of the last `build` (cron, once a minute), from Chapter 2 it is the time the request was answered.

### 4.4 `GET /api/m/{merchant_id}/{period}/summary.json` (FR-1)

Settlement summary for one merchant and one period. Backed by `settlement`.

| Parameter | Pattern |
|---|---|
| `merchant_id` | `M` and three digits, e.g. `M001` |
| `period` | `YYYY-MM`, e.g. `2026-07` |

```json
{"merchant_id":"M001","period":"2026-07","transactions":2316,"amount":572706700,"fee":18898265,"payout":553808435}
```

| Field | Type | Meaning |
|---|---|---|
| `merchant_id` | string | As requested |
| `period` | string | As requested |
| `transactions` | integer | Approved transactions in the period |
| `amount` | money | Transaction total |
| `fee` | money | Fee total |
| `payout` | money | Expected payout, `amount − fee` |

`404` if the merchant does not exist or the period is not one of `/api/periods.json`. A known merchant with no approved transactions in a known period returns `200` with every figure `0`.

### 4.5 `GET /api/m/{merchant_id}/{period}/daily.json` (FR-2)

Daily breakdown for one merchant and one period, one row per calendar day that has at least one approved transaction, in ascending date order. Days without transactions are omitted, not zero-filled. Parameters and `404` conditions are as for §4.4; an empty period returns `[]`.

```json
[
  {"date":"2026-07-01","settlement_date":"2026-07-03","transactions":3,"amount":247300,"fee":8160,"payout":239140}
]
```

| Field | Type | Meaning |
|---|---|---|
| `date` | string | Transaction date, `YYYY-MM-DD` |
| `settlement_date` | string | `date` plus two calendar days |
| `transactions` | integer | Approved transactions that day |
| `amount` | money | Transaction total |
| `fee` | money | Fee total |
| `payout` | money | `amount − fee` |

The rows sum to the period's summary (§4.4).

The summary example in §4.4 is the seeded figure for M001, 2026-07, as recorded in `golden/summary.tsv`. The daily row and the counter example are illustrative of shape only.

## 5. Related routes outside `/api/`

These are part of the dashboard but not of FR-5. They are listed so that the press semantics above are complete.

| Route | Purpose | Served by (Chapter 2) |
|---|---|---|
| `GET /m/{merchant_id}/{period}.csv` | **The Button** (FR-3): the settlement statement. `200` with `Content-Type: text/csv; charset=utf-8`, `Content-Length` and `Content-Disposition`; each `200` is one press. | `button-worker` (workerd, C-09; the Worker is Rust from Chapter 5) |
| `POST /i/button-hovered` | Hover beacon (C-11). `204`; not a press. | `interactions` (Rust from Chapter 5) |

The statement CSV has the columns `date,settlement_date,transactions,amount,fee,payout`, one row per day as in §4.5, and a final `TOTAL` row whose figures equal §4.4. Its bytes are checked against `golden/statements.sha256`.

## 6. Verification

`node tools/parity.ts` (README §11) fetches every API route for every merchant and period through the ingress and compares the parsed values with Chapter 0's files, ignoring `counted_at`. It also checks the `404` and `405` cases, the path variants of `/api/periods.json` and `/api/m/M001/2026-07/summary.json` listed under Path (each `404` `not found`, as measured on Chapter 0), the activator's C-14 `400`, and the press delta of every request it makes. From Chapter 5 `node tools/desktop-check.ts` (README §11) also reads every page's figures through the desktop client, which gets them from this API, and compares them with Chapter 0's.
