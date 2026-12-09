//! The public HTTP surface the desktop client reads: FR-5's JSON API and the
//! button's CSV route, the same URLs a browser uses at the portal's ingress.
//! Nothing here reaches inside the cluster.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;

/// Where the portal's ingress is; `ACME_DESKTOP_BASE_URL` overrides it (tests
/// point it at their own server).
pub const BASE_URL_ENV: &str = "ACME_DESKTOP_BASE_URL";
pub const DEFAULT_BASE_URL: &str = "http://127.0.0.1:8098";

/// `/api/merchants.json`'s entries.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Merchant {
    pub merchant_id: String,
    pub merchant_name: String,
    pub agency_name: String,
    pub distributor_name: String,
}

/// `/api/periods.json`.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Periods {
    pub periods: Vec<String>,
}

/// `/api/m/<mid>/<period>/summary.json` (FR-1). Money is whole won, i64.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Summary {
    pub transactions: u64,
    pub amount: i64,
    pub fee: i64,
    pub payout: i64,
}

/// An entry of `/api/m/<mid>/<period>/daily.json` (FR-2).
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Day {
    pub date: String,
    pub settlement_date: String,
    pub transactions: u64,
    pub amount: i64,
    pub fee: i64,
    pub payout: i64,
}

/// `/api/counter.json` (FR-4).
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Counter {
    pub total: u64,
    pub by_merchant: BTreeMap<String, u64>,
    pub counted_at: String,
}

/// The portal's ingress.
#[derive(Clone, Debug)]
pub struct Api {
    base: String,
    client: reqwest::Client,
}

impl PartialEq for Api {
    fn eq(&self, other: &Self) -> bool {
        self.base == other.base
    }
}

impl Api {
    /// `base` is an origin such as `http://127.0.0.1:8098`. Requests go to it
    /// directly (no proxy from the environment) and give up after 15 s, as
    /// tools/parity.ts does.
    pub fn new(base: &str) -> Result<Api, String> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|error| format!("HTTP client: {error}"))?;
        Ok(Api {
            base: base.trim_end_matches('/').to_owned(),
            client,
        })
    }

    /// The ingress named by `ACME_DESKTOP_BASE_URL`, or the local one.
    pub fn from_env() -> Result<Api, String> {
        Api::new(&std::env::var(BASE_URL_ENV).unwrap_or_else(|_| DEFAULT_BASE_URL.to_owned()))
    }

    /// A 200 response's body, or the reason there is none.
    async fn get(&self, path: &str) -> Result<Vec<u8>, String> {
        let url = format!("{}{path}", self.base);
        let response = self
            .client
            .get(&url)
            .send()
            .await
            .map_err(|error| format!("GET {path}: {error}"))?;
        let status = response.status();
        let body = response
            .bytes()
            .await
            .map_err(|error| format!("GET {path}: {error}"))?;
        if status != reqwest::StatusCode::OK {
            return Err(format!("GET {path}: {status}"));
        }
        Ok(body.to_vec())
    }

    /// An FR-5 JSON document. Only `/api/*.json` paths: a CSV through here
    /// would be a press nobody made.
    async fn json<T: DeserializeOwned>(&self, path: &str) -> Result<T, String> {
        if !(path.starts_with("/api/") && path.ends_with(".json")) {
            return Err(format!("not an FR-5 JSON path: {path}"));
        }
        let body = self.get(path).await?;
        serde_json::from_slice(&body).map_err(|error| format!("GET {path}: {error}"))
    }

    pub async fn merchants(&self) -> Result<Vec<Merchant>, String> {
        self.json("/api/merchants.json").await
    }

    pub async fn periods(&self) -> Result<Periods, String> {
        self.json("/api/periods.json").await
    }

    pub async fn summary(&self, merchant: &str, period: &str) -> Result<Summary, String> {
        self.json(&format!("/api/m/{merchant}/{period}/summary.json")).await
    }

    pub async fn daily(&self, merchant: &str, period: &str) -> Result<Vec<Day>, String> {
        self.json(&format!("/api/m/{merchant}/{period}/daily.json")).await
    }

    pub async fn counter(&self) -> Result<Counter, String> {
        self.json("/api/counter.json").await
    }

    /// FR-3: the statement through the button's route, the URL the page's
    /// button links to (`<period>.csv` next to `/m/<mid>/<period>.html`).
    /// Every call is a press: the counter counts it.
    pub async fn statement(&self, merchant: &str, period: &str) -> Result<Vec<u8>, String> {
        self.get(&statement_path(merchant, period)).await
    }
}

/// The button's route for a merchant's period.
pub fn statement_path(merchant: &str, period: &str) -> String {
    format!("/m/{merchant}/{period}.csv")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_statement_is_the_buttons_route() {
        assert_eq!(statement_path("M001", "2026-07"), "/m/M001/2026-07.csv");
    }

    #[tokio::test]
    async fn json_refuses_anything_but_fr5_json_paths() {
        // An unroutable origin: a refused path must fail before any request.
        let api = Api::new("http://127.0.0.1:9").unwrap();
        let error = api.json::<Periods>("/m/M001/2026-07.csv").await.unwrap_err();
        assert_eq!(error, "not an FR-5 JSON path: /m/M001/2026-07.csv");
    }

    #[test]
    fn money_reads_as_i64() {
        let summary: Summary = serde_json::from_str(
            r#"{"amount":572706700,"fee":18898265,"merchant_id":"M001","payout":553808435,"period":"2026-07","transactions":2316}"#,
        )
        .unwrap();
        assert_eq!(summary.amount, 572_706_700);
        assert_eq!(summary.transactions, 2316);
    }
}
