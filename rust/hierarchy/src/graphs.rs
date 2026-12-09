//! Port of `services/hierarchy/src/graphs.ts`: the merchant hierarchy kept
//! in Neo4j (over Bolt, neo4rs) and in Dgraph (over its HTTP API), each
//! write idempotent, each read checked against the other store.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use acme_kernel::events::{input_count, topics, Event};
use acme_kernel::figures::Merchant;
use acme_kernel::json::stringify;
use acme_kernel::validation::{integer, integer_value, object, string};
use acme_kernel::{Error, Result};
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::{json, Map, Value};
use tokio::sync::Semaphore;
use tokio::time::Instant;

use crate::retry::{retry_store, StoreRetry};

/// A Neo4j value as the hierarchy reads and writes it.
#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Null,
    Integer(i64),
    Float(f64),
    String(String),
    /// Any other Bolt value, described for error messages.
    Other(String),
}

impl fmt::Display for Cell {
    /// `String(value)`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Cell::Null => f.write_str("null"),
            Cell::Integer(value) => write!(f, "{value}"),
            Cell::Float(value) => write!(f, "{value}"),
            Cell::String(value) | Cell::Other(value) => f.write_str(value),
        }
    }
}

pub type Parameters = Vec<(&'static str, Cell)>;
pub type Record = HashMap<String, Cell>;

/// `record.get(key)`: a missing key is an error, as in neo4j-driver.
fn get<'a>(record: &'a Record, key: &str) -> Result<&'a Cell> {
    record
        .get(key)
        .ok_or_else(|| Error::new(format!("This record has no field with key '{key}'")))
}

fn text(cell: &Cell) -> Result<String> {
    match cell {
        Cell::String(value) => Ok(value.clone()),
        _ => Err(Error::new("Expected a string")),
    }
}

/// The part of the Neo4j driver the hierarchy uses.
pub trait GraphDriver: Send + Sync + 'static {
    fn verify_connectivity(&self) -> impl Future<Output = Result<()>> + Send;
    fn execute_query(
        &self,
        query: &str,
        parameters: Parameters,
    ) -> impl Future<Output = Result<Vec<Record>>> + Send;
    /// `driver.close()`.
    fn close(&self) -> impl Future<Output = ()> + Send {
        async {}
    }
}

/// The real Neo4j driver.
///
/// neo4rs puts a query's connection back in its pool when the query's future
/// is dropped, even with the answer still unread (the bound below drops it,
/// and so does a readiness probe that hangs up). The pool's RESET check on
/// reuse reads the first unread message; when that is a stale SUCCESS the
/// check passes, and the next queries read other queries' answers. So each
/// operation borrows a whole client holding at most one connection, and
/// returns it only once its query was read to the end; the client of an
/// operation that failed or was dropped is discarded with its connection.
pub struct Neo4j {
    config: neo4rs::Config,
    /// Clients ready for the next query; None once closed.
    idle: Mutex<Option<Vec<neo4rs::Graph>>>,
    /// One per client in use: neo4j-driver's `maxConnectionPoolSize`.
    slots: Semaphore,
    timeout: Duration,
}

/// The most clients in use at once, one connection each: neo4j-driver's
/// `maxConnectionPoolSize: 5`.
const POOL_SIZE: usize = 5;

// neo4j-driver `connectionTimeout`: it fails a connection not established
// within 10 s, so a black-holed Neo4j cannot hold an operation (and with it
// the shutdown) past its 20 s deadline. neo4rs has no connection timeout (it
// opens its pooled connections without one), so each whole operation is
// bounded by the same 10 s instead; unlike neo4j-driver, that also fails a
// query stalled on an open connection, so the error names the operation, not
// the connection.
const CONNECTION_TIMEOUT: Duration = Duration::from_millis(10_000);

fn neo4j_error(error: impl fmt::Display) -> Error {
    Error::new(error.to_string())
}

impl Neo4j {
    /// `neo4j.driver(url, undefined, { maxConnectionPoolSize: 5 })`: no
    /// authentication (the store runs with NEO4J_AUTH=none); connections
    /// open on first use.
    pub async fn connect(url: &str) -> Result<Self> {
        let config = neo4rs::ConfigBuilder::new()
            .uri(url)
            .user("")
            .password("")
            .max_connections(1)
            .build()
            .map_err(neo4j_error)?;
        // The first client, which also checks the URL now.
        let graph = neo4rs::Graph::connect(config.clone())
            .await
            .map_err(neo4j_error)?;
        Ok(Self {
            config,
            idle: Mutex::new(Some(vec![graph])),
            slots: Semaphore::new(POOL_SIZE),
            timeout: CONNECTION_TIMEOUT,
        })
    }

    fn idle(&self) -> MutexGuard<'_, Option<Vec<neo4rs::Graph>>> {
        self.idle.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn query(&self, query: &str, parameters: Parameters) -> Result<Vec<Record>> {
        let closed = || Error::new("Pool is closed, it is no more able to serve requests.");
        let _slot = self.slots.acquire().await.map_err(|_| closed())?;
        let idle = self.idle().as_mut().ok_or_else(closed)?.pop();
        let graph = match idle {
            Some(graph) => graph,
            None => neo4rs::Graph::connect(self.config.clone())
                .await
                .map_err(neo4j_error)?,
        };
        // An error or a drop before the end discards `graph`.
        let records = Self::read(&graph, query, parameters).await?;
        if let Some(idle) = self.idle().as_mut() {
            idle.push(graph);
        }
        Ok(records)
    }

    async fn read(
        graph: &neo4rs::Graph,
        query: &str,
        parameters: Parameters,
    ) -> Result<Vec<Record>> {
        let mut statement = neo4rs::query(query);
        for (key, value) in parameters {
            statement = statement.param(key, bolt(value));
        }
        let mut rows = graph.execute(statement).await.map_err(neo4j_error)?;
        let mut records = Vec::new();
        while let Some(row) = rows.next().await.map_err(neo4j_error)? {
            let values: HashMap<String, neo4rs::BoltType> = row.to().map_err(neo4j_error)?;
            records.push(
                values
                    .into_iter()
                    .map(|(key, value)| (key, cell(value)))
                    .collect(),
            );
        }
        Ok(records)
    }
}

fn bolt(cell: Cell) -> neo4rs::BoltType {
    match cell {
        Cell::Null => neo4rs::BoltType::Null(neo4rs::BoltNull),
        Cell::Integer(value) => value.into(),
        Cell::Float(value) => value.into(),
        Cell::String(value) | Cell::Other(value) => value.into(),
    }
}

fn cell(value: neo4rs::BoltType) -> Cell {
    match value {
        neo4rs::BoltType::Null(_) => Cell::Null,
        neo4rs::BoltType::Integer(value) => Cell::Integer(value.value),
        neo4rs::BoltType::Float(value) => Cell::Float(value.value),
        neo4rs::BoltType::String(value) => Cell::String(value.value),
        other => Cell::Other(format!("{other:?}")),
    }
}

impl GraphDriver for Neo4j {
    /// `driver.verifyConnectivity()`: a round trip on a pooled connection.
    async fn verify_connectivity(&self) -> Result<()> {
        self.execute_query("RETURN 1", Vec::new()).await.map(|_| ())
    }

    /// `driver.executeQuery(query, parameters)`: an auto-committed query,
    /// read to the end, within `CONNECTION_TIMEOUT`.
    async fn execute_query(&self, query: &str, parameters: Parameters) -> Result<Vec<Record>> {
        tokio::time::timeout(self.timeout, self.query(query, parameters))
            .await
            .unwrap_or_else(|_| {
                Err(Error::new(format!(
                    "The Neo4j operation exceeded {:?}",
                    self.timeout
                )))
            })
    }

    /// Drops the pool: its idle connections close now, a query in progress
    /// keeps its own until it ends (neo4rs has no `close`). A query still
    /// waiting for a free connection fails, as does any later one, with
    /// "Pool is closed".
    async fn close(&self) {
        self.idle().take();
        self.slots.close();
    }
}

const SCHEMA_PREDICATES: [&str; 5] = [
    "acme.id",
    "acme.kind",
    "acme.name",
    "acme.fee_bp",
    "acme.parent",
];

fn schema() -> [Value; 5] {
    [
        json!({ "predicate": "acme.id", "type": "string", "index": true, "tokenizer": ["exact"], "upsert": true }),
        json!({ "predicate": "acme.kind", "type": "string", "index": true, "tokenizer": ["exact"] }),
        json!({ "predicate": "acme.name", "type": "string" }),
        json!({ "predicate": "acme.fee_bp", "type": "int" }),
        json!({ "predicate": "acme.parent", "type": "uid" }),
    ]
}

/// JavaScript's default array sort: by the elements' string forms in UTF-16
/// code unit order.
fn js_sort(values: &[Value]) -> Vec<Value> {
    let mut sorted = values.to_vec();
    sorted.sort_by_cached_key(|value| {
        let text = match value {
            Value::String(text) => text.clone(),
            Value::Null => "null".to_owned(),
            other => stringify(other),
        };
        text.encode_utf16().collect::<Vec<u16>>()
    });
    sorted
}

fn normalize(value: &Value) -> Result<Value> {
    let row = object(value)?;
    let flag = |key: &str| Value::Bool(row.get(key) == Some(&Value::Bool(true)));
    let mut normalized = Map::new();
    // An undefined member is left out by JSON.stringify.
    for key in ["predicate", "type"] {
        if let Some(value) = row.get(key) {
            normalized.insert(key.to_owned(), value.clone());
        }
    }
    for key in ["index", "upsert", "list", "reverse", "count", "lang"] {
        normalized.insert(key.to_owned(), flag(key));
    }
    let tokenizer = match row.get("tokenizer") {
        Some(Value::Array(values)) => js_sort(values),
        _ => Vec::new(),
    };
    normalized.insert("tokenizer".to_owned(), Value::Array(tokenizer));
    Ok(Value::Object(normalized))
}

/// `schemaMatches(rows)`: every expected predicate is present with the
/// expected definition, omitted defaults counting as false.
pub fn schema_matches(rows: Option<&Value>) -> Result<bool> {
    let Some(Value::Array(rows)) = rows else {
        return Ok(false);
    };
    for expected in schema() {
        let predicate = expected.get("predicate");
        let mut found = None;
        for row in rows {
            if object(row)?.get("predicate") == predicate {
                found = Some(row);
                break;
            }
        }
        let Some(found) = found else {
            return Ok(false);
        };
        if stringify(&normalize(found)?) != stringify(&normalize(&expected)?) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// `nodeParameters(event)`: the merchant rate is a Neo4j INTEGER.
pub fn node_parameters(event: &Event) -> Result<Parameters> {
    let (id, name, kind, bp) = match event {
        Event::DistributorRegistered(event) => (
            &event.distributor_id,
            &event.name,
            "distributor",
            Cell::Null,
        ),
        Event::AgencyRegistered(event) => (&event.agency_id, &event.name, "agency", Cell::Null),
        Event::MerchantRegistered(event) => {
            let bp = i64::try_from(integer(event.fee_bp)?)
                .map_err(|_| Error::new("Expected a nonnegative safe integer"))?;
            (
                &event.merchant_id,
                &event.name,
                "merchant",
                Cell::Integer(bp),
            )
        }
        _ => return Err(Error::new("Expected a node event")),
    };
    Ok(vec![
        ("id", Cell::String(id.clone())),
        ("name", Cell::String(name.clone())),
        ("kind", Cell::String(kind.to_owned())),
        ("bp", bp),
    ])
}

/// `storedFee(value, storedType)`.
pub fn stored_fee(value: &Cell, stored_type: &Cell) -> Result<u64> {
    match (value, stored_type) {
        (Cell::Integer(value), Cell::String(stored)) if stored == "INTEGER NOT NULL" => {
            let value = u64::try_from(*value)
                .map_err(|_| Error::new("Expected a nonnegative safe integer"))?;
            integer(value)
        }
        _ => Err(Error::new(format!(
            "Neo4j fee_bp must be INTEGER, got {stored_type}"
        ))),
    }
}

/// `text.slice(0, 1_024)`, counted in UTF-16 code units.
fn js_prefix(text: &str, units: usize) -> &str {
    let mut used = 0;
    for (index, character) in text.char_indices() {
        used += character.len_utf16();
        if used > units {
            return &text[..index];
        }
    }
    text
}

fn member<'a>(row: &'a Map<String, Value>, key: &str) -> &'a Value {
    row.get(key).unwrap_or(&Value::Null)
}

const DGRAPH_TIMEOUT: Duration = Duration::from_millis(10_000);

type DgraphClient = Client<HttpConnector, Full<Bytes>>;

pub struct Graphs<D> {
    driver: D,
    dgraph: String,
    client: DgraphClient,
}

impl<D: GraphDriver> Graphs<D> {
    pub fn new(driver: D, dgraph: String) -> Self {
        Self {
            driver,
            dgraph,
            client: Client::builder(TokioExecutor::new()).build_http(),
        }
    }

    /// `graphs.close()`: the Neo4j driver's.
    pub async fn close(&self) {
        self.driver.close().await;
    }

    /// A POST to Dgraph within 10 s: a non-2xx answer, a body that is not a
    /// JSON object, or a body with `errors` is an error.
    async fn dgraph_request(
        &self,
        path: &str,
        body: String,
        content_type: &str,
    ) -> Result<Map<String, Value>> {
        let deadline = Instant::now() + DGRAPH_TIMEOUT;
        let request = hyper::Request::post(format!("{}{path}", self.dgraph))
            .header(hyper::header::CONTENT_TYPE, content_type)
            .body(Full::new(Bytes::from(body)))
            .map_err(|error| Error::new(error.to_string()))?;
        let timed_out = || Error::new("The operation was aborted due to timeout");
        let response = match tokio::time::timeout_at(deadline, self.client.request(request)).await {
            Err(_) => return Err(timed_out()),
            Ok(Err(error)) => return Err(Error::new(format!("fetch failed: {error}"))),
            Ok(Ok(response)) => response,
        };
        let status = response.status().as_u16();
        let bytes = match tokio::time::timeout_at(deadline, response.into_body().collect()).await {
            Err(_) => return Err(timed_out()),
            Ok(Err(error)) => return Err(Error::new(error.to_string())),
            Ok(Ok(collected)) => collected.to_bytes(),
        };
        // `response.text()`: UTF-8 with replacement, a leading BOM removed.
        let decoded = String::from_utf8_lossy(&bytes);
        let text = decoded.strip_prefix('\u{feff}').unwrap_or(&decoded);
        if !(200..=299).contains(&status) {
            return Err(Error::new(format!(
                "Dgraph {status}: {}",
                js_prefix(text, 1_024)
            )));
        }
        let invalid = || {
            Error::new(format!(
                "Dgraph {status}: expected JSON, got {}",
                js_prefix(text, 1_024)
            ))
        };
        let value: Value = serde_json::from_str(text).map_err(|_| invalid())?;
        let Value::Object(result) = value else {
            return Err(invalid());
        };
        if let Some(errors) = result.get("errors") {
            return Err(Error::new(format!(
                "Dgraph {status}: {}",
                stringify(errors)
            )));
        }
        Ok(result)
    }

    pub async fn initialize(&self, retry: &StoreRetry) -> Result<()> {
        retry_store(|| self.initialize_once(), "Graph initialization", retry).await
    }

    async fn initialize_once(&self) -> Result<()> {
        self.driver.verify_connectivity().await?;
        self.driver
            .execute_query(
                "CREATE CONSTRAINT acme_id IF NOT EXISTS FOR (n:Acme) REQUIRE n.id IS UNIQUE",
                Vec::new(),
            )
            .await?;
        // Older projections wrote JS numbers as FLOAT. Rebuild only our Neo4j
        // projection before replay; the immutable Kafka log remains authoritative.
        let drift = self
            .driver
            .execute_query(
                "MATCH (n:Acme) WHERE n.fee_bp IS NOT NULL AND valueType(n.fee_bp) <> 'INTEGER NOT NULL' RETURN n.id LIMIT 1",
                Vec::new(),
            )
            .await?;
        if !drift.is_empty() {
            println!("Neo4j fee_bp type drift: rebuilding Acme projection from Kafka");
            self.driver
                .execute_query("MATCH (n:Acme) DETACH DELETE n", Vec::new())
                .await?;
        }
        let current = self
            .dgraph_request(
                "/query",
                format!(
                    "schema(pred: [{}]) {{ type index tokenizer upsert list reverse count lang }}",
                    SCHEMA_PREDICATES.join(", ")
                ),
                "application/dql",
            )
            .await?;
        if !schema_matches(object(member(&current, "data"))?.get("schema"))? {
            self.dgraph_request(
                "/alter",
                "acme.id: string @index(exact) @upsert .
acme.kind: string @index(exact) .
acme.name: string .
acme.fee_bp: int .
acme.parent: uid ."
                    .to_owned(),
                "text/plain",
            )
            .await?;
        }
        Ok(())
    }

    /// Both stores' writes are idempotent, including a successful Neo4j write
    /// followed by an unavailable Dgraph. Kafka advances only after both apply.
    pub async fn apply(&self, event: &Event, retry: &StoreRetry) -> Result<()> {
        let label = format!("Graph event {}", event.event_id());
        retry_store(|| self.apply_once(event), &label, retry).await
    }

    async fn apply_once(&self, event: &Event) -> Result<()> {
        if let Event::EdgeAdded(edge) = event {
            self.driver
                .execute_query(
                    "MERGE (p:Acme {id: $parent}) MERGE (c:Acme {id: $child}) MERGE (c)-[:BELONGS_TO]->(p)",
                    vec![
                        ("parent", Cell::String(edge.parent_id.clone())),
                        ("child", Cell::String(edge.child_id.clone())),
                    ],
                )
                .await?;
            let (parent, child) = (stringify(&edge.parent_id), stringify(&edge.child_id));
            self.dgraph_request(
                "/mutate?commitNow=true",
                format!(
                    "upsert {{
  query {{ p as var(func: eq(acme.id, {parent})) c as var(func: eq(acme.id, {child})) }}
  mutation {{ set {{
    uid(p) <acme.id> {parent} .
    uid(c) <acme.id> {child} .
    uid(c) <acme.parent> uid(p) .
  }} }}
}}"
                ),
                "application/rdf",
            )
            .await?;
            return Ok(());
        }
        let parameters = node_parameters(event)?;
        let (id, kind) = (parameters[0].1.to_string(), parameters[2].1.to_string());
        let (name, bp) = match event {
            Event::DistributorRegistered(event) => (&event.name, None),
            Event::AgencyRegistered(event) => (&event.name, None),
            Event::MerchantRegistered(event) => (&event.name, Some(event.fee_bp)),
            _ => return Err(Error::new("Expected a node event")),
        };
        self.driver
            .execute_query(
                "MERGE (n:Acme {id: $id}) SET n.name = $name, n.kind = $kind, n.fee_bp = $bp",
                parameters,
            )
            .await?;
        let fee = bp.map_or_else(String::new, |bp| {
            format!("uid(n) <acme.fee_bp> \"{bp}\"^^<xs:int> .")
        });
        let (id, name, kind) = (stringify(&id), stringify(name), stringify(&kind));
        self.dgraph_request(
            "/mutate?commitNow=true",
            format!(
                "upsert {{
  query {{ n as var(func: eq(acme.id, {id})) }}
  mutation {{ set {{
    uid(n) <acme.id> {id} .
    uid(n) <acme.name> {name} .
    uid(n) <acme.kind> {kind} .
    {fee}
  }} }}
}}"
            ),
            "application/rdf",
        )
        .await?;
        Ok(())
    }

    async fn counts(&self) -> Result<bool> {
        let (neo, dgraph) = tokio::join!(
            self.driver.execute_query(
                "MATCH (n:Acme) OPTIONAL MATCH (n)-[r:BELONGS_TO]->(:Acme) RETURN count(DISTINCT n) AS nodes, count(r) AS edges",
                Vec::new(),
            ),
            self.dgraph_request(
                "/query",
                "{ nodes(func: has(acme.id)) { total: count(uid) }
  var(func: has(acme.parent)) { parents as count(acme.parent) }
  edges() { total: sum(val(parents)) } }"
                    .to_owned(),
                "application/dql",
            ),
        );
        let (neo, dgraph) = (neo?, dgraph?);
        let count = |value: &Cell| match value {
            Cell::Integer(value) => {
                let value = u64::try_from(*value)
                    .map_err(|_| Error::new("Expected a nonnegative safe integer"))?;
                integer(value)
            }
            _ => Err(Error::new("Expected a Neo4j integer count")),
        };
        let total = |rows: &Value| match rows {
            Value::Array(rows) if rows.len() == 1 => integer_value(object(&rows[0])?.get("total")),
            _ => Err(Error::new("Expected a Dgraph count row")),
        };
        let expected = |topic| input_count(topic).and_then(|count| u64::try_from(count).ok());
        let (nodes, edges) = (expected(topics::NODES), expected(topics::EDGES));
        let data = object(member(&dgraph, "data"))?;
        let Some(record) = neo.first() else {
            return Ok(false);
        };
        Ok(Some(count(get(record, "nodes")?)?) == nodes
            && Some(count(get(record, "edges")?)?) == edges
            && Some(total(member(data, "nodes"))?) == nodes
            && Some(total(member(data, "edges"))?) == edges)
    }

    /// Both stores hold every node and edge of the input.
    pub async fn healthy(&self) -> bool {
        match self.counts().await {
            Ok(healthy) => healthy,
            Err(error) => {
                println!("Graph readiness unavailable {error}");
                false
            }
        }
    }

    /// The merchants (all, or the one `mid`) with their agency and
    /// distributor, read from both stores, which must agree.
    pub async fn merchants(&self, mid: Option<&str>) -> Result<Vec<Merchant>> {
        let filter = match mid {
            Some(mid) if !mid.is_empty() => format!("@filter(eq(acme.id, {}))", stringify(mid)),
            _ => String::new(),
        };
        let (neo, dgraph) = tokio::join!(
            self.driver.execute_query(
                "MATCH (m:Acme {kind: 'merchant'})-[:BELONGS_TO]->(a:Acme {kind: 'agency'})-[:BELONGS_TO]->(d:Acme {kind: 'distributor'})
WHERE $mid IS NULL OR m.id = $mid
RETURN m.id AS merchant_id, m.name AS merchant_name, m.fee_bp AS fee_bp, valueType(m.fee_bp) AS fee_type,
a.id AS agency_id, a.name AS agency_name, d.id AS distributor_id, d.name AS distributor_name ORDER BY m.id",
                vec![("mid", mid.map_or(Cell::Null, |mid| Cell::String(mid.to_owned())))],
            ),
            self.dgraph_request(
                "/query",
                format!(
                    "{{ merchants(func: eq(acme.kind, \"merchant\"), orderasc: acme.id) {filter} {{
  merchant_id: acme.id merchant_name: acme.name fee_bp: acme.fee_bp
  agency: acme.parent {{ agency_id: acme.id agency_name: acme.name
    distributor: acme.parent {{ distributor_id: acme.id distributor_name: acme.name }}
  }}
}} }}"
                ),
                "application/dql",
            ),
        );
        let (neo, dgraph) = (neo?, dgraph?);
        let from_neo = neo
            .iter()
            .map(|record| {
                Ok(Merchant {
                    merchant_id: text(get(record, "merchant_id")?)?,
                    merchant_name: text(get(record, "merchant_name")?)?,
                    agency_id: text(get(record, "agency_id")?)?,
                    agency_name: text(get(record, "agency_name")?)?,
                    distributor_id: text(get(record, "distributor_id")?)?,
                    distributor_name: text(get(record, "distributor_name")?)?,
                    fee_bp: stored_fee(get(record, "fee_bp")?, get(record, "fee_type")?)?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let Value::Array(rows) = member(object(member(&dgraph, "data"))?, "merchants") else {
            return Err(Error::new("Invalid Dgraph merchant projection"));
        };
        let from_dgraph = rows
            .iter()
            .map(|value| {
                let row = object(value)?;
                let agency = object(member(row, "agency"))?;
                let distributor = object(member(agency, "distributor"))?;
                Ok(Merchant {
                    merchant_id: string(row.get("merchant_id"))?.to_owned(),
                    merchant_name: string(row.get("merchant_name"))?.to_owned(),
                    agency_id: string(agency.get("agency_id"))?.to_owned(),
                    agency_name: string(agency.get("agency_name"))?.to_owned(),
                    distributor_id: string(distributor.get("distributor_id"))?.to_owned(),
                    distributor_name: string(distributor.get("distributor_name"))?.to_owned(),
                    fee_bp: integer_value(row.get("fee_bp"))?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let (neo_text, dgraph_text) = (stringify(&from_neo), stringify(&from_dgraph));
        if neo_text != dgraph_text {
            return Err(Error::new(format!(
                "Graph disagreement: Neo4j and Dgraph merchant projections differ ({}); Neo4j={neo_text} Dgraph={dgraph_text}",
                mid.unwrap_or("all merchants")
            )));
        }
        Ok(from_neo)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use acme_kernel::events::MerchantRegistered;
    use acme_kernel::http::{handler, ready_now, HttpServers, Request, Response};
    use acme_kernel::kafka::Abort;

    use crate::retry::{Heartbeat, Wait};

    fn merchant_registered(name: &str) -> Event {
        Event::MerchantRegistered(MerchantRegistered::new(
            "node:M001".to_owned(),
            "M001".to_owned(),
            name.to_owned(),
            330,
        ))
    }

    async fn fake_dgraph<F>(respond: F) -> HttpServers
    where
        F: Fn(String) -> (u16, String) + Send + Sync + 'static,
    {
        let respond = Arc::new(respond);
        let any: SocketAddr = "127.0.0.1:0".parse().unwrap();
        HttpServers::bind(
            any,
            any,
            handler(move |request: Request, response: Response| {
                let respond = Arc::clone(&respond);
                async move {
                    let (status, body) = respond(request.path());
                    response.write(status, body, "application/json", &[]).await;
                    Ok(())
                }
            }),
            ready_now(|| true),
            // Dgraph is POSTed to.
            Arc::new(|_: &Request| Ok(())),
        )
        .await
        .unwrap()
    }

    // graphs.test.ts "Neo4j merchant writes use driver integers and reads
    // reject stored FLOAT rates".
    #[test]
    fn merchant_writes_use_integers_and_reads_reject_float_rates() {
        let parameters = node_parameters(&merchant_registered("Synthetic")).unwrap();
        let bp = &parameters.iter().find(|(key, _)| *key == "bp").unwrap().1;
        assert_eq!(bp, &Cell::Integer(330));
        let integer_type = Cell::String("INTEGER NOT NULL".to_owned());
        assert_eq!(stored_fee(bp, &integer_type).unwrap(), 330);
        let float = stored_fee(
            &Cell::Float(330.0),
            &Cell::String("FLOAT NOT NULL".to_owned()),
        );
        assert!(float.unwrap_err().message().contains("must be INTEGER"));
        let unsafe_integer = stored_fee(&Cell::Integer(9_007_199_254_740_993), &integer_type);
        assert!(unsafe_integer.unwrap_err().message().contains("integer"));
    }

    struct DriftDriver {
        drift: Arc<AtomicBool>,
        writes: Arc<Mutex<Vec<(String, Parameters)>>>,
    }

    impl GraphDriver for DriftDriver {
        async fn verify_connectivity(&self) -> Result<()> {
            Ok(())
        }

        async fn execute_query(&self, query: &str, parameters: Parameters) -> Result<Vec<Record>> {
            self.writes
                .lock()
                .unwrap()
                .push((query.to_owned(), parameters));
            if query.contains("DETACH DELETE") {
                self.drift.store(false, Ordering::SeqCst);
            }
            if query.contains("RETURN n.id LIMIT 1") && self.drift.load(Ordering::SeqCst) {
                return Ok(vec![Record::from([(
                    "n.id".to_owned(),
                    Cell::String("M001".to_owned()),
                )])]);
            }
            Ok(Vec::new())
        }
    }

    // graphs.test.ts "initialization rebuilds legacy FLOAT nodes, writes
    // integers and does not alter an unchanged Dgraph schema".
    #[tokio::test]
    async fn initialization_rebuilds_float_nodes_and_keeps_an_unchanged_schema() {
        let writes = Arc::new(Mutex::new(Vec::new()));
        let (alters, error_body) = (
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicBool::new(false)),
        );
        let mut server = fake_dgraph({
            let (alters, error_body) = (Arc::clone(&alters), Arc::clone(&error_body));
            move |path| {
                if error_body.load(Ordering::SeqCst) {
                    return (503, "no healthy upstream".to_owned());
                }
                if path == "/alter" {
                    alters.fetch_add(1, Ordering::SeqCst);
                }
                let schema = json!({ "data": { "schema": [
                    { "predicate": "acme.id", "type": "string", "index": true, "tokenizer": ["exact"], "upsert": true },
                    { "predicate": "acme.kind", "type": "string", "index": true, "tokenizer": ["exact"] },
                    { "predicate": "acme.name", "type": "string" },
                    { "predicate": "acme.fee_bp", "type": "int" },
                    { "predicate": "acme.parent", "type": "uid" },
                ] } });
                (200, schema.to_string())
            }
        })
        .await;
        let driver = DriftDriver {
            drift: Arc::new(AtomicBool::new(true)),
            writes: Arc::clone(&writes),
        };
        let graphs = Graphs::new(driver, format!("http://{}", server.application));
        graphs.initialize(&StoreRetry::default()).await.unwrap();
        graphs.initialize(&StoreRetry::default()).await.unwrap();
        let deletes = writes
            .lock()
            .unwrap()
            .iter()
            .filter(|(query, _)| query.contains("DETACH DELETE"))
            .count();
        assert_eq!(deletes, 1);
        assert_eq!(alters.load(Ordering::SeqCst), 0);
        graphs
            .apply(&merchant_registered("Synthetic"), &StoreRetry::default())
            .await
            .unwrap();
        let bp = writes
            .lock()
            .unwrap()
            .iter()
            .find(|(query, _)| query.contains("SET n.name"))
            .and_then(|(_, parameters)| {
                parameters
                    .iter()
                    .find(|(key, _)| *key == "bp")
                    .map(|(_, bp)| bp.clone())
            });
        assert_eq!(bp, Some(Cell::Integer(330)));
        error_body.store(true, Ordering::SeqCst);
        // `AbortSignal.timeout(30)`.
        let signal = Abort::new();
        tokio::spawn({
            let signal = signal.clone();
            async move {
                tokio::time::sleep(Duration::from_millis(30)).await;
                signal.abort(Error::new("The operation was aborted due to timeout"));
            }
        });
        let retry = StoreRetry {
            signal: Some(signal),
            ..StoreRetry::default()
        };
        let failed = graphs.initialize(&retry).await;
        assert!(failed.unwrap_err().message().contains("aborted"));
        assert!(!graphs.healthy().await);
        server.close().await;
    }

    struct RestartingDriver {
        connections: AtomicUsize,
        neo_writes: Arc<AtomicUsize>,
        neo_nodes: Arc<AtomicI64>,
        neo_edges: Arc<AtomicI64>,
    }

    impl GraphDriver for RestartingDriver {
        async fn verify_connectivity(&self) -> Result<()> {
            if self.connections.fetch_add(1, Ordering::SeqCst) + 1 < 3 {
                return Err(Error::new("Neo4j restarting"));
            }
            Ok(())
        }

        async fn execute_query(&self, query: &str, _: Parameters) -> Result<Vec<Record>> {
            if query.contains("SET n.name") {
                self.neo_writes.fetch_add(1, Ordering::SeqCst);
            }
            if query.contains("AS nodes") {
                return Ok(vec![Record::from([
                    (
                        "nodes".to_owned(),
                        Cell::Integer(self.neo_nodes.load(Ordering::SeqCst)),
                    ),
                    (
                        "edges".to_owned(),
                        Cell::Integer(self.neo_edges.load(Ordering::SeqCst)),
                    ),
                ])]);
            }
            Ok(Vec::new())
        }
    }

    // A Neo4j that accepts the connection and never answers (black-holed
    // after the TCP handshake) fails the operation within the timeout
    // instead of holding it, as neo4j-driver's `connectionTimeout` does.
    #[tokio::test]
    async fn a_silent_neo4j_fails_within_the_connection_timeout() {
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("bolt://{}", silent.local_addr().unwrap());
        let mut neo4j = Neo4j::connect(&url).await.unwrap();
        assert_eq!(neo4j.timeout, CONNECTION_TIMEOUT);
        assert_eq!(format!("{CONNECTION_TIMEOUT:?}"), "10s");
        neo4j.timeout = Duration::from_millis(300);
        let failed = tokio::time::timeout(
            Duration::from_secs(5),
            neo4j.execute_query("MATCH (n:Acme) RETURN n.id AS id", Vec::new()),
        )
        .await
        .expect("the operation is bounded");
        assert_eq!(
            failed.unwrap_err().to_string(),
            "The Neo4j operation exceeded 300ms"
        );
        // `graphs.close()` at shutdown: the pool is gone.
        let graphs = Graphs::new(neo4j, "http://127.0.0.1:9".to_owned());
        graphs.close().await;
        assert_eq!(
            graphs
                .driver
                .execute_query("RETURN 1", Vec::new())
                .await
                .unwrap_err()
                .to_string(),
            "Pool is closed, it is no more able to serve requests."
        );
    }

    /// PackStream text of up to 255 bytes.
    fn pack_string(text: &str) -> Vec<u8> {
        let length = u8::try_from(text.len()).unwrap();
        let mut packed = if length < 16 {
            vec![0x80 | length]
        } else {
            vec![0xD0, length]
        };
        packed.extend_from_slice(text.as_bytes());
        packed
    }

    fn unpack_string(bytes: &[u8]) -> String {
        let (length, start) = match bytes[0] {
            marker @ 0x80..=0x8F => (usize::from(marker & 0x0F), 1),
            0xD0 => (usize::from(bytes[1]), 2),
            marker => panic!("not a short string marker {marker:#x}"),
        };
        String::from_utf8(bytes[start..start + length].to_vec()).unwrap()
    }

    /// One connection of `fake_bolt`, answering every message in order as
    /// Neo4j does.
    async fn bolt_connection(
        mut socket: tokio::net::TcpStream,
        slow: Duration,
    ) -> std::io::Result<()> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        const SUCCESS: [u8; 3] = [0xB1, 0x70, 0xA0];
        let mut handshake = [0; 20];
        socket.read_exact(&mut handshake).await?;
        // Bolt 4.0.
        socket.write_all(&[0, 0, 0, 4]).await?;
        let mut query = String::new();
        loop {
            // A message is its chunks up to an empty one.
            let mut message = Vec::new();
            loop {
                let size = usize::from(socket.read_u16().await?);
                if size == 0 {
                    break;
                }
                let start = message.len();
                message.resize(start + size, 0);
                socket.read_exact(&mut message[start..]).await?;
            }
            // A NOOP (an empty chunk alone) is no message and gets no reply.
            if message.is_empty() {
                continue;
            }
            let replies = match message[1] {
                // RUN: the query text is its first field.
                0x10 => {
                    query = unpack_string(&message[2..]);
                    if query.contains("slow") {
                        tokio::time::sleep(slow).await;
                    }
                    let mut fields = vec![0xB1, 0x70, 0xA1];
                    fields.extend(pack_string("fields"));
                    fields.push(0x91);
                    fields.extend(pack_string("q"));
                    vec![fields]
                }
                // PULL: one record, the query text, or for a "broken" query
                // one holding 0xC4, no PackStream marker, which neo4rs
                // cannot parse.
                0x3F => {
                    let mut record = vec![0xB1, 0x71, 0x91];
                    if query.contains("broken") {
                        record.push(0xC4);
                    } else {
                        record.extend(pack_string(&query));
                    }
                    vec![record, SUCCESS.to_vec()]
                }
                // GOODBYE.
                0x02 => return Ok(()),
                // HELLO, RESET, DISCARD.
                _ => vec![SUCCESS.to_vec()],
            };
            for reply in replies {
                socket
                    .write_u16(u16::try_from(reply.len()).unwrap())
                    .await?;
                socket.write_all(&reply).await?;
                socket.write_all(&[0, 0]).await?;
            }
        }
    }

    /// A Bolt server answering RUN with the field `q`, PULL with one record
    /// holding the query's text (an unparsable one for a query containing
    /// "broken"), and a query containing "slow" only after `slow`. It counts
    /// the connections it accepted.
    async fn fake_bolt(slow: Duration) -> (String, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("bolt://{}", listener.local_addr().unwrap());
        let accepted = Arc::new(AtomicUsize::new(0));
        tokio::spawn({
            let accepted = Arc::clone(&accepted);
            async move {
                while let Ok((socket, _)) = listener.accept().await {
                    accepted.fetch_add(1, Ordering::SeqCst);
                    tokio::spawn(bolt_connection(socket, slow));
                }
            }
        });
        (url, accepted)
    }

    async fn answers(neo4j: &Neo4j, query: &str) -> Vec<Record> {
        neo4j.execute_query(query, Vec::new()).await.unwrap()
    }

    fn own_answer(query: &str) -> Vec<Record> {
        vec![Record::from([(
            "q".to_owned(),
            Cell::String(query.to_owned()),
        )])]
    }

    // On the starved host a query outlived its bound (or a readiness probe
    // hung up on it) and was dropped with its answer unread; neo4rs put the
    // connection back in its pool, the pool's RESET check read the stale
    // SUCCESS and passed, and later queries read other queries' answers. A
    // dropped query's connection is closed instead: the next query gets its
    // own answer.
    #[tokio::test]
    async fn a_dropped_query_leaves_no_answer_for_the_next_one() {
        let (url, accepted) = fake_bolt(Duration::from_millis(300)).await;
        let mut neo4j = Neo4j::connect(&url).await.unwrap();
        let first = "RETURN 'first' AS q";
        assert_eq!(answers(&neo4j, first).await, own_answer(first));
        let second = "RETURN 'second' AS q";
        assert_eq!(answers(&neo4j, second).await, own_answer(second));
        // Queries that end cleanly share a connection.
        assert_eq!(accepted.load(Ordering::SeqCst), 1);
        // Dropped by the bound, shortened for this query only; its answer
        // arrives meanwhile.
        neo4j.timeout = Duration::from_millis(100);
        let failed = neo4j.execute_query("RETURN 'slow' AS q", Vec::new()).await;
        neo4j.timeout = CONNECTION_TIMEOUT;
        assert_eq!(
            failed.unwrap_err().to_string(),
            "The Neo4j operation exceeded 100ms"
        );
        tokio::time::sleep(Duration::from_millis(400)).await;
        let third = "RETURN 'third' AS q";
        assert_eq!(answers(&neo4j, third).await, own_answer(third));
        // Dropped by its caller, as by a probe that hung up.
        let dropped = tokio::time::timeout(
            Duration::from_millis(100),
            neo4j.execute_query("RETURN 'slow, dropped' AS q", Vec::new()),
        )
        .await;
        assert!(dropped.is_err());
        tokio::time::sleep(Duration::from_millis(400)).await;
        let fourth = "RETURN 'fourth' AS q";
        assert_eq!(answers(&neo4j, fourth).await, own_answer(fourth));
        // One new connection for each dropped query.
        assert_eq!(accepted.load(Ordering::SeqCst), 3);
    }

    // neo4rs could not parse a query's record (`BoltResponse::parse`), so
    // the query failed with its SUCCESS still unread. Its connection is
    // closed, not reused: a reused one would pass the RESET check on that
    // SUCCESS and shift every later answer by one.
    #[tokio::test]
    async fn a_failed_query_leaves_no_answer_for_the_next_one() {
        let (url, accepted) = fake_bolt(Duration::ZERO).await;
        let neo4j = Neo4j::connect(&url).await.unwrap();
        let first = "RETURN 'first' AS q";
        assert_eq!(answers(&neo4j, first).await, own_answer(first));
        let failed = neo4j
            .execute_query("RETURN 'broken' AS q", Vec::new())
            .await;
        assert!(failed
            .unwrap_err()
            .to_string()
            .starts_with("unexpected response for PULL: Err(UnknownType("));
        let second = "RETURN 'second' AS q";
        assert_eq!(answers(&neo4j, second).await, own_answer(second));
        // One new connection for the failed query.
        assert_eq!(accepted.load(Ordering::SeqCst), 2);
    }

    // graphs.test.ts "graph initialization and a half-applied event retry
    // with backoff; readiness checks both node/edge counts".
    #[tokio::test]
    async fn initialization_and_half_applied_events_retry_and_readiness_checks_counts() {
        let (mutations, offline) = (
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicBool::new(false)),
        );
        let (nodes, edges) = (Arc::new(AtomicI64::new(27)), Arc::new(AtomicI64::new(24)));
        let mut server = fake_dgraph({
            let (mutations, offline, nodes, edges) = (
                Arc::clone(&mutations),
                Arc::clone(&offline),
                Arc::clone(&nodes),
                Arc::clone(&edges),
            );
            move |path| {
                if offline.load(Ordering::SeqCst) {
                    return (503, "private store outage".to_owned());
                }
                if path.starts_with("/mutate") && mutations.fetch_add(1, Ordering::SeqCst) + 1 == 1
                {
                    return (503, "Dgraph restarting".to_owned());
                }
                let body = json!({ "data": {
                    "nodes": [{ "total": nodes.load(Ordering::SeqCst) }],
                    "edges": [{ "total": edges.load(Ordering::SeqCst) }],
                } });
                (200, body.to_string())
            }
        })
        .await;
        let (neo_writes, neo_nodes, neo_edges) = (
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicI64::new(27)),
            Arc::new(AtomicI64::new(24)),
        );
        let driver = RestartingDriver {
            connections: AtomicUsize::new(0),
            neo_writes: Arc::clone(&neo_writes),
            neo_nodes: Arc::clone(&neo_nodes),
            neo_edges: Arc::clone(&neo_edges),
        };
        let graphs = Graphs::new(driver, format!("http://{}", server.application));
        let waits = Arc::new(Mutex::new(Vec::new()));
        let wait: Wait = {
            let waits = Arc::clone(&waits);
            Arc::new(move |ms, _| {
                waits.lock().unwrap().push(ms);
                Box::pin(async { Ok(()) })
            })
        };
        let retry = StoreRetry {
            wait: Some(Arc::clone(&wait)),
            ..StoreRetry::default()
        };
        graphs.initialize(&retry).await.unwrap();
        assert_eq!(*waits.lock().unwrap(), [250, 500]);
        let beats = Arc::new(AtomicUsize::new(0));
        let heartbeat: Heartbeat = {
            let beats = Arc::clone(&beats);
            Arc::new(move || {
                beats.fetch_add(1, Ordering::SeqCst);
                Box::pin(async { Ok(()) })
            })
        };
        let retry = StoreRetry {
            wait: Some(wait),
            heartbeat: Some(heartbeat),
            signal: None,
        };
        graphs
            .apply(&merchant_registered("Shop"), &retry)
            .await
            .unwrap();
        // Retry the same idempotent event when only Neo4j succeeded.
        assert_eq!(neo_writes.load(Ordering::SeqCst), 2);
        assert_eq!(mutations.load(Ordering::SeqCst), 2);
        // Keep the Kafka session alive across store retries.
        assert_eq!(beats.load(Ordering::SeqCst), 2);
        assert_eq!(*waits.lock().unwrap(), [250, 500, 250]);
        assert!(graphs.healthy().await);
        for count in [0, 26, 28] {
            nodes.store(count, Ordering::SeqCst);
            assert!(!graphs.healthy().await);
        }
        nodes.store(27, Ordering::SeqCst);
        edges.store(23, Ordering::SeqCst);
        assert!(!graphs.healthy().await);
        edges.store(24, Ordering::SeqCst);
        neo_nodes.store(0, Ordering::SeqCst);
        assert!(!graphs.healthy().await);
        neo_nodes.store(27, Ordering::SeqCst);
        neo_edges.store(25, Ordering::SeqCst);
        assert!(!graphs.healthy().await);
        neo_edges.store(24, Ordering::SeqCst);
        offline.store(true, Ordering::SeqCst);
        assert!(!graphs.healthy().await);
        offline.store(false, Ordering::SeqCst);
        assert!(graphs.healthy().await);
        server.close().await;
    }

    // graphs.test.ts "Dgraph schema comparison tolerates omitted defaults and
    // ignores unrelated predicates".
    #[test]
    fn schema_comparison_tolerates_omitted_defaults_and_ignores_other_predicates() {
        let rows = vec![
            json!({ "predicate": "acme.id", "type": "string", "index": true, "tokenizer": ["exact"], "upsert": true }),
            json!({ "predicate": "acme.kind", "type": "string", "index": true, "tokenizer": ["exact"] }),
            json!({ "predicate": "acme.name", "type": "string", "index": false }),
            json!({ "predicate": "acme.fee_bp", "type": "int" }),
            json!({ "predicate": "acme.parent", "type": "uid" }),
            json!({ "predicate": "dgraph.type", "type": "string", "list": true }),
        ];
        let matches = |rows: Vec<Value>| schema_matches(Some(&Value::Array(rows))).unwrap();
        assert!(matches(rows.clone()));
        assert!(!matches(
            rows.iter()
                .filter(|row| row["predicate"] != "acme.name")
                .cloned()
                .collect()
        ));
        let replaced = |predicate: &str, key: &str, value: Value| -> Vec<Value> {
            rows.iter()
                .map(|row| {
                    let mut row = row.clone();
                    if row["predicate"] == predicate {
                        row[key] = value.clone();
                    }
                    row
                })
                .collect()
        };
        assert!(!matches(replaced("acme.fee_bp", "type", json!("float"))));
        assert!(!matches(replaced("acme.id", "tokenizer", json!(["term"]))));
    }
}
