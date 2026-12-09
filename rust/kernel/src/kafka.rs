//! Port of `services/kernel/src/kafka.ts` on rdkafka (librdkafka) in place
//! of KafkaJS. Each KafkaJS option is mapped to its librdkafka setting where
//! one exists; the comments name the KafkaJS behaviour being matched.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rdkafka::admin::{
    AdminClient, AdminOptions, AlterConfig, NewTopic, ResourceSpecifier, TopicReplication,
};
use rdkafka::client::Client;
use rdkafka::config::RDKafkaLogLevel;
use rdkafka::consumer::{BaseConsumer, Consumer, ConsumerContext, StreamConsumer};
use rdkafka::error::{KafkaError, RDKafkaErrorCode};
use rdkafka::producer::{FutureProducer, FutureRecord, Producer};
use rdkafka::types::RDKafkaRespErr;
use rdkafka::util::Timeout;
use rdkafka::{ClientConfig, ClientContext, Message, Offset, TopicPartitionList};
use serde_json::Value;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::error::{Error, Result};
use crate::events::{decode_event, topics, Event, INPUT_COUNTS};
use crate::json::stringify;
use crate::replay::ReplayProgress;

const HEALTH_INTERVAL: Duration = Duration::from_millis(2_000);
const HEALTH_MAX_AGE_MS: i64 = 5_000;
// KafkaJS `requestTimeout: 30_000`: one-second fetch waits leave 29 seconds
// for broker work and two sidecars.
const REQUEST_TIMEOUT: Duration = Duration::from_millis(30_000);

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// A log line, `console.log` in the TypeScript kernel.
pub type Log = Arc<dyn Fn(String) + Send + Sync>;

pub fn stdout_log() -> Log {
    Arc::new(|line| println!("{line}"))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn kafka_error(error: KafkaError) -> Error {
    Error::new(error.to_string())
}

/// `Date.now()`.
fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

/// `AbortController`/`AbortSignal`: aborted once, with a reason.
#[derive(Clone)]
pub struct Abort {
    state: Arc<watch::Sender<Option<Error>>>,
}

impl Default for Abort {
    fn default() -> Self {
        Self::new()
    }
}

impl Abort {
    pub fn new() -> Self {
        Self {
            state: Arc::new(watch::channel(None).0),
        }
    }

    /// `abort(reason)`; later calls keep the first reason.
    pub fn abort(&self, reason: Error) {
        self.state.send_if_modified(|current| {
            if current.is_some() {
                return false;
            }
            *current = Some(reason);
            true
        });
    }

    pub fn reason(&self) -> Option<Error> {
        self.state.borrow().clone()
    }

    pub fn is_aborted(&self) -> bool {
        self.state.borrow().is_some()
    }

    /// Resolves with the reason once aborted.
    pub async fn aborted(&self) -> Error {
        let mut receiver = self.state.subscribe();
        let reason = receiver
            .wait_for(Option::is_some)
            .await
            .map(|reason| reason.clone());
        match reason {
            Ok(reason) => reason.unwrap_or_else(|| Error::new("aborted")),
            // The sender lives in `self`, so the channel cannot close.
            Err(_) => std::future::pending().await,
        }
    }

    /// `delay(ms, undefined, { signal })`.
    pub async fn sleep(&self, duration: Duration) -> Result<()> {
        tokio::select! {
            biased;
            reason = self.aborted() => Err(reason),
            () = tokio::time::sleep(duration) => Ok(()),
        }
    }
}

/// What the producer's CONNECT/DISCONNECT events tracked in KafkaJS.
#[derive(Default)]
pub struct Health {
    connected: AtomicBool,
    healthy_at: AtomicI64,
}

/// The context of every client. KafkaJS logged at WARN to the console;
/// librdkafka's warnings and errors are printed the same way. Losing every
/// broker is KafkaJS's DISCONNECT event: not connected, not healthy.
#[derive(Clone, Default)]
pub struct KernelContext {
    health: Arc<Health>,
}

impl ClientContext for KernelContext {
    fn log(&self, _level: RDKafkaLogLevel, facility: &str, message: &str) {
        println!("kafka {facility}: {message}");
    }

    fn error(&self, error: KafkaError, reason: &str) {
        // Only losing every broker changes readiness. A fatal error arrives
        // here with its underlying code and is not told apart (rdkafka drops
        // `rd_kafka_event_error_is_fatal`); the next failed send finds it
        // (`exit_if_fatal`).
        if error.rdkafka_error_code() == Some(RDKafkaErrorCode::AllBrokersDown) {
            self.health.connected.store(false, Ordering::SeqCst);
            self.health.healthy_at.store(0, Ordering::SeqCst);
        }
        println!("kafka error: {error}: {reason}");
    }
}

/// librdkafka's fatal error (`rd_kafka_fatal_error`), raised by the
/// idempotent producer (an out-of-order sequence, say): the client fails
/// every later send. This differs from KafkaJS, which had no fatal state:
/// there a failed send was retried every second forever (`retryKafka`) and
/// could succeed again, and the process never exited. Retrying here would
/// never recover, so a failed send that finds the client fatal logs it and
/// exits 1, and the service restarts with a new client.
pub fn exit_if_fatal<C: ClientContext>(client: &Client<C>) {
    if let Some(error) = fatal_error(client) {
        println!("{error}");
        std::process::exit(1);
    }
}

fn fatal_error<C: ClientContext>(client: &Client<C>) -> Option<String> {
    client
        .fatal_error()
        .map(|(code, reason)| format!("Kafka client failed for good: {code:?}: {reason}"))
}

/// The linked librdkafka's version, for startup logs.
pub fn librdkafka_version() -> String {
    rdkafka::util::get_rdkafka_version().1
}

/// `KAFKA_BROKERS`, comma separated as KafkaJS split it.
pub fn brokers() -> String {
    std::env::var("KAFKA_BROKERS")
        .unwrap_or_else(|_| "kafka.acme-data.svc.cluster.local:9092".to_owned())
}

/// `kafkaClient(name)`: the settings every client shares.
pub fn client_config(name: &str) -> ClientConfig {
    let mut config = ClientConfig::new();
    config
        .set("bootstrap.servers", brokers())
        .set("client.id", name)
        .set("socket.timeout.ms", REQUEST_TIMEOUT.as_millis().to_string())
        // KafkaJS `retry: { initialRetryTime: 300, maxRetryTime: 5_000 }`.
        .set("retry.backoff.ms", "300")
        .set("retry.backoff.max.ms", "5000")
        .set("reconnect.backoff.ms", "300")
        .set("reconnect.backoff.max.ms", "5000")
        // KafkaJS `logLevel: WARN`.
        .set_log_level(RDKafkaLogLevel::Warning);
    config
}

/// `topicConfiguration(topic)`: only beacon retention is bounded.
pub fn topic_configuration(topic: &str) -> [(&'static str, &'static str); 5] {
    let beacon = topics::BEACONS.contains(&topic);
    [
        ("retention.ms", if beacon { "86400000" } else { "-1" }),
        ("retention.bytes", if beacon { "268435456" } else { "-1" }),
        ("cleanup.policy", "delete"),
        ("segment.ms", "3600000"),
        ("segment.bytes", "16777216"),
    ]
}

/// `Pick<Admin, "listTopics" | "createTopics" | "alterConfigs">`.
pub trait TopicAdmin: Send + Sync {
    fn list_topics(&self) -> impl Future<Output = Result<Vec<String>>> + Send;
    /// One partition, replication 1, `topicConfiguration`, waiting for leaders.
    fn create_topics(&self, topics: &[&'static str]) -> impl Future<Output = Result<()>> + Send;
    /// A full (non-incremental) AlterConfigs of each topic, as KafkaJS sent.
    fn alter_configs(&self, topics: &[&'static str]) -> impl Future<Output = Result<()>> + Send;
}

/// `ensureTopics(admin, configure)`: create missing topics; with `configure`
/// also migrate every topic to `topicConfiguration` (round 1's beacon topics
/// had infinite retention). Returns the topics it created.
pub async fn ensure_topics(admin: &impl TopicAdmin, configure: bool) -> Result<Vec<&'static str>> {
    let existing = admin.list_topics().await?;
    let missing: Vec<&'static str> = topics::ALL
        .into_iter()
        .filter(|topic| !existing.iter().any(|name| name == topic))
        .collect();
    if !missing.is_empty() {
        admin.create_topics(&missing).await?;
    }
    if configure {
        admin.alter_configs(&topics::ALL).await?;
    }
    Ok(missing)
}

/// The rdkafka admin client (`kafka.admin()`). librdkafka connects lazily,
/// so there is no `connect()`.
pub struct Admin {
    client: Arc<AdminClient<KernelContext>>,
}

impl Admin {
    pub fn new(name: &str) -> Result<Self> {
        let client = client_config(name)
            .create_with_context(KernelContext::default())
            .map_err(kafka_error)?;
        Ok(Self {
            client: Arc::new(client),
        })
    }

    fn options() -> AdminOptions {
        AdminOptions::new()
            .request_timeout(Some(REQUEST_TIMEOUT))
            .operation_timeout(Some(REQUEST_TIMEOUT))
    }

    // librdkafka's metadata and watermark calls block; keep them off the runtime.
    async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Client<KernelContext>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let client = Arc::clone(&self.client);
        tokio::task::spawn_blocking(move || work(client.inner()))
            .await
            .map_err(|error| Error::new(error.to_string()))?
    }

    /// `endOffset(admin, topic)`: the high watermark of the topic's single
    /// partition, whose log must start at zero.
    pub async fn end_offset(&self, topic: &str) -> Result<i64> {
        let topic = topic.to_owned();
        self.blocking(move |client| {
            let invalid = || {
                Error::new(format!(
                    "{topic}: expected one partition and an intact log starting at zero"
                ))
            };
            let metadata = client
                .fetch_metadata(Some(&topic), REQUEST_TIMEOUT)
                .map_err(kafka_error)?;
            let entry = metadata
                .topics()
                .iter()
                .find(|entry| entry.name() == topic)
                .ok_or_else(invalid)?;
            if let Some(error) = entry.error() {
                return Err(Error::new(format!(
                    "{topic}: {}",
                    RDKafkaErrorCode::from(error)
                )));
            }
            if entry.partitions().len() != 1 || entry.partitions()[0].id() != 0 {
                return Err(invalid());
            }
            let (low, high) = client
                .fetch_watermarks(&topic, 0, REQUEST_TIMEOUT)
                .map_err(kafka_error)?;
            if low != 0 {
                return Err(invalid());
            }
            Ok(high)
        })
        .await
    }

    // KafkaJS `waitForLeaders: true`.
    async fn wait_for_leaders(&self, created: Vec<String>) -> Result<()> {
        let deadline = tokio::time::Instant::now() + REQUEST_TIMEOUT;
        loop {
            let names = created.clone();
            let led = self
                .blocking(move |client| {
                    let metadata = client
                        .fetch_metadata(None, REQUEST_TIMEOUT)
                        .map_err(kafka_error)?;
                    Ok(names.iter().all(|name| {
                        metadata.topics().iter().any(|entry| {
                            entry.name() == name
                                && entry.error().is_none()
                                && !entry.partitions().is_empty()
                                && entry
                                    .partitions()
                                    .iter()
                                    .all(|partition| partition.leader() >= 0)
                        })
                    }))
                })
                .await?;
            if led {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(Error::new("Timed out waiting for topic leaders"));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

impl TopicAdmin for Admin {
    async fn list_topics(&self) -> Result<Vec<String>> {
        self.blocking(|client| {
            let metadata = client
                .fetch_metadata(None, REQUEST_TIMEOUT)
                .map_err(kafka_error)?;
            Ok(metadata
                .topics()
                .iter()
                .map(|entry| entry.name().to_owned())
                .collect())
        })
        .await
    }

    async fn create_topics(&self, names: &[&'static str]) -> Result<()> {
        let requests: Vec<NewTopic<'_>> = names
            .iter()
            .map(|topic| {
                topic_configuration(topic).into_iter().fold(
                    NewTopic::new(topic, 1, TopicReplication::Fixed(1)),
                    |request, (key, value)| request.set(key, value),
                )
            })
            .collect();
        let results = self
            .client
            .create_topics(&requests, &Self::options())
            .await
            .map_err(kafka_error)?;
        let mut created = Vec::new();
        for result in results {
            match result {
                Ok(topic) => created.push(topic),
                // KafkaJS resolved `false` when a topic already existed.
                Err((topic, RDKafkaErrorCode::TopicAlreadyExists)) => created.push(topic),
                Err((topic, code)) => return Err(Error::new(format!("Creating {topic}: {code}"))),
            }
        }
        self.wait_for_leaders(created).await
    }

    async fn alter_configs(&self, names: &[&'static str]) -> Result<()> {
        let requests: Vec<AlterConfig<'_>> = names
            .iter()
            .map(|topic| {
                topic_configuration(topic).into_iter().fold(
                    AlterConfig::new(ResourceSpecifier::Topic(topic)),
                    |request, (key, value)| request.set(key, value),
                )
            })
            .collect();
        let results = self
            .client
            .alter_configs(&requests, &Self::options())
            .await
            .map_err(kafka_error)?;
        // KafkaJS threw on any resource's error code.
        for result in results {
            if let Err((resource, code)) = result {
                return Err(Error::new(format!("Altering {resource:?}: {code}")));
            }
        }
        Ok(())
    }
}

/// `abortable(operation, signal)`: an aborted signal settles the call with
/// its reason, even if the operation never settles.
async fn abortable<T>(
    operation: impl Future<Output = Result<T>>,
    signal: Option<&Abort>,
) -> Result<T> {
    let Some(signal) = signal else {
        return operation.await;
    };
    if let Some(reason) = signal.reason() {
        return Err(reason);
    }
    tokio::select! {
        biased;
        reason = signal.aborted() => Err(reason),
        result = operation => result,
    }
}

/// `retryKafka(operation, label, signal)`: retry every second until the
/// operation succeeds or the signal aborts.
pub async fn retry_kafka<T, F, Fut>(
    mut operation: F,
    label: &str,
    signal: Option<&Abort>,
) -> Result<T>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    loop {
        if let Some(reason) = signal.and_then(Abort::reason) {
            return Err(reason);
        }
        match abortable(operation(), signal).await {
            Ok(value) => return Ok(value),
            Err(error) => {
                if let Some(reason) = signal.and_then(Abort::reason) {
                    return Err(reason);
                }
                println!("{label}: retrying in 1s {error}");
                match signal {
                    Some(signal) => signal.sleep(Duration::from_secs(1)).await?,
                    None => tokio::time::sleep(Duration::from_secs(1)).await,
                }
            }
        }
    }
}

/// `idempotentProducer(name)`.
pub fn idempotent_producer(name: &str) -> Result<FutureProducer<KernelContext>> {
    idempotent_producer_with(name, KernelContext::default())
}

fn idempotent_producer_with(
    name: &str,
    context: KernelContext,
) -> Result<FutureProducer<KernelContext>> {
    let mut config = client_config(name);
    config
        // KafkaJS `idempotent: true, maxInFlightRequests: 1` and `acks: -1`
        // on every send (a producer setting in librdkafka).
        .set("enable.idempotence", "true")
        .set("acks", "all")
        .set("max.in.flight.requests.per.connection", "1")
        .set("allow.auto.create.topics", "false")
        // A delivery fails within one KafkaJS request timeout, and then the
        // caller's retry (publishEvent) recovers topics and sends again.
        .set(
            "message.timeout.ms",
            REQUEST_TIMEOUT.as_millis().to_string(),
        );
    config.create_with_context(context).map_err(kafka_error)
}

/// `Pick<Producer, "send">`: one message, acknowledged by all replicas.
pub trait EventSender: Send + Sync {
    fn send(&self, topic: &str, key: &str, value: &str) -> impl Future<Output = Result<()>> + Send;
}

impl EventSender for FutureProducer<KernelContext> {
    async fn send(&self, topic: &str, key: &str, value: &str) -> Result<()> {
        // KafkaJS waited for broker metadata instead of a full local queue.
        let record = FutureRecord::to(topic).key(key).payload(value);
        FutureProducer::send(self, record, Timeout::Never)
            .await
            .map(|_| ())
            .map_err(|(error, _)| {
                exit_if_fatal(self.client());
                kafka_error(error)
            })
    }
}

/// `publishEvent(producer, topic, event, key, recover, signal)`.
pub async fn publish_event<S, R, Fut>(
    sender: &S,
    topic: &str,
    event: &Event,
    key: Option<&str>,
    recover: R,
    signal: Option<&Abort>,
) -> Result<()>
where
    S: EventSender,
    R: Fn() -> Fut,
    Fut: Future<Output = Result<()>>,
{
    // Freeze the wire value before retrying, including across producer sessions.
    let key = key.unwrap_or(event.event_id()).to_owned();
    let value = stringify(event);
    let (key, value, recover) = (&key, &value, &recover);
    retry_kafka(
        move || async move {
            match sender.send(topic, key, value).await {
                Ok(()) => Ok(()),
                Err(error) => {
                    if let Some(reason) = signal.and_then(Abort::reason) {
                        return Err(reason);
                    }
                    recover().await?;
                    Err(error)
                }
            }
        },
        &format!("{} publish", event.event_type()),
        signal,
    )
    .await
}

pub type Recover = Box<dyn Fn() -> BoxFuture<Result<()>> + Send + Sync>;

/// `eventPublications(producer, recover, shutdownWaitMs)`.
pub struct EventPublications<S> {
    sender: S,
    recover: Recover,
    abort: Abort,
    stopping: AtomicBool,
    deadline: Mutex<Option<JoinHandle<()>>>,
    shutdown_wait: Duration,
    log: Log,
}

impl<S: EventSender> EventPublications<S> {
    pub fn new(sender: S, recover: Recover, shutdown_wait: Duration, log: Log) -> Self {
        Self {
            sender,
            recover,
            abort: Abort::new(),
            stopping: AtomicBool::new(false),
            deadline: Mutex::new(None),
            shutdown_wait,
            log,
        }
    }

    pub async fn publish(&self, topic: &str, event: &Event, key: Option<&str>) -> Result<()> {
        let result = publish_event(
            &self.sender,
            topic,
            event,
            key,
            || (self.recover)(),
            Some(&self.abort),
        )
        .await;
        if result.is_err() && self.abort.is_aborted() {
            let detail = serde_json::json!({"event_id": event.event_id(), "topic": topic, "delivery": "unknown; event may be lost"});
            (self.log)(format!("Lost event acknowledgement at shutdown {detail}"));
        }
        result
    }

    /// The clock starts at the signal, before HTTP close/drain. Even a send
    /// or metadata recovery that never settles cannot hold a handler forever.
    pub fn begin_shutdown(&self) {
        if self.stopping.swap(true, Ordering::SeqCst) {
            return;
        }
        let (abort, wait) = (self.abort.clone(), self.shutdown_wait);
        *lock(&self.deadline) = Some(tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            abort.abort(Error::new("Post-response publish shutdown deadline"));
        }));
    }

    pub fn close(&self) {
        if let Some(deadline) = lock(&self.deadline).take() {
            deadline.abort();
        }
        self.abort.abort(Error::new("Publisher stopped"));
    }

    pub fn stopping(&self) -> bool {
        self.stopping.load(Ordering::SeqCst)
    }
}

/// `publisher(name)`: an idempotent producer with topic recovery and a
/// readiness signal.
pub struct Publisher {
    name: String,
    publications: EventPublications<FutureProducer<KernelContext>>,
    health: Arc<Health>,
    abort: Abort,
    monitor: Mutex<Option<JoinHandle<()>>>,
}

// The producer is "connected" once a metadata request has succeeded
// (librdkafka connects lazily; KafkaJS's CONNECT event).
async fn connect(producer: &FutureProducer<KernelContext>, health: &Health) -> Result<()> {
    let producer = producer.clone();
    tokio::task::spawn_blocking(move || {
        producer
            .client()
            .fetch_metadata(None, REQUEST_TIMEOUT)
            .map(|_| ())
    })
    .await
    .map_err(|error| Error::new(error.to_string()))?
    .map_err(kafka_error)?;
    health.connected.store(true, Ordering::SeqCst);
    Ok(())
}

impl Publisher {
    pub async fn start(name: &str) -> Result<Arc<Self>> {
        let context = KernelContext::default();
        let health = Arc::clone(&context.health);
        let producer = idempotent_producer_with(name, context)?;
        let admin = Arc::new(Admin::new(&format!("{name}-admin"))?);
        let (startup_admin, startup_producer, startup_health) = (&admin, &producer, &health);
        retry_kafka(
            move || async move {
                ensure_topics(&**startup_admin, true).await?;
                connect(startup_producer, startup_health).await
            },
            &format!("{name} startup"),
            None,
        )
        .await?;
        health.healthy_at.store(now_ms(), Ordering::SeqCst);
        let recover: Recover = {
            let (admin, health) = (Arc::clone(&admin), Arc::clone(&health));
            Box::new(move || {
                let (admin, health) = (Arc::clone(&admin), Arc::clone(&health));
                Box::pin(async move {
                    health.healthy_at.store(0, Ordering::SeqCst);
                    ensure_topics(&*admin, false).await.map(|_| ())
                })
            })
        };
        let publisher = Arc::new(Self {
            name: name.to_owned(),
            publications: EventPublications::new(
                producer.clone(),
                recover,
                Duration::from_millis(10_000),
                stdout_log(),
            ),
            health: Arc::clone(&health),
            abort: Abort::new(),
            monitor: Mutex::new(None),
        });
        let monitor = {
            let (name, abort) = (publisher.name.clone(), publisher.abort.clone());
            tokio::spawn(async move {
                while !abort.is_aborted() {
                    let result = async {
                        ensure_topics(&*admin, false).await?;
                        if !health.connected.load(Ordering::SeqCst) {
                            connect(&producer, &health).await?;
                        }
                        Ok::<(), Error>(())
                    }
                    .await;
                    match result {
                        Ok(()) => health.healthy_at.store(now_ms(), Ordering::SeqCst),
                        Err(error) => {
                            health.healthy_at.store(0, Ordering::SeqCst);
                            println!("{name} broker unavailable {error}");
                        }
                    }
                    let _ = abort.sleep(HEALTH_INTERVAL).await;
                }
            })
        };
        *lock(&publisher.monitor) = Some(monitor);
        Ok(publisher)
    }

    pub fn ready(&self) -> bool {
        !self.publications.stopping()
            && self.health.connected.load(Ordering::SeqCst)
            && now_ms() - self.health.healthy_at.load(Ordering::SeqCst) <= HEALTH_MAX_AGE_MS
    }

    pub async fn publish(&self, topic: &str, event: &Event, key: Option<&str>) -> Result<()> {
        self.publications.publish(topic, event, key).await
    }

    pub fn begin_shutdown(&self) {
        self.publications.begin_shutdown();
    }

    /// Stops the monitor; the producer and admin close when the last
    /// reference drops (KafkaJS `disconnect()`).
    pub async fn stop(&self) {
        self.publications.close();
        self.abort.abort(Error::new("stopped"));
        let monitor = lock(&self.monitor).take();
        if let Some(monitor) = monitor {
            let _ = monitor.await;
        }
    }
}

/// An asynchronous projection step (`apply(event, heartbeat)`). librdkafka
/// heartbeats from its own thread, so there is no heartbeat callback.
pub type Apply = Arc<dyn Fn(Event) -> BoxFuture<Result<()>> + Send + Sync>;

struct ProjectionState {
    progress: Mutex<ReplayProgress>,
    needs_restart: AtomicBool,
    applying_failed: AtomicBool,
    healthy_at: AtomicI64,
}

struct ProjectionContext {
    base: KernelContext,
    state: Arc<ProjectionState>,
}

impl ClientContext for ProjectionContext {
    fn log(&self, level: RDKafkaLogLevel, facility: &str, message: &str) {
        self.base.log(level, facility, message);
    }

    fn error(&self, error: KafkaError, reason: &str) {
        self.base.error(error, reason);
    }
}

impl ConsumerContext for ProjectionContext {
    // Every group assignment starts a verified replay from offset 0 (KafkaJS
    // GROUP_JOIN + seek); a revocation is KafkaJS's REBALANCING.
    fn rebalance(
        &self,
        consumer: &BaseConsumer<Self>,
        error: RDKafkaRespErr,
        assignment: &mut TopicPartitionList,
    ) {
        if error != RDKafkaRespErr::RD_KAFKA_RESP_ERR__ASSIGN_PARTITIONS {
            lock(&self.state.progress).joined = false;
            if let Err(error) = consumer.unassign() {
                println!("Projection unassign failed {error}");
            }
            return;
        }
        let mut seeks = Vec::new();
        {
            let mut progress = lock(&self.state.progress);
            if let Err(error) =
                progress.group_joined(|topic, offset| seeks.push((topic.to_owned(), offset)))
            {
                progress.failure = Some(error.to_string());
                progress.joined = false;
                self.state.needs_restart.store(true, Ordering::SeqCst);
                println!("Projection re-join failed {error}");
            }
        }
        for (topic, offset) in seeks {
            if let Err(error) = assignment.set_partition_offset(&topic, 0, Offset::Offset(offset)) {
                println!("Projection seek failed {topic} {error}");
            }
        }
        if let Err(error) = consumer.assign(assignment) {
            lock(&self.state.progress).joined = false;
            self.state.needs_restart.store(true, Ordering::SeqCst);
            println!("Projection assign failed {error}");
        }
    }
}

type ProjectionConsumer = StreamConsumer<ProjectionContext>;

struct Runner {
    consumer: Arc<ProjectionConsumer>,
    stop: Abort,
    task: JoinHandle<()>,
}

impl Runner {
    // KafkaJS `consumer.disconnect()`: the running batch finishes first.
    async fn disconnect(self) {
        self.stop.abort(Error::new("disconnect"));
        let _ = self.task.await;
        let consumer = self.consumer;
        let _ = tokio::task::spawn_blocking(move || drop(consumer)).await;
    }
}

fn projection_consumer(
    name: &str,
    sources: &[&'static str],
    state: &Arc<ProjectionState>,
) -> Result<ProjectionConsumer> {
    let mut config = client_config(name);
    config
        // TypeScript made one group id per process and reused it on every
        // `consumer.run()` restart; a librdkafka consumer cannot be restarted,
        // so each restart here joins a fresh group. Nothing reads committed
        // offsets (auto commit is off and every join replays from 0).
        .set("group.id", format!("{name}-{}", uuid::Uuid::new_v4()))
        .set("allow.auto.create.topics", "false")
        .set("session.timeout.ms", "60000")
        // KafkaJS has no poll deadline; hierarchy's store retries may hold one
        // event for minutes. librdkafka's maximum keeps the member in the group.
        .set("max.poll.interval.ms", "86400000")
        // KafkaJS `maxWaitTimeInMs: 1_000, maxBytesPerPartition: 1_048_576`.
        .set("fetch.wait.max.ms", "1000")
        .set("max.partition.fetch.bytes", "1048576")
        // KafkaJS `autoCommit: false`, `fromBeginning: true`.
        .set("enable.auto.commit", "false")
        .set("enable.auto.offset.store", "false")
        .set("auto.offset.reset", "earliest");
    let consumer: ProjectionConsumer = config
        .create_with_context(ProjectionContext {
            base: KernelContext::default(),
            state: Arc::clone(state),
        })
        .map_err(kafka_error)?;
    consumer.subscribe(sources).map_err(kafka_error)?;
    Ok(consumer)
}

// KafkaJS `eachBatch` with `partitionsConsumedConcurrently: 1`, one message
// at a time; an error is KafkaJS's CRASH (`restartOnFailure: false`).
async fn consume(
    consumer: Arc<ProjectionConsumer>,
    state: Arc<ProjectionState>,
    apply: Apply,
    stop: Abort,
    monitor: Abort,
) {
    loop {
        let received = tokio::select! {
            biased;
            _ = stop.aborted() => return,
            received = consumer.recv() => received,
        };
        let step = async {
            let message = received.map_err(kafka_error)?;
            let (topic, offset) = (message.topic().to_owned(), message.offset());
            let payload = message.payload().map(<[u8]>::to_vec);
            drop(message);
            if !lock(&state.progress).joined {
                return Ok(());
            }
            let Some(payload) = payload else {
                state.applying_failed.store(true, Ordering::SeqCst);
                return Err(Error::new("Event store contains a tombstone"));
            };
            if !lock(&state.progress).should_apply(&topic, offset, &payload)? {
                return Ok(());
            }
            let applied = async {
                // `message.value.toString("utf8")`.
                apply(decode_event(&topic, &String::from_utf8_lossy(&payload))?).await?;
                lock(&state.progress).applied(&topic, offset, &payload)
            }
            .await;
            if applied.is_err() {
                state
                    .applying_failed
                    .store(!monitor.is_aborted(), Ordering::SeqCst);
            }
            applied
        }
        .await;
        if let Err(error) = step {
            {
                let mut progress = lock(&state.progress);
                progress.failure = Some(error.to_string());
                progress.joined = false;
            }
            state.needs_restart.store(true, Ordering::SeqCst);
            println!("Projection interrupted {error}");
            if state.applying_failed.load(Ordering::SeqCst) {
                // An application failure may have partially mutated memory; replay cleanly.
                tokio::spawn(async {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    std::process::exit(1);
                });
            }
            return;
        }
    }
}

/// `startProjection(name, sourceTopics, apply)`.
pub struct Projection {
    state: Arc<ProjectionState>,
    abort: Abort,
    monitor: Mutex<Option<JoinHandle<()>>>,
}

impl Projection {
    pub async fn start(name: &str, sources: &[&'static str], apply: Apply) -> Result<Arc<Self>> {
        let admin = Arc::new(Admin::new(name)?);
        let startup_admin = &admin;
        let startup = retry_kafka(
            move || async move {
                let admin = startup_admin;
                ensure_topics(&**admin, true).await?;
                let mut offsets = Vec::new();
                for topic in sources {
                    offsets.push((*topic, admin.end_offset(topic).await?));
                }
                Ok(offsets)
            },
            &format!("{name} startup"),
            None,
        )
        .await?;
        let state = Arc::new(ProjectionState {
            progress: Mutex::new(ReplayProgress::new(&startup, &INPUT_COUNTS)),
            needs_restart: AtomicBool::new(true),
            applying_failed: AtomicBool::new(false),
            healthy_at: AtomicI64::new(0),
        });
        let abort = Abort::new();
        let monitor = {
            let (name, sources, state, abort) = (
                name.to_owned(),
                sources.to_vec(),
                Arc::clone(&state),
                abort.clone(),
            );
            tokio::spawn(async move {
                let mut runner: Option<Runner> = None;
                while !abort.is_aborted() {
                    let result = async {
                        let created = ensure_topics(&*admin, false).await?;
                        if created.iter().any(|topic| sources.contains(topic)) {
                            state.needs_restart.store(true, Ordering::SeqCst);
                        }
                        for topic in &sources {
                            // Consumption can advance while the admin response is in flight.
                            let applied_before_request = lock(&state.progress).next_offset(topic);
                            let end = admin.end_offset(topic).await?;
                            lock(&state.progress).check_end_sampled(
                                topic,
                                end,
                                applied_before_request,
                            )?;
                        }
                        if state.needs_restart.load(Ordering::SeqCst) {
                            lock(&state.progress).joined = false;
                            if let Some(previous) = runner.take() {
                                previous.disconnect().await;
                            }
                            let consumer = Arc::new(projection_consumer(&name, &sources, &state)?);
                            state.needs_restart.store(false, Ordering::SeqCst);
                            lock(&state.progress).failure = None;
                            let stop = Abort::new();
                            let task = tokio::spawn(consume(
                                Arc::clone(&consumer),
                                Arc::clone(&state),
                                Arc::clone(&apply),
                                stop.clone(),
                                abort.clone(),
                            ));
                            runner = Some(Runner {
                                consumer,
                                stop,
                                task,
                            });
                        }
                        Ok::<(), Error>(())
                    }
                    .await;
                    match result {
                        Ok(()) => state.healthy_at.store(now_ms(), Ordering::SeqCst),
                        Err(error) => {
                            state.needs_restart.store(true, Ordering::SeqCst);
                            {
                                let mut progress = lock(&state.progress);
                                progress.joined = false;
                                progress.failure = Some(error.to_string());
                            }
                            state.healthy_at.store(0, Ordering::SeqCst);
                            println!("{name} recovery: retrying {error}");
                        }
                    }
                    let _ = abort.sleep(HEALTH_INTERVAL).await;
                }
                if let Some(runner) = runner {
                    runner.disconnect().await;
                }
            })
        };
        Ok(Arc::new(Self {
            state,
            abort,
            monitor: Mutex::new(Some(monitor)),
        }))
    }

    pub fn ready(&self) -> bool {
        lock(&self.state.progress).ready()
            && now_ms() - self.state.healthy_at.load(Ordering::SeqCst) <= HEALTH_MAX_AGE_MS
    }

    pub fn status(&self) -> Value {
        lock(&self.state.progress).status()
    }

    pub async fn stop(&self) {
        self.abort.abort(Error::new("stopped"));
        let monitor = lock(&self.monitor).take();
        if let Some(monitor) = monitor {
            let _ = monitor.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::ButtonPressed;

    fn pressed(event_id: &str, occurred_at: &str) -> Event {
        Event::ButtonPressed(ButtonPressed::new(
            event_id.to_owned(),
            "M001".to_owned(),
            "2026-07".to_owned(),
            occurred_at.to_owned(),
        ))
    }

    /// librdkafka's `rd_kafka_test_fatal_error`: the client turns fatal as
    /// an out-of-order sequence would make it.
    fn fabricate_fatal(producer: &FutureProducer<KernelContext>) {
        let code = unsafe {
            rdkafka::bindings::rd_kafka_test_fatal_error(
                producer.client().native_ptr(),
                RDKafkaRespErr::RD_KAFKA_RESP_ERR_OUT_OF_ORDER_SEQUENCE_NUMBER,
                c"fabricated".as_ptr(),
            )
        };
        assert_eq!(code, RDKafkaRespErr::RD_KAFKA_RESP_ERR_NO_ERROR);
    }

    // A fatal error (fabricated here with librdkafka's
    // `rd_kafka_test_fatal_error`) reaches the error callback with its
    // underlying code, not `Fatal`; the client's `fatal_error()` tells it
    // apart, and every later send fails, so a failed send checks it.
    #[tokio::test]
    async fn a_failed_send_finds_a_librdkafka_fatal_error() {
        let producer = idempotent_producer("fatal-test").unwrap();
        assert_eq!(fatal_error(producer.client()), None);
        fabricate_fatal(&producer);
        let record = FutureRecord::to(topics::PRESSED).key("M001").payload("{}");
        let failed = FutureProducer::send(&producer, record, Timeout::Never).await;
        assert!(failed.is_err());
        assert_eq!(
            fatal_error(producer.client()).as_deref(),
            Some(
                "Kafka client failed for good: OutOfOrderSequenceNumber: \
                 test_fatal_error: fabricated"
            )
        );
    }

    const FATAL_CHILD: &str = "ACME_KERNEL_FATAL_SEND_CHILD";

    // Runs only in the process the next test starts: a send through
    // `EventSender` on a fatal client must not return.
    #[tokio::test]
    async fn fatal_send_child() {
        if std::env::var_os(FATAL_CHILD).is_none() {
            return;
        }
        let producer = idempotent_producer("fatal-exit-test").unwrap();
        fabricate_fatal(&producer);
        let sent = EventSender::send(&producer, topics::PRESSED, "M001", "{}").await;
        panic!("the send returned instead of exiting: {sent:?}");
    }

    // The service exits 1 with the fatal error in its log when a send finds
    // the client fatal (`exit_if_fatal` in `EventSender::send`).
    #[test]
    fn a_send_on_a_fatal_client_exits_1() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "kafka::tests::fatal_send_child", "--nocapture"])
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

    #[derive(Default)]
    struct FakeAdmin {
        existing: Mutex<Vec<String>>,
        created: Mutex<Vec<String>>,
        altered: Mutex<usize>,
    }

    impl TopicAdmin for FakeAdmin {
        async fn list_topics(&self) -> Result<Vec<String>> {
            Ok(lock(&self.existing).clone())
        }

        async fn create_topics(&self, topics: &[&'static str]) -> Result<()> {
            let mut created = lock(&self.created);
            created.extend(topics.iter().map(|topic| (*topic).to_owned()));
            let mut existing = lock(&self.existing);
            existing.extend(created.iter().cloned());
            Ok(())
        }

        async fn alter_configs(&self, _topics: &[&'static str]) -> Result<()> {
            *lock(&self.altered) += 1;
            Ok(())
        }
    }

    fn setting(topic: &str, name: &str) -> &'static str {
        topic_configuration(topic)
            .into_iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value)
            .unwrap_or_default()
    }

    // kafka.test.ts "startup and recovery recreate missing topics; only beacon
    // retention is bounded".
    #[tokio::test]
    async fn startup_and_recovery_recreate_missing_topics() {
        let admin = FakeAdmin {
            existing: Mutex::new(vec![topics::NODES.to_owned()]),
            ..FakeAdmin::default()
        };
        ensure_topics(&admin, true).await.unwrap();
        assert_eq!(lock(&admin.created).len(), 6);
        assert_eq!(*lock(&admin.altered), 1);
        lock(&admin.existing).retain(|topic| topic != topics::PRESSED);
        assert_eq!(
            ensure_topics(&admin, false).await.unwrap(),
            vec![topics::PRESSED]
        );
        assert_eq!(*lock(&admin.altered), 1);
        for topic in [
            topics::NODES,
            topics::EDGES,
            topics::TRANSACTIONS,
            topics::PRESSED,
        ] {
            assert_eq!(setting(topic, "retention.ms"), "-1");
        }
        assert_eq!(setting(topics::PAGE_VIEWED, "retention.ms"), "86400000");
        assert_eq!(
            setting(topics::BUTTON_HOVERED, "retention.bytes"),
            "268435456"
        );
    }

    struct Recording<F> {
        sent: Mutex<Vec<(String, String)>>,
        respond: F,
    }

    impl<F: Fn(usize) -> BoxFuture<Result<()>> + Send + Sync> EventSender for Recording<F> {
        async fn send(&self, _topic: &str, key: &str, value: &str) -> Result<()> {
            let attempt = {
                let mut sent = lock(&self.sent);
                sent.push((key.to_owned(), value.to_owned()));
                sent.len()
            };
            (self.respond)(attempt).await
        }
    }

    // kafka.test.ts "one press retains identical event bytes when a publish
    // retry crosses a reconnect". The event is borrowed immutably, so the
    // TypeScript test's mutation between attempts cannot happen here.
    #[tokio::test]
    async fn one_press_retains_identical_bytes_across_a_reconnect() {
        let sender = Recording {
            sent: Mutex::new(Vec::new()),
            respond: |attempt: usize| -> BoxFuture<Result<()>> {
                Box::pin(async move {
                    if attempt == 1 {
                        Err(Error::new("acknowledgement lost"))
                    } else {
                        Ok(())
                    }
                })
            },
        };
        let sessions = AtomicI64::new(1);
        let event = pressed("one-press", "2026-10-21T00:00:00.000Z");
        let counted = &sessions;
        publish_event(
            &sender,
            topics::PRESSED,
            &event,
            Some("M001"),
            move || async move {
                counted.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            None,
        )
        .await
        .unwrap();
        assert_eq!(sessions.load(Ordering::SeqCst), 2);
        let sent = lock(&sender.sent);
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0], sent[1]);
        assert_eq!(sent[0].0, "M001");
        assert_eq!(
            sent[1].1,
            r#"{"schema_version":1,"event_id":"one-press","type":"ButtonPressed","merchant_id":"M001","period":"2026-07","occurred_at":"2026-10-21T00:00:00.000Z"}"#
        );
    }

    fn recorded_log() -> (Log, Arc<Mutex<Vec<String>>>) {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&lines);
        (Arc::new(move |line| lock(&sink).push(line)), lines)
    }

    fn losses(lines: &Mutex<Vec<String>>) -> Vec<String> {
        lock(lines)
            .iter()
            .filter_map(|line| line.strip_prefix("Lost event acknowledgement at shutdown "))
            .map(|detail| {
                serde_json::from_str::<Value>(detail).unwrap()["event_id"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    }

    const WAIT: Duration = Duration::from_millis(50);

    // kafka.test.ts "shutdown bounds hung sends and metadata recovery and logs
    // each unresolved event ID" (real time, with a 50 ms grace period).
    #[tokio::test]
    async fn shutdown_bounds_hung_sends_and_recovery() {
        let (log, lines) = recorded_log();
        for hung_recovery in [false, true] {
            let recovering = Arc::new(AtomicBool::new(false));
            let flag = Arc::clone(&recovering);
            let recover: Recover = Box::new(move || {
                let flag = Arc::clone(&flag);
                Box::pin(async move {
                    flag.store(true, Ordering::SeqCst);
                    std::future::pending::<Result<()>>().await
                })
            });
            let sender = Recording {
                sent: Mutex::new(Vec::new()),
                respond: move |_: usize| -> BoxFuture<Result<()>> {
                    Box::pin(async move {
                        if hung_recovery {
                            Err(Error::new("broker unavailable"))
                        } else {
                            std::future::pending().await
                        }
                    })
                },
            };
            let publications = EventPublications::new(sender, recover, WAIT, Arc::clone(&log));
            let event = pressed(
                if hung_recovery {
                    "lost-recovery"
                } else {
                    "lost-send"
                },
                "2026-10-22T00:00:00.000Z",
            );
            let control = async {
                // Let both the send and its rejection/recovery continuation start.
                tokio::time::sleep(Duration::from_millis(10)).await;
                assert_eq!(recovering.load(Ordering::SeqCst), hung_recovery);
                publications.begin_shutdown();
                publications.begin_shutdown();
                assert!(publications.stopping());
            };
            let (published, ()) =
                tokio::join!(publications.publish(topics::PRESSED, &event, None), control);
            let error = published.unwrap_err();
            assert!(error.message().contains("shutdown deadline"), "{error}");
            publications.close();
        }
        assert_eq!(losses(&lines), ["lost-send", "lost-recovery"]);
    }

    // kafka.test.ts "shutdown permits acknowledged events within the grace
    // period and identifies later losses".
    #[tokio::test]
    async fn shutdown_permits_acknowledged_events_within_the_grace_period() {
        let (log, lines) = recorded_log();
        let sender = Recording {
            sent: Mutex::new(Vec::new()),
            respond: |_: usize| -> BoxFuture<Result<()>> { Box::pin(async { Ok(()) }) },
        };
        let publications =
            EventPublications::new(sender, Box::new(|| Box::pin(async { Ok(()) })), WAIT, log);
        publications.begin_shutdown();
        publications
            .publish(
                topics::PRESSED,
                &pressed("acknowledged", "2026-10-22T00:00:00.000Z"),
                None,
            )
            .await
            .unwrap();
        assert!(losses(&lines).is_empty());
        tokio::time::sleep(WAIT * 2).await;
        let error = publications
            .publish(
                topics::PRESSED,
                &pressed("late-response", "2026-10-22T00:00:00.000Z"),
                None,
            )
            .await
            .unwrap_err();
        assert!(error.message().contains("shutdown deadline"), "{error}");
        assert_eq!(losses(&lines), ["late-response"]);
        publications.close();
    }

    #[tokio::test]
    async fn abort_keeps_the_first_reason() {
        let abort = Abort::new();
        assert!(abort.reason().is_none());
        abort.abort(Error::new("first"));
        abort.abort(Error::new("second"));
        assert_eq!(abort.aborted().await.message(), "first");
        assert_eq!(
            abort
                .sleep(Duration::from_secs(60))
                .await
                .unwrap_err()
                .message(),
            "first"
        );
    }
}
