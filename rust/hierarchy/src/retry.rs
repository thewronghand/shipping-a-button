//! Port of `services/hierarchy/src/retry.ts`: retry a store operation with a
//! capped backoff until it succeeds or the signal aborts.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use acme_kernel::kafka::{Abort, BoxFuture};
use acme_kernel::Result;

pub type Heartbeat = Arc<dyn Fn() -> BoxFuture<Result<()>> + Send + Sync>;
/// `wait(ms, signal)`.
pub type Wait = Arc<dyn Fn(u64, Option<Abort>) -> BoxFuture<Result<()>> + Send + Sync>;

/// `StoreRetry`: every option may be left out.
#[derive(Clone, Default)]
pub struct StoreRetry {
    pub signal: Option<Abort>,
    /// KafkaJS's `heartbeat` kept the consumer group session alive during
    /// long retries. librdkafka sends heartbeats on its own thread, so the
    /// service leaves this empty; only tests fill it.
    pub heartbeat: Option<Heartbeat>,
    pub wait: Option<Wait>,
}

impl StoreRetry {
    /// `signal?.throwIfAborted()`.
    fn check(&self) -> Result<()> {
        match self.signal.as_ref().and_then(Abort::reason) {
            Some(reason) => Err(reason),
            None => Ok(()),
        }
    }
}

const FIRST_BACKOFF_MS: u64 = 250;
const MAX_BACKOFF_MS: u64 = 5_000;

/// `retryStore(operation, label, options)`.
pub async fn retry_store<T, F, Fut>(
    mut operation: F,
    label: &str,
    options: &StoreRetry,
) -> Result<T>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    let mut backoff = FIRST_BACKOFF_MS;
    loop {
        options.check()?;
        if let Some(heartbeat) = &options.heartbeat {
            heartbeat().await?;
        }
        match operation().await {
            Ok(value) => return Ok(value),
            Err(error) => {
                options.check()?;
                println!("{label}: retrying in {backoff}ms {error}");
                match (&options.wait, &options.signal) {
                    (Some(wait), signal) => wait(backoff, signal.clone()).await?,
                    (None, Some(signal)) => signal.sleep(Duration::from_millis(backoff)).await?,
                    (None, None) => tokio::time::sleep(Duration::from_millis(backoff)).await,
                }
                backoff = (backoff * 2).min(MAX_BACKOFF_MS);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    use acme_kernel::Error;

    // graphs.test.ts "store backoff is capped, cancellation stops retries and
    // heartbeat failure is propagated".
    #[tokio::test]
    async fn backoff_is_capped_and_cancellation_and_heartbeat_failures_stop_retries() {
        let abort = Abort::new();
        let waits = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&waits);
        let wait: Wait = Arc::new(move |ms, signal| {
            let recorded = Arc::clone(&recorded);
            Box::pin(async move {
                let mut waits = recorded.lock().unwrap();
                waits.push(ms);
                if waits.len() == 8 {
                    if let Some(signal) = signal {
                        signal.abort(Error::new("This operation was aborted"));
                    }
                }
                Ok(())
            })
        });
        let options = StoreRetry {
            signal: Some(abort.clone()),
            heartbeat: None,
            wait: Some(wait),
        };
        let failed = retry_store(
            || async { Err::<(), _>(Error::new("offline")) },
            "test",
            &options,
        )
        .await;
        assert!(failed.unwrap_err().message().contains("aborted"));
        assert_eq!(
            *waits.lock().unwrap(),
            [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000]
        );

        let attempts = AtomicUsize::new(0);
        let heartbeat: Heartbeat =
            Arc::new(|| Box::pin(async { Err(Error::new("lost assignment")) }));
        let options = StoreRetry {
            heartbeat: Some(heartbeat),
            ..StoreRetry::default()
        };
        let failed = retry_store(
            || async {
                attempts.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            "test",
            &options,
        )
        .await;
        assert!(failed.unwrap_err().message().contains("lost assignment"));
        assert_eq!(attempts.load(Ordering::SeqCst), 0);
    }
}
