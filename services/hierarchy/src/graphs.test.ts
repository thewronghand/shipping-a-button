import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import neo4j from "neo4j-driver";
import { Graphs, nodeParameters, schemaMatches, storedFee } from "./graphs.ts";
import { retryStore } from "./retry.ts";

test("Neo4j merchant writes use driver integers and reads reject stored FLOAT rates", () => {
  const parameters = nodeParameters({ schema_version: 1, event_id: "node:M001", type: "MerchantRegistered", merchant_id: "M001", name: "Synthetic", fee_bp: 330 });
  assert.ok(neo4j.isInt(parameters.bp));
  assert.equal(parameters.bp.toNumber(), 330);
  assert.equal(storedFee(parameters.bp, "INTEGER NOT NULL"), 330);
  assert.throws(() => storedFee(330, "FLOAT NOT NULL"), /must be INTEGER/);
  assert.throws(() => storedFee(neo4j.int("9007199254740993"), "INTEGER NOT NULL"), /integer/);
});

test("initialization rebuilds legacy FLOAT nodes, writes integers and does not alter an unchanged Dgraph schema", async () => {
  let drift = true;
  let alters = 0;
  let errorBody = false;
  const writes: { query: string; parameters?: Record<string, unknown> }[] = [];
  const driver = {
    verifyConnectivity: async () => {}, close: async () => {},
    executeQuery: async (query: string, parameters?: Record<string, unknown>) => {
      writes.push({ query, parameters });
      if (query.includes("DETACH DELETE")) drift = false;
      return { records: query.includes("RETURN n.id LIMIT 1") && drift ? [{ get: () => "M001" }] : [] };
    },
  };
  const server = createServer((request, response) => {
    if (errorBody) { response.writeHead(503); response.end("no healthy upstream"); return; }
    if (request.url === "/alter") alters++;
    response.end(JSON.stringify({ data: { schema: [
      { predicate: "acme.id", type: "string", index: true, tokenizer: ["exact"], upsert: true },
      { predicate: "acme.kind", type: "string", index: true, tokenizer: ["exact"] },
      { predicate: "acme.name", type: "string" }, { predicate: "acme.fee_bp", type: "int" }, { predicate: "acme.parent", type: "uid" },
    ] } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const graphs = new Graphs(driver, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  try {
    await graphs.initialize();
    await graphs.initialize();
    assert.equal(writes.filter((entry) => entry.query.includes("DETACH DELETE")).length, 1);
    assert.equal(alters, 0);
    await graphs.apply({ schema_version: 1, event_id: "node:M001", type: "MerchantRegistered", merchant_id: "M001", name: "Synthetic", fee_bp: 330 });
    const bp = writes.find((entry) => entry.query.includes("SET n.name"))?.parameters?.bp;
    assert.ok(neo4j.isInt(bp));
    assert.equal(bp.toNumber(), 330);
    errorBody = true;
    await assert.rejects(graphs.initialize({ signal: AbortSignal.timeout(30) }), /aborted/);
    assert.equal(await graphs.healthy(), false);
  } finally { await graphs.close(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});

test("graph initialization and a half-applied event retry with backoff; readiness checks both node/edge counts", async () => {
  let connections = 0;
  let neoWrites = 0;
  let mutations = 0;
  let nodes = 27;
  let edges = 24;
  let neoNodes = 27;
  let neoEdges = 24;
  let offline = false;
  const waits: number[] = [];
  const wait = async (ms: number): Promise<void> => { waits.push(ms); };
  const driver = {
    verifyConnectivity: async () => { if (++connections < 3) throw new Error("Neo4j restarting"); }, close: async () => {},
    executeQuery: async (query: string) => {
      if (query.includes("SET n.name")) neoWrites++;
      return { records: query.includes("AS nodes") ? [{ get: (key: string) => neo4j.int(key === "nodes" ? neoNodes : neoEdges) }] : [] };
    },
  };
  const server = createServer((request, response) => {
    if (offline) { response.writeHead(503); response.end("private store outage"); return; }
    if (request.url?.startsWith("/mutate") && ++mutations === 1) { response.writeHead(503); response.end("Dgraph restarting"); return; }
    response.end(JSON.stringify({ data: { nodes: [{ total: nodes }], edges: [{ total: edges }] } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const graphs = new Graphs(driver, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  try {
    await graphs.initialize({ wait });
    assert.deepEqual(waits, [250, 500]);
    let beats = 0;
    await graphs.apply({ schema_version: 1, event_id: "node:M001", type: "MerchantRegistered", merchant_id: "M001", name: "Shop", fee_bp: 330 }, { wait, heartbeat: async () => { beats++; } });
    assert.equal(neoWrites, 2, "retry the same idempotent event when only Neo4j succeeded");
    assert.equal(mutations, 2);
    assert.equal(beats, 2, "keep the Kafka session alive across store retries");
    assert.deepEqual(waits, [250, 500, 250]);
    assert.equal(await graphs.healthy(), true);
    for (const count of [0, 26, 28]) { nodes = count; assert.equal(await graphs.healthy(), false); }
    nodes = 27;
    edges = 23; assert.equal(await graphs.healthy(), false);
    edges = 24;
    neoNodes = 0; assert.equal(await graphs.healthy(), false);
    neoNodes = 27;
    neoEdges = 25; assert.equal(await graphs.healthy(), false);
    neoEdges = 24;
    offline = true; assert.equal(await graphs.healthy(), false);
    offline = false; assert.equal(await graphs.healthy(), true);
  } finally { await graphs.close(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});

test("store backoff is capped, cancellation stops retries and heartbeat failure is propagated", async () => {
  const abort = new AbortController();
  const waits: number[] = [];
  await assert.rejects(retryStore(async () => { throw new Error("offline"); }, "test", {
    signal: abort.signal,
    wait: async (ms) => { waits.push(ms); if (waits.length === 8) abort.abort(); },
  }), /aborted/);
  assert.deepEqual(waits, [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000]);
  let attempts = 0;
  await assert.rejects(retryStore(async () => { attempts++; }, "test", { heartbeat: async () => { throw new Error("lost assignment"); } }), /lost assignment/);
  assert.equal(attempts, 0);
});

test("Dgraph schema comparison tolerates omitted defaults and ignores unrelated predicates", () => {
  const rows = [
    { predicate: "acme.id", type: "string", index: true, tokenizer: ["exact"], upsert: true },
    { predicate: "acme.kind", type: "string", index: true, tokenizer: ["exact"] },
    { predicate: "acme.name", type: "string", index: false },
    { predicate: "acme.fee_bp", type: "int" },
    { predicate: "acme.parent", type: "uid" },
    { predicate: "dgraph.type", type: "string", list: true },
  ];
  assert.equal(schemaMatches(rows), true);
  assert.equal(schemaMatches(rows.filter((row) => row.predicate !== "acme.name")), false);
  assert.equal(schemaMatches(rows.map((row) => row.predicate === "acme.fee_bp" ? { ...row, type: "float" } : row)), false);
  assert.equal(schemaMatches(rows.map((row) => row.predicate === "acme.id" ? { ...row, tokenizer: ["term"] } : row)), false);
});
