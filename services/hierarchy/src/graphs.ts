import neo4j from "neo4j-driver";
import { inputCounts, integer, object, string, topics } from "@acme/kernel";
import type { EdgeEvent, Merchant, NodeEvent } from "@acme/kernel";
import { retryStore } from "./retry.ts";
import type { StoreRetry } from "./retry.ts";

const schema = [
  { predicate: "acme.id", type: "string", index: true, tokenizer: ["exact"], upsert: true },
  { predicate: "acme.kind", type: "string", index: true, tokenizer: ["exact"] },
  { predicate: "acme.name", type: "string" },
  { predicate: "acme.fee_bp", type: "int" },
  { predicate: "acme.parent", type: "uid" },
];

export function schemaMatches(rows: unknown): boolean {
  if (!Array.isArray(rows)) return false;
  const normalize = (value: unknown): unknown => {
    const row = object(value);
    return { predicate: row.predicate, type: row.type, index: row.index === true, upsert: row.upsert === true,
      list: row.list === true, reverse: row.reverse === true, count: row.count === true, lang: row.lang === true,
      tokenizer: Array.isArray(row.tokenizer) ? [...row.tokenizer].sort() : [] };
  };
  return schema.every((expected) => {
    const found = rows.find((row: unknown) => object(row).predicate === expected.predicate);
    return found !== undefined && JSON.stringify(normalize(found)) === JSON.stringify(normalize(expected));
  });
}

export function nodeParameters(event: NodeEvent): Record<string, string | ReturnType<typeof neo4j.int> | null> {
  return {
    id: event.type === "DistributorRegistered" ? event.distributor_id : event.type === "AgencyRegistered" ? event.agency_id : event.merchant_id,
    name: event.name,
    kind: event.type === "DistributorRegistered" ? "distributor" : event.type === "AgencyRegistered" ? "agency" : "merchant",
    bp: event.type === "MerchantRegistered" ? neo4j.int(integer(event.fee_bp)) : null,
  };
}

export function storedFee(value: unknown, storedType: unknown): number {
  if (storedType !== "INTEGER NOT NULL" || !neo4j.isInt(value)) throw new Error(`Neo4j fee_bp must be INTEGER, got ${String(storedType)}`);
  return integer(value.toNumber());
}

interface GraphDriver {
  verifyConnectivity(): Promise<unknown>;
  executeQuery(query: string, parameters?: Record<string, unknown>): Promise<{ records: { get(key: string): unknown }[] }>;
  close(): Promise<void>;
}

export class Graphs {
  private driver: GraphDriver;
  private dgraph: string;

  constructor(driver: GraphDriver = neo4j.driver(process.env.NEO4J_URL ?? "bolt://neo4j.acme-data.svc.cluster.local:7687", undefined, {
    maxConnectionPoolSize: 5, connectionTimeout: 10_000,
  }), dgraph = process.env.DGRAPH_URL ?? "http://dgraph.acme-data.svc.cluster.local:8080") {
    this.driver = driver;
    this.dgraph = dgraph;
  }

  private async dgraphRequest(path: string, body: string, contentType = "application/dql"): Promise<Record<string, unknown>> {
    const response = await fetch(this.dgraph + path, { method: "POST", headers: { "Content-Type": contentType }, body, signal: AbortSignal.timeout(10_000) });
    const text = await response.text();
    if (!response.ok) throw new Error(`Dgraph ${response.status}: ${text.slice(0, 1_024)}`);
    let result: Record<string, unknown>;
    try { result = object(JSON.parse(text) as unknown); }
    catch { throw new Error(`Dgraph ${response.status}: expected JSON, got ${text.slice(0, 1_024)}`); }
    if (result.errors !== undefined) throw new Error(`Dgraph ${response.status}: ${JSON.stringify(result.errors)}`);
    return result;
  }

  async initialize(retry: StoreRetry = {}): Promise<void> {
    await retryStore(() => this.initializeOnce(), "Graph initialization", retry);
  }

  private async initializeOnce(): Promise<void> {
    await this.driver.verifyConnectivity();
    await this.driver.executeQuery("CREATE CONSTRAINT acme_id IF NOT EXISTS FOR (n:Acme) REQUIRE n.id IS UNIQUE");
    // Older projections wrote JS numbers as FLOAT. Rebuild only our Neo4j
    // projection before replay; the immutable Kafka log remains authoritative.
    const drift = await this.driver.executeQuery("MATCH (n:Acme) WHERE n.fee_bp IS NOT NULL AND valueType(n.fee_bp) <> 'INTEGER NOT NULL' RETURN n.id LIMIT 1");
    if (drift.records.length) {
      console.warn("Neo4j fee_bp type drift: rebuilding Acme projection from Kafka");
      await this.driver.executeQuery("MATCH (n:Acme) DETACH DELETE n");
    }
    const current = await this.dgraphRequest("/query", `schema(pred: [${schema.map((row) => row.predicate).join(", ")}]) { type index tokenizer upsert list reverse count lang }`);
    if (!schemaMatches(object(current.data).schema)) await this.dgraphRequest("/alter", `acme.id: string @index(exact) @upsert .
acme.kind: string @index(exact) .
acme.name: string .
acme.fee_bp: int .
acme.parent: uid .`, "text/plain");
  }

  async apply(event: NodeEvent | EdgeEvent, retry: StoreRetry = {}): Promise<void> {
    // Both stores' writes are idempotent, including a successful Neo4j write
    // followed by an unavailable Dgraph. Kafka advances only after both apply.
    await retryStore(() => this.applyOnce(event), `Graph event ${event.event_id}`, retry);
  }

  private async applyOnce(event: NodeEvent | EdgeEvent): Promise<void> {
    if (event.type === "EdgeAdded") {
      await this.driver.executeQuery("MERGE (p:Acme {id: $parent}) MERGE (c:Acme {id: $child}) MERGE (c)-[:BELONGS_TO]->(p)", { parent: event.parent_id, child: event.child_id });
      await this.dgraphRequest("/mutate?commitNow=true", `upsert {
  query { p as var(func: eq(acme.id, ${JSON.stringify(event.parent_id)})) c as var(func: eq(acme.id, ${JSON.stringify(event.child_id)})) }
  mutation { set {
    uid(p) <acme.id> ${JSON.stringify(event.parent_id)} .
    uid(c) <acme.id> ${JSON.stringify(event.child_id)} .
    uid(c) <acme.parent> uid(p) .
  } }
}`, "application/rdf");
      return;
    }
    const parameters = nodeParameters(event);
    const { id, kind } = parameters;
    const bp = event.type === "MerchantRegistered" ? event.fee_bp : null;
    await this.driver.executeQuery("MERGE (n:Acme {id: $id}) SET n.name = $name, n.kind = $kind, n.fee_bp = $bp", parameters);
    await this.dgraphRequest("/mutate?commitNow=true", `upsert {
  query { n as var(func: eq(acme.id, ${JSON.stringify(id)})) }
  mutation { set {
    uid(n) <acme.id> ${JSON.stringify(id)} .
    uid(n) <acme.name> ${JSON.stringify(event.name)} .
    uid(n) <acme.kind> ${JSON.stringify(kind)} .
    ${bp === null ? "" : `uid(n) <acme.fee_bp> "${bp}"^^<xs:int> .`}
  } }
}`, "application/rdf");
  }

  async healthy(): Promise<boolean> {
    try {
      const [neo, dgraph] = await Promise.all([
        this.driver.executeQuery("MATCH (n:Acme) OPTIONAL MATCH (n)-[r:BELONGS_TO]->(:Acme) RETURN count(DISTINCT n) AS nodes, count(r) AS edges"),
        this.dgraphRequest("/query", `{ nodes(func: has(acme.id)) { total: count(uid) }
  var(func: has(acme.parent)) { parents as count(acme.parent) }
  edges() { total: sum(val(parents)) } }`),
      ]);
      const record = neo.records[0];
      const count = (value: unknown): number => {
        if (!neo4j.isInt(value)) throw new Error("Expected a Neo4j integer count");
        return integer(value.toNumber());
      };
      const total = (rows: unknown): number => {
        if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Expected a Dgraph count row");
        return integer(object(rows[0]).total);
      };
      const data = object(dgraph.data);
      return record !== undefined && count(record.get("nodes")) === inputCounts[topics.nodes]
        && count(record.get("edges")) === inputCounts[topics.edges]
        && total(data.nodes) === inputCounts[topics.nodes] && total(data.edges) === inputCounts[topics.edges];
    } catch (error: unknown) { console.warn("Graph readiness unavailable", error); return false; }
  }

  async merchants(mid?: string): Promise<Merchant[]> {
    const [neo, dgraph] = await Promise.all([
      this.driver.executeQuery(`MATCH (m:Acme {kind: 'merchant'})-[:BELONGS_TO]->(a:Acme {kind: 'agency'})-[:BELONGS_TO]->(d:Acme {kind: 'distributor'})
WHERE $mid IS NULL OR m.id = $mid
RETURN m.id AS merchant_id, m.name AS merchant_name, m.fee_bp AS fee_bp, valueType(m.fee_bp) AS fee_type,
a.id AS agency_id, a.name AS agency_name, d.id AS distributor_id, d.name AS distributor_name ORDER BY m.id`, { mid: mid ?? null }),
      this.dgraphRequest("/query", `{ merchants(func: eq(acme.kind, "merchant"), orderasc: acme.id) ${mid ? `@filter(eq(acme.id, ${JSON.stringify(mid)}))` : ""} {
  merchant_id: acme.id merchant_name: acme.name fee_bp: acme.fee_bp
  agency: acme.parent { agency_id: acme.id agency_name: acme.name
    distributor: acme.parent { distributor_id: acme.id distributor_name: acme.name }
  }
} }`),
    ]);
    const fromNeo: Merchant[] = neo.records.map((record) => ({
      merchant_id: string(record.get("merchant_id")), merchant_name: string(record.get("merchant_name")),
      agency_id: string(record.get("agency_id")), agency_name: string(record.get("agency_name")),
      distributor_id: string(record.get("distributor_id")), distributor_name: string(record.get("distributor_name")),
      fee_bp: storedFee(record.get("fee_bp") as unknown, record.get("fee_type") as unknown),
    }));
    const rows = object(dgraph.data).merchants;
    if (!Array.isArray(rows)) throw new Error("Invalid Dgraph merchant projection");
    const fromDgraph: Merchant[] = rows.map((value: unknown) => {
      const row = object(value);
      const agency = object(row.agency);
      const distributor = object(agency.distributor);
      return {
        merchant_id: string(row.merchant_id), merchant_name: string(row.merchant_name),
        agency_id: string(agency.agency_id), agency_name: string(agency.agency_name),
        distributor_id: string(distributor.distributor_id), distributor_name: string(distributor.distributor_name),
        fee_bp: integer(row.fee_bp),
      };
    });
    if (JSON.stringify(fromNeo) !== JSON.stringify(fromDgraph)) {
      throw new Error(`Graph disagreement: Neo4j and Dgraph merchant projections differ (${mid ?? "all merchants"}); Neo4j=${JSON.stringify(fromNeo)} Dgraph=${JSON.stringify(fromDgraph)}`);
    }
    return fromNeo;
  }

  async close(): Promise<void> { await this.driver.close(); }
}
