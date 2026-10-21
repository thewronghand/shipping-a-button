import neo4j from "neo4j-driver";
import { integer, object, string } from "@acme/kernel";
import type { EdgeEvent, Merchant, NodeEvent } from "@acme/kernel";

export class Graphs {
  private driver = neo4j.driver(process.env.NEO4J_URL ?? "bolt://neo4j.acme-data.svc.cluster.local:7687", undefined, {
    disableLosslessIntegers: true, maxConnectionPoolSize: 5, connectionTimeout: 10_000,
  });
  private dgraph = process.env.DGRAPH_URL ?? "http://dgraph.acme-data.svc.cluster.local:8080";

  private async dgraphRequest(path: string, body: string, contentType = "application/dql"): Promise<Record<string, unknown>> {
    const response = await fetch(this.dgraph + path, { method: "POST", headers: { "Content-Type": contentType }, body, signal: AbortSignal.timeout(10_000) });
    const result = object(await response.json() as unknown);
    if (!response.ok || result.errors !== undefined) throw new Error(`Dgraph ${response.status}: ${JSON.stringify(result.errors ?? result)}`);
    return result;
  }

  async initialize(): Promise<void> {
    await this.driver.verifyConnectivity();
    await this.driver.executeQuery("CREATE CONSTRAINT acme_id IF NOT EXISTS FOR (n:Acme) REQUIRE n.id IS UNIQUE");
    await this.dgraphRequest("/alter", `acme.id: string @index(exact) @upsert .
acme.kind: string @index(exact) .
acme.name: string .
acme.fee_bp: int .
acme.parent: uid .`, "text/plain");
  }

  async apply(event: NodeEvent | EdgeEvent): Promise<void> {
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
    const id = event.type === "DistributorRegistered" ? event.distributor_id : event.type === "AgencyRegistered" ? event.agency_id : event.merchant_id;
    const kind = event.type === "DistributorRegistered" ? "distributor" : event.type === "AgencyRegistered" ? "agency" : "merchant";
    const bp = event.type === "MerchantRegistered" ? event.fee_bp : null;
    await this.driver.executeQuery("MERGE (n:Acme {id: $id}) SET n.name = $name, n.kind = $kind, n.fee_bp = $bp", { id, name: event.name, kind, bp });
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

  async merchants(mid?: string): Promise<Merchant[]> {
    const [neo, dgraph] = await Promise.all([
      this.driver.executeQuery(`MATCH (m:Acme {kind: 'merchant'})-[:BELONGS_TO]->(a:Acme {kind: 'agency'})-[:BELONGS_TO]->(d:Acme {kind: 'distributor'})
WHERE $mid IS NULL OR m.id = $mid
RETURN m.id AS merchant_id, m.name AS merchant_name, m.fee_bp AS fee_bp,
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
      fee_bp: integer(record.get("fee_bp") as unknown),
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
