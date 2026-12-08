//! Port of `services/kernel/src/events.ts`.
//!
//! Encoding: each event serialises with the key order of the TypeScript
//! object its producer publishes, so a Rust producer writes the bytes the
//! TypeScript one wrote (testdata/contract/events). For the ingest events
//! that order is ingest's literal, which is not decodeEvent's: decodeEvent
//! builds `{ ...base, type, name, merchant_id, ... }`, ingest published
//! `{ schema_version, event_id, type, merchant_id, name, ... }` and, for a
//! transaction, the CSV fields first.
//!
//! Decoding follows `decodeEvent` check for check, so the same input fails
//! in both languages.

use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

use crate::error::{Error, Result};
use crate::figures::{Method, Status, Transaction};
use crate::json::parse_json;
use crate::validation::{self, identifier, integer_value, money, object, string};

pub mod topics {
    pub const NODES: &str = "hierarchy.nodes.v1";
    pub const EDGES: &str = "hierarchy.edges.v1";
    pub const TRANSACTIONS: &str = "ledger.transactions.v1";
    pub const PRESSED: &str = "interaction.button-pressed.v1";
    pub const PAGE_VIEWED: &str = "interaction.page-viewed.v1";
    pub const PERIOD_SELECTED: &str = "interaction.period-selected.v1";
    pub const BUTTON_HOVERED: &str = "interaction.button-hovered.v1";

    /// `Object.values(topics)`, in their declaration order.
    pub const ALL: [&str; 7] = [
        NODES,
        EDGES,
        TRANSACTIONS,
        PRESSED,
        PAGE_VIEWED,
        PERIOD_SELECTED,
        BUTTON_HOVERED,
    ];

    /// The beacon topics (`beaconTypes`), whose retention is bounded.
    pub const BEACONS: [&str; 3] = [PAGE_VIEWED, PERIOD_SELECTED, BUTTON_HOVERED];
}

/// `inputCounts`: the exact length of each fixed input topic.
pub const INPUT_COUNTS: [(&str, i64); 3] = [
    (topics::NODES, 27),
    (topics::EDGES, 24),
    (topics::TRANSACTIONS, 116_796),
];

pub fn input_count(topic: &str) -> Option<i64> {
    INPUT_COUNTS
        .iter()
        .find(|(name, _)| *name == topic)
        .map(|(_, count)| *count)
}

/// `schema_version: 1`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SchemaV1;

impl Serialize for SchemaV1 {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_u8(1)
    }
}

/// The `type` member, a fixed string per struct.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Kind(&'static str);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DistributorRegistered {
    pub schema_version: SchemaV1,
    pub event_id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub distributor_id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AgencyRegistered {
    pub schema_version: SchemaV1,
    pub event_id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub agency_id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct MerchantRegistered {
    pub schema_version: SchemaV1,
    pub event_id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub merchant_id: String,
    pub name: String,
    pub fee_bp: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EdgeAdded {
    pub schema_version: SchemaV1,
    pub event_id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub parent_id: String,
    pub child_id: String,
}

/// ingest's `{ ...transaction, schema_version: 1, event_id, type }`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TransactionRecorded {
    pub tx_id: String,
    pub merchant_id: String,
    pub date: String,
    pub time: String,
    pub method: Method,
    pub status: Status,
    pub amount: i64,
    pub schema_version: SchemaV1,
    pub event_id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ButtonPressed {
    pub schema_version: SchemaV1,
    pub event_id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub merchant_id: String,
    pub period: String,
    pub occurred_at: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BeaconType {
    PageViewed,
    PeriodSelected,
    ButtonHovered,
}

impl BeaconType {
    pub const ALL: [BeaconType; 3] = [Self::PageViewed, Self::PeriodSelected, Self::ButtonHovered];

    /// The `beaconTypes` entry: the `/i/<type>` path segment.
    pub fn path(self) -> &'static str {
        match self {
            Self::PageViewed => "page-viewed",
            Self::PeriodSelected => "period-selected",
            Self::ButtonHovered => "button-hovered",
        }
    }

    pub fn event_type(self) -> &'static str {
        match self {
            Self::PageViewed => "PageViewed",
            Self::PeriodSelected => "PeriodSelected",
            Self::ButtonHovered => "ButtonHovered",
        }
    }

    pub fn topic(self) -> &'static str {
        match self {
            Self::PageViewed => topics::PAGE_VIEWED,
            Self::PeriodSelected => topics::PERIOD_SELECTED,
            Self::ButtonHovered => topics::BUTTON_HOVERED,
        }
    }

    /// `isBeaconType`.
    pub fn from_path(path: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|beacon| beacon.path() == path)
    }
}

/// interactions' and portal-next's `{ schema_version, event_id, type,
/// occurred_at, ...context }`, context being `{ merchant_id?, period? }`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct BeaconEvent {
    pub schema_version: SchemaV1,
    pub event_id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub occurred_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merchant_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub period: Option<String>,
}

impl DistributorRegistered {
    pub fn new(event_id: String, distributor_id: String, name: String) -> Self {
        Self {
            schema_version: SchemaV1,
            event_id,
            kind: Kind("DistributorRegistered"),
            distributor_id,
            name,
        }
    }
}

impl AgencyRegistered {
    pub fn new(event_id: String, agency_id: String, name: String) -> Self {
        Self {
            schema_version: SchemaV1,
            event_id,
            kind: Kind("AgencyRegistered"),
            agency_id,
            name,
        }
    }
}

impl MerchantRegistered {
    pub fn new(event_id: String, merchant_id: String, name: String, fee_bp: u64) -> Self {
        Self {
            schema_version: SchemaV1,
            event_id,
            kind: Kind("MerchantRegistered"),
            merchant_id,
            name,
            fee_bp,
        }
    }
}

impl EdgeAdded {
    pub fn new(event_id: String, parent_id: String, child_id: String) -> Self {
        Self {
            schema_version: SchemaV1,
            event_id,
            kind: Kind("EdgeAdded"),
            parent_id,
            child_id,
        }
    }
}

impl TransactionRecorded {
    pub fn new(event_id: String, transaction: Transaction) -> Self {
        let Transaction {
            tx_id,
            merchant_id,
            date,
            time,
            method,
            status,
            amount,
        } = transaction;
        Self {
            tx_id,
            merchant_id,
            date,
            time,
            method,
            status,
            amount,
            schema_version: SchemaV1,
            event_id,
            kind: Kind("TransactionRecorded"),
        }
    }

    pub fn transaction(&self) -> Transaction {
        Transaction {
            tx_id: self.tx_id.clone(),
            merchant_id: self.merchant_id.clone(),
            date: self.date.clone(),
            time: self.time.clone(),
            method: self.method,
            status: self.status,
            amount: self.amount,
        }
    }
}

impl ButtonPressed {
    pub fn new(event_id: String, merchant_id: String, period: String, occurred_at: String) -> Self {
        Self {
            schema_version: SchemaV1,
            event_id,
            kind: Kind("ButtonPressed"),
            merchant_id,
            period,
            occurred_at,
        }
    }
}

impl BeaconEvent {
    pub fn new(
        beacon: BeaconType,
        event_id: String,
        occurred_at: String,
        merchant_id: Option<String>,
        period: Option<String>,
    ) -> Self {
        Self {
            schema_version: SchemaV1,
            event_id,
            kind: Kind(beacon.event_type()),
            occurred_at,
            merchant_id,
            period,
        }
    }

    pub fn beacon(&self) -> BeaconType {
        BeaconType::ALL
            .into_iter()
            .find(|beacon| beacon.event_type() == self.kind.0)
            .expect("constructed from a BeaconType")
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum Event {
    DistributorRegistered(DistributorRegistered),
    AgencyRegistered(AgencyRegistered),
    MerchantRegistered(MerchantRegistered),
    EdgeAdded(EdgeAdded),
    TransactionRecorded(TransactionRecorded),
    ButtonPressed(ButtonPressed),
    Beacon(BeaconEvent),
}

impl Event {
    pub fn event_id(&self) -> &str {
        match self {
            Self::DistributorRegistered(e) => &e.event_id,
            Self::AgencyRegistered(e) => &e.event_id,
            Self::MerchantRegistered(e) => &e.event_id,
            Self::EdgeAdded(e) => &e.event_id,
            Self::TransactionRecorded(e) => &e.event_id,
            Self::ButtonPressed(e) => &e.event_id,
            Self::Beacon(e) => &e.event_id,
        }
    }

    /// The `type` member.
    pub fn event_type(&self) -> &'static str {
        match self {
            Self::DistributorRegistered(e) => e.kind.0,
            Self::AgencyRegistered(e) => e.kind.0,
            Self::MerchantRegistered(e) => e.kind.0,
            Self::EdgeAdded(e) => e.kind.0,
            Self::TransactionRecorded(e) => e.kind.0,
            Self::ButtonPressed(e) => e.kind.0,
            Self::Beacon(e) => e.kind.0,
        }
    }
}

fn optional<'a>(value: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    value.get(key)
}

/// `decodeEvent(topic, text)`.
pub fn decode_event(topic: &str, text: &str) -> Result<Event> {
    let parsed = parse_json(text)?;
    let value = object(&parsed)?;
    let field = |key: &str| optional(value, key);
    // `value.schema_version !== 1`: a number equal to 1 (1.0 included).
    if field("schema_version").and_then(Value::as_f64) != Some(1.0) {
        return Err(Error::new("Unsupported event schema"));
    }
    let event_id = string(field("event_id"))?.to_owned();
    let kind = field("type").and_then(Value::as_str);
    if topic == topics::NODES {
        let name = string(field("name"))?.to_owned();
        match kind {
            Some("DistributorRegistered") => {
                let id = identifier(field("distributor_id"), validation::DISTRIBUTOR)?.to_owned();
                return Ok(Event::DistributorRegistered(DistributorRegistered::new(
                    event_id, id, name,
                )));
            }
            Some("AgencyRegistered") => {
                let id = identifier(field("agency_id"), validation::AGENCY)?.to_owned();
                return Ok(Event::AgencyRegistered(AgencyRegistered::new(
                    event_id, id, name,
                )));
            }
            Some("MerchantRegistered") => {
                let id = identifier(field("merchant_id"), validation::MERCHANT)?.to_owned();
                let fee_bp = integer_value(field("fee_bp"))?;
                return Ok(Event::MerchantRegistered(MerchantRegistered::new(
                    event_id, id, name, fee_bp,
                )));
            }
            _ => {}
        }
    }
    if topic == topics::EDGES && kind == Some("EdgeAdded") {
        let parent_id = identifier(field("parent_id"), validation::PARENT)?;
        let child_id = identifier(field("child_id"), validation::CHILD)?;
        let (parent, child) = (parent_id.as_bytes()[0], child_id.as_bytes()[0]);
        if !((parent == b'D' && child == b'A') || (parent == b'A' && child == b'M')) {
            return Err(Error::new("Invalid hierarchy edge"));
        }
        return Ok(Event::EdgeAdded(EdgeAdded::new(
            event_id,
            parent_id.to_owned(),
            child_id.to_owned(),
        )));
    }
    if topic == topics::TRANSACTIONS && kind == Some("TransactionRecorded") {
        let method = field("method")
            .and_then(Value::as_str)
            .map_or_else(|| Err(Error::new("Invalid method")), Method::parse)?;
        let status = field("status")
            .and_then(Value::as_str)
            .map_or_else(|| Err(Error::new("Invalid status")), Status::parse)?;
        let transaction = Transaction {
            tx_id: identifier(field("tx_id"), validation::TRANSACTION)?.to_owned(),
            merchant_id: identifier(field("merchant_id"), validation::MERCHANT)?.to_owned(),
            date: identifier(field("date"), validation::DATE)?.to_owned(),
            time: identifier(field("time"), validation::TIME)?.to_owned(),
            method,
            status,
            // parse_json has already refused an amount that is not an integer token.
            amount: money(
                field("amount")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| Error::new("Expected nonnegative BigInt money"))?,
            )?,
        };
        return Ok(Event::TransactionRecorded(TransactionRecorded::new(
            event_id,
            transaction,
        )));
    }
    if topic == topics::PRESSED && kind == Some("ButtonPressed") {
        let merchant_id = identifier(field("merchant_id"), validation::MERCHANT)?.to_owned();
        let period = identifier(field("period"), validation::PERIOD)?.to_owned();
        let occurred_at = string(field("occurred_at"))?.to_owned();
        return Ok(Event::ButtonPressed(ButtonPressed::new(
            event_id,
            merchant_id,
            period,
            occurred_at,
        )));
    }
    for beacon in BeaconType::ALL {
        if topic == beacon.topic() && kind == Some(beacon.event_type()) {
            let occurred_at = string(field("occurred_at"))?.to_owned();
            // `value.x === undefined ? {} : { x: identifier(value.x, …) }`: an
            // explicit null is present, and fails the identifier check.
            let merchant_id = field("merchant_id")
                .map(|v| identifier(Some(v), validation::MERCHANT).map(str::to_owned))
                .transpose()?;
            let period = field("period")
                .map(|v| identifier(Some(v), validation::PERIOD).map(str::to_owned))
                .transpose()?;
            return Ok(Event::Beacon(BeaconEvent::new(
                beacon,
                event_id,
                occurred_at,
                merchant_id,
                period,
            )));
        }
    }
    Err(Error::new(format!(
        "Unexpected event {} on {topic}",
        js_string(field("type"))
    )))
}

/// `String(value)` for the error message.
fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) => "null".into(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => "[object]".into(),
        Some(other) => other.to_string(),
    }
}
