//! ingest: the port of `services/ingest/src/main.ts`, a Job. It checks
//! Chapter 0's generated input against its golden digests and writes it to
//! the three input topics once: an empty topic is filled, a complete one is
//! skipped, anything else is refused.

use std::cell::RefCell;
use std::collections::HashSet;
use std::time::Duration;

use acme_kernel::events::{
    input_count, topics, AgencyRegistered, DistributorRegistered, EdgeAdded, Event,
    MerchantRegistered, TransactionRecorded,
};
use acme_kernel::figures::{parse_merchants, parse_transactions};
use acme_kernel::json::stringify;
use acme_kernel::kafka::{
    ensure_topics, exit_if_fatal, idempotent_producer, retry_kafka, Admin, KernelContext,
};
use acme_kernel::{Error, Result};
use rdkafka::error::{KafkaError, RDKafkaErrorCode};
use rdkafka::producer::{FutureProducer, FutureRecord, Producer};
use sha2::{Digest, Sha256};

type EventProducer = FutureProducer<KernelContext>;

const BATCH: usize = 1_000;
// KafkaJS `requestTimeout` (the kernel's client settings).
const REQUEST_TIMEOUT: Duration = Duration::from_millis(30_000);

/// `readFile(path, "utf8")`: invalid UTF-8 becomes U+FFFD, a BOM stays.
fn read_text(path: &str) -> Result<String> {
    std::fs::read(path)
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .map_err(|error| Error::new(format!("{path}: {error}")))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The message key: `merchant_id` if the event has one, else `child_id`,
/// else `event_id` (testdata/contract/events.json's `key`).
fn key(event: &Event) -> &str {
    match event {
        Event::MerchantRegistered(event) => &event.merchant_id,
        Event::TransactionRecorded(event) => &event.merchant_id,
        Event::EdgeAdded(event) => &event.child_id,
        other => other.event_id(),
    }
}

/// A ledger row's event.
fn transaction_event(transaction: &acme_kernel::figures::Transaction) -> Event {
    Event::TransactionRecorded(TransactionRecorded::new(
        format!("transaction:{}", transaction.tx_id),
        transaction.clone(),
    ))
}

/// The node and edge events of the merchant list, in ingest's order.
fn hierarchy_events(merchants: &[acme_kernel::figures::Merchant]) -> (Vec<Event>, Vec<Event>) {
    let (mut nodes, mut edges) = (Vec::new(), Vec::new());
    let (mut distributors, mut agencies) = (HashSet::new(), HashSet::new());
    for merchant in merchants {
        if distributors.insert(merchant.distributor_id.clone()) {
            nodes.push(Event::DistributorRegistered(DistributorRegistered::new(
                format!("node:{}", merchant.distributor_id),
                merchant.distributor_id.clone(),
                merchant.distributor_name.clone(),
            )));
        }
        if agencies.insert(merchant.agency_id.clone()) {
            nodes.push(Event::AgencyRegistered(AgencyRegistered::new(
                format!("node:{}", merchant.agency_id),
                merchant.agency_id.clone(),
                merchant.agency_name.clone(),
            )));
            edges.push(Event::EdgeAdded(EdgeAdded::new(
                format!("edge:{}:{}", merchant.distributor_id, merchant.agency_id),
                merchant.distributor_id.clone(),
                merchant.agency_id.clone(),
            )));
        }
        nodes.push(Event::MerchantRegistered(MerchantRegistered::new(
            format!("node:{}", merchant.merchant_id),
            merchant.merchant_id.clone(),
            merchant.merchant_name.clone(),
            merchant.fee_bp,
        )));
        edges.push(Event::EdgeAdded(EdgeAdded::new(
            format!("edge:{}:{}", merchant.agency_id, merchant.merchant_id),
            merchant.agency_id.clone(),
            merchant.merchant_id.clone(),
        )));
    }
    (nodes, edges)
}

/// KafkaJS `producer.connect()`: librdkafka connects lazily, so a metadata
/// request stands for it.
async fn connect(producer: &EventProducer) -> Result<()> {
    let producer = producer.clone();
    tokio::task::spawn_blocking(move || {
        producer
            .client()
            .fetch_metadata(None, REQUEST_TIMEOUT)
            .map(|_| ())
    })
    .await
    .map_err(|error| Error::new(error.to_string()))?
    .map_err(|error| Error::new(error.to_string()))
}

/// KafkaJS `producer.send({ topic, acks: -1, messages })`: every message of
/// the batch acknowledged by all replicas, or an error. KafkaJS's caller
/// retry sent the whole batch again, so messages already written were
/// duplicated (and the final count check refused the result). librdkafka
/// reports each message's delivery, so `pending` keeps the messages not yet
/// acknowledged and a retry sends only those; a resent message lands after
/// the delivered ones. A lost delivery report leaves the outcome unknown, so
/// that message is resent and the final count check catches a duplicate.
async fn send_batch(
    producer: &EventProducer,
    topic: &str,
    messages: &[(String, String)],
    pending: &RefCell<Vec<usize>>,
) -> Result<()> {
    let indices = pending.take();
    let mut deliveries = Vec::with_capacity(indices.len());
    let (mut failure, mut undelivered) = (None, Vec::new());
    for (position, &index) in indices.iter().enumerate() {
        let (key, value) = &messages[index];
        let mut record = FutureRecord::to(topic)
            .key(key.as_str())
            .payload(value.as_str());
        let queued = loop {
            match producer.send_result(record) {
                Ok(delivery) => break Ok(delivery),
                Err((KafkaError::MessageProduction(RDKafkaErrorCode::QueueFull), returned)) => {
                    record = returned;
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                Err((error, _)) => break Err(error),
            }
        };
        match queued {
            Ok(delivery) => deliveries.push((index, delivery)),
            Err(error) => {
                // The rest of the batch was not queued; the queued part is
                // still awaited below.
                failure = Some(error.to_string());
                undelivered.extend_from_slice(&indices[position..]);
                break;
            }
        }
    }
    for (index, delivery) in deliveries {
        let error = match delivery.await {
            Ok(Ok(_)) => continue,
            Ok(Err((error, _))) => error.to_string(),
            Err(_) => "Delivery report lost".to_owned(),
        };
        undelivered.push(index);
        failure.get_or_insert(error);
    }
    undelivered.sort_unstable();
    pending.replace(undelivered);
    match failure {
        None => Ok(()),
        Some(error) => {
            exit_if_fatal(producer.client());
            Err(Error::new(error))
        }
    }
}

async fn publish(
    admin: &Admin,
    producer: &EventProducer,
    topic: &'static str,
    events: &[Event],
    label: &str,
) -> Result<()> {
    for batch in events.chunks(BATCH) {
        let messages: Vec<(String, String)> = batch
            .iter()
            .map(|event| (key(event).to_owned(), stringify(event)))
            .collect();
        let (messages, pending) = (&messages, &RefCell::new((0..messages.len()).collect()));
        retry_kafka(
            move || async move {
                ensure_topics(admin, false).await?;
                send_batch(producer, topic, messages, pending).await
            },
            label,
            None,
        )
        .await?;
    }
    Ok(())
}

async fn run() -> Result<()> {
    let directory = std::env::var("DATA_DIR").unwrap_or_else(|_| "/app/data".to_owned());
    let files = ["merchants.csv", "transactions.csv"];
    let texts = files
        .iter()
        .map(|file| read_text(&format!("{directory}/{file}")))
        .collect::<Result<Vec<_>>>()?;
    let expected_hashes = read_text(&format!("{directory}/data.sha256"))?;
    let hashes: String = texts
        .iter()
        .zip(files)
        .map(|(text, file)| format!("{}  data/{file}\n", hex(&Sha256::digest(text.as_bytes()))))
        .collect();
    if hashes != expected_hashes {
        return Err(Error::new("Input differs from golden/data.sha256"));
    }
    let merchants = parse_merchants(&texts[0])?;
    let transactions = parse_transactions(&texts[1])?;
    let (nodes, edges) = hierarchy_events(&merchants);
    let admin = Admin::new("ingest-admin")?;
    let producer = idempotent_producer("ingest")?;
    // KafkaJS `admin.connect()`: librdkafka connects on the first request.
    retry_kafka(|| ensure_topics(&admin, true), "ingest topics", None).await?;
    let mut counts = Vec::new();
    // Validate every input topic before appending to even one of them.
    for topic in [topics::NODES, topics::EDGES, topics::TRANSACTIONS] {
        let count = admin.end_offset(topic).await?;
        let expected = input_count(topic).unwrap_or_default();
        if count != 0 && count != expected {
            return Err(Error::new(format!(
                "{topic}: partial or unexpected log ({count}/{expected}). Refusing to duplicate input; see the recovery procedure."
            )));
        }
        counts.push((topic, count));
    }
    let count_of = |topic: &str| {
        counts
            .iter()
            .find(|(name, _)| *name == topic)
            .map_or(0, |(_, count)| *count)
    };
    let length = |events: usize| i64::try_from(events).unwrap_or(i64::MAX);
    if Some(length(nodes.len())) != input_count(topics::NODES)
        || Some(length(edges.len())) != input_count(topics::EDGES)
        || Some(length(transactions.len())) != input_count(topics::TRANSACTIONS)
    {
        return Err(Error::new("Unexpected fixture counts"));
    }
    retry_kafka(|| connect(&producer), "ingest producer connect", None).await?;
    for (topic, events) in [(topics::NODES, &nodes), (topics::EDGES, &edges)] {
        if count_of(topic) != 0 {
            println!("skip {topic}: complete");
            continue;
        }
        publish(&admin, &producer, topic, events, "ingest publish").await?;
        if admin.end_offset(topic).await? != length(events.len()) {
            return Err(Error::new(format!("Unexpected final count on {topic}")));
        }
        println!("published {} events to {topic}", events.len());
    }
    // Convert only a batch at a time to stay inside the Job's memory limit.
    if count_of(topics::TRANSACTIONS) == 0 {
        for batch in transactions.chunks(BATCH) {
            let events: Vec<Event> = batch.iter().map(transaction_event).collect();
            publish(
                &admin,
                &producer,
                topics::TRANSACTIONS,
                &events,
                "ingest ledger publish",
            )
            .await?;
        }
        if admin.end_offset(topics::TRANSACTIONS).await? != length(transactions.len()) {
            return Err(Error::new("Unexpected final ledger count"));
        }
        println!("published {} transactions", transactions.len());
    } else {
        println!("skip ledger: complete");
    }
    // KafkaJS `producer.disconnect()`: every message was acknowledged above.
    producer
        .flush(REQUEST_TIMEOUT)
        .map_err(|error| Error::new(error.to_string()))?;
    Ok(())
}

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        println!("{error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use acme_kernel::figures::Merchant;

    fn merchant(merchant_id: &str, agency_id: &str, distributor_id: &str) -> Merchant {
        Merchant {
            merchant_id: merchant_id.to_owned(),
            merchant_name: format!("Merchant {merchant_id}"),
            agency_id: agency_id.to_owned(),
            agency_name: format!("Agency {agency_id}"),
            distributor_id: distributor_id.to_owned(),
            distributor_name: format!("Distributor {distributor_id}"),
            fee_bp: 330,
        }
    }

    // testdata/contract/: ingest is the only producer of these events since
    // Chapter 5, so its bytes and keys are pinned here.
    #[test]
    fn events_are_written_as_the_contract_pins_them() {
        let contract: serde_json::Value =
            serde_json::from_str(include_str!("../../../testdata/contract/events.json")).unwrap();
        let pinned_key = |file: &str| {
            contract
                .as_array()
                .unwrap()
                .iter()
                .find(|entry| entry["file"] == file)
                .and_then(|entry| entry["key"].as_str())
                .unwrap_or_else(|| panic!("{file} is not in events.json"))
                .to_owned()
        };
        let escaping =
            include_str!("../../../testdata/contract/events/MerchantRegistered-escaping.json");
        let escaped_name: serde_json::Value = serde_json::from_str(escaping).unwrap();
        let named = |merchant_id: &str, merchant_name: &str, fee_bp: u64| Merchant {
            merchant_id: merchant_id.to_owned(),
            merchant_name: merchant_name.to_owned(),
            agency_id: "A01".to_owned(),
            agency_name: "Willow Agency".to_owned(),
            distributor_id: "D01".to_owned(),
            distributor_name: "Willow Distribution".to_owned(),
            fee_bp,
        };
        let (nodes, edges) = hierarchy_events(&[named("M001", "Cobalt Bicycles", 330)]);
        let (escaped, _) =
            hierarchy_events(&[named("M002", escaped_name["name"].as_str().unwrap(), 0)]);
        let ledger = |wire: &str| {
            transaction_event(
                &serde_json::from_str::<acme_kernel::figures::Transaction>(wire).unwrap(),
            )
        };
        let large = include_str!("../../../testdata/contract/events/TransactionRecorded.json");
        let cancelled =
            include_str!("../../../testdata/contract/events/TransactionRecorded-cancelled.json");
        let cases = [
            (
                &nodes[0],
                "DistributorRegistered",
                include_str!("../../../testdata/contract/events/DistributorRegistered.json"),
            ),
            (
                &nodes[1],
                "AgencyRegistered",
                include_str!("../../../testdata/contract/events/AgencyRegistered.json"),
            ),
            (
                &nodes[2],
                "MerchantRegistered",
                include_str!("../../../testdata/contract/events/MerchantRegistered.json"),
            ),
            (&escaped[2], "MerchantRegistered-escaping", escaping),
            (
                &edges[0],
                "EdgeAdded-agency",
                include_str!("../../../testdata/contract/events/EdgeAdded-agency.json"),
            ),
            (
                &edges[1],
                "EdgeAdded-merchant",
                include_str!("../../../testdata/contract/events/EdgeAdded-merchant.json"),
            ),
            (&ledger(large), "TransactionRecorded", large),
            (
                &ledger(cancelled),
                "TransactionRecorded-cancelled",
                cancelled,
            ),
        ];
        for (event, name, wire) in cases {
            assert_eq!(stringify(event), wire, "{name}");
            assert_eq!(
                key(event),
                pinned_key(&format!("events/{name}.json")),
                "{name}"
            );
        }
    }

    #[test]
    fn hierarchy_events_follow_ingest_order_and_keys() {
        let (nodes, edges) = hierarchy_events(&[
            merchant("M001", "A01", "D01"),
            merchant("M002", "A01", "D01"),
            merchant("M003", "A02", "D01"),
        ]);
        let ids: Vec<(&str, &str)> = nodes
            .iter()
            .map(|event| (event.event_id(), key(event)))
            .collect();
        assert_eq!(
            ids,
            [
                ("node:D01", "node:D01"),
                ("node:A01", "node:A01"),
                ("node:M001", "M001"),
                ("node:M002", "M002"),
                ("node:A02", "node:A02"),
                ("node:M003", "M003"),
            ]
        );
        let ids: Vec<(&str, &str)> = edges
            .iter()
            .map(|event| (event.event_id(), key(event)))
            .collect();
        assert_eq!(
            ids,
            [
                ("edge:D01:A01", "A01"),
                ("edge:A01:M001", "M001"),
                ("edge:A01:M002", "M002"),
                ("edge:D01:A02", "A02"),
                ("edge:A02:M003", "M003"),
            ]
        );
    }

    const FATAL_CHILD: &str = "ACME_INGEST_FATAL_BATCH_CHILD";

    // Runs only in the process the next test starts: a batch on a fatal
    // client must not return.
    #[tokio::test]
    async fn fatal_batch_child() {
        if std::env::var_os(FATAL_CHILD).is_none() {
            return;
        }
        let producer = idempotent_producer("ingest-fatal-test").unwrap();
        // librdkafka's `rd_kafka_test_fatal_error`: the client turns fatal as
        // an out-of-order sequence would make it.
        let code = unsafe {
            rdkafka::bindings::rd_kafka_test_fatal_error(
                producer.client().native_ptr(),
                rdkafka::types::RDKafkaRespErr::RD_KAFKA_RESP_ERR_OUT_OF_ORDER_SEQUENCE_NUMBER,
                c"fabricated".as_ptr(),
            )
        };
        assert_eq!(code, rdkafka::types::RDKafkaRespErr::RD_KAFKA_RESP_ERR_NO_ERROR);
        let messages = vec![("M001".to_owned(), "{}".to_owned())];
        let pending = RefCell::new(vec![0]);
        let sent = send_batch(&producer, topics::TRANSACTIONS, &messages, &pending).await;
        panic!("the batch returned instead of exiting: {sent:?}");
    }

    // The Job exits 1 with the fatal error in its log when a batch finds the
    // client fatal, instead of retrying it forever (`exit_if_fatal` in
    // `send_batch`).
    #[test]
    fn a_batch_on_a_fatal_client_exits_1() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "tests::fatal_batch_child", "--nocapture"])
            .env(FATAL_CHILD, "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert_eq!(
            output.status.code(),
            Some(1),
            "{stdout}{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            stdout.contains(
                "Kafka client failed for good: OutOfOrderSequenceNumber: \
                 test_fatal_error: fabricated"
            ),
            "{stdout}"
        );
    }

    // When only some messages of a batch fail (here those of a leaderless
    // partition, which time out), a retry sends only those, and every
    // message lands once.
    #[tokio::test]
    async fn a_retry_resends_only_the_undelivered_messages() {
        let cluster = rdkafka::mocking::MockCluster::new(1).unwrap();
        cluster.create_topic("ingest-test", 2, 1).unwrap();
        cluster.partition_leader("ingest-test", 1, None).unwrap();
        let producer: EventProducer = rdkafka::ClientConfig::new()
            .set("bootstrap.servers", cluster.bootstrap_servers())
            .set("enable.idempotence", "true")
            .set("message.timeout.ms", "1000")
            .create_with_context(KernelContext::default())
            .unwrap();
        let messages: Vec<(String, String)> = (0..20)
            .map(|index| (format!("M{index:03}"), format!("{{\"n\":{index}}}")))
            .collect();
        let pending = RefCell::new((0..messages.len()).collect::<Vec<_>>());
        assert!(send_batch(&producer, "ingest-test", &messages, &pending)
            .await
            .is_err());
        let failed = pending.borrow().len();
        assert!(failed > 0 && failed < messages.len(), "{failed}");
        cluster.partition_leader("ingest-test", 1, Some(1)).unwrap();
        // The producer learns of the new leader at a metadata refresh, which
        // may come after a resent message's 1 s timeout; `publish` retries
        // such a batch (retry_kafka), and so does this, within a bound.
        let mut attempts = 1;
        while let Err(error) = send_batch(&producer, "ingest-test", &messages, &pending).await {
            assert!(attempts < 20, "after {attempts} attempts: {error}");
            assert!(!pending.borrow().is_empty());
            attempts += 1;
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(pending.borrow().is_empty());
        let landed: i64 = (0..2)
            .map(|partition| {
                producer
                    .client()
                    .fetch_watermarks("ingest-test", partition, Duration::from_secs(5))
                    .unwrap()
                    .1
            })
            .sum();
        assert_eq!(landed, 20);
    }
}
