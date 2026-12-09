//! acme-probe: the smallest linux binary with the server images' native code
//! (librdkafka through acme-kernel, ring through neo4rs), for
//! tools/rust-determinism.sh until T3's services exist. It prints the linked
//! librdkafka version; with KAFKA_BROKERS set it also starts and drops the
//! kernel's idempotent producer, and `acme-probe <bolt-uri>` opens a Neo4j
//! connection pool (NEO4J_USER, NEO4J_PASSWORD).

#[tokio::main]
async fn main() {
    println!("librdkafka {}", acme_kernel::kafka::librdkafka_version());
    if std::env::var_os("KAFKA_BROKERS").is_some() {
        match acme_kernel::kafka::idempotent_producer("acme-probe") {
            Ok(_) => println!("producer created"),
            Err(error) => println!("producer: {error}"),
        }
    }
    let Some(uri) = std::env::args().nth(1) else {
        return;
    };
    let config = neo4rs::ConfigBuilder::new()
        .uri(uri)
        .user(std::env::var("NEO4J_USER").unwrap_or_default())
        .password(std::env::var("NEO4J_PASSWORD").unwrap_or_default())
        .build();
    match config {
        Ok(config) => match neo4rs::Graph::connect(config).await {
            Ok(_) => println!("neo4j reachable"),
            Err(error) => println!("neo4j: {error}"),
        },
        Err(error) => println!("neo4j: {error}"),
    }
}
