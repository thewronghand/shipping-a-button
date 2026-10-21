import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import neo4j from "neo4j-driver";
import { Graphs, nodeParameters, schemaMatches, storedFee } from "./graphs.ts";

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
    await assert.rejects(graphs.initialize(), /Dgraph 503: no healthy upstream/);
  } finally { await graphs.close(); await new Promise<void>((resolve) => server.close(() => resolve())); }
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
