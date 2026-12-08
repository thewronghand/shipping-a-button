//! Port of `services/kernel/src/figures.ts`. Money is i64 with checked
//! arithmetic: a sum or fee beyond the i64 range is an error, where the
//! TypeScript BigInt would carry on.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};

use crate::error::{Error, Result};
use crate::time::settlement_date;
use crate::validation::{integer, money, parse_money};

/// JavaScript's `a < b` on strings: UTF-16 code units, independent of locale.
pub fn js_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Field order is the `Merchant` interface's, which hierarchy's JSON follows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Merchant {
    pub merchant_id: String,
    pub merchant_name: String,
    pub agency_id: String,
    pub agency_name: String,
    pub distributor_id: String,
    pub distributor_name: String,
    pub fee_bp: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Method {
    Card,
    Transfer,
    Easypay,
}

impl Method {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "card" => Ok(Self::Card),
            "transfer" => Ok(Self::Transfer),
            "easypay" => Ok(Self::Easypay),
            _ => Err(Error::new("Invalid method")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Approved,
    Cancelled,
}

impl Status {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "approved" => Ok(Self::Approved),
            "cancelled" => Ok(Self::Cancelled),
            _ => Err(Error::new("Invalid status")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Transaction {
    pub tx_id: String,
    pub merchant_id: String,
    pub date: String,
    pub time: String,
    pub method: Method,
    pub status: Status,
    pub amount: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Summary {
    pub transactions: u64,
    pub amount: i64,
    pub fee: i64,
    pub payout: i64,
}

/// Key order of the object `Figures.record` creates.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Day {
    pub date: String,
    pub settlement_date: String,
    pub transactions: u64,
    pub amount: i64,
    pub fee: i64,
    pub payout: i64,
}

/// settlement's summary body: `{ merchant_id, period, ...summarize(days) }`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeriodSummary {
    pub merchant_id: String,
    pub period: String,
    pub transactions: u64,
    pub amount: i64,
    pub fee: i64,
    pub payout: i64,
}

impl PeriodSummary {
    pub fn new(merchant_id: &str, period: &str, summary: Summary) -> Self {
        let Summary {
            transactions,
            amount,
            fee,
            payout,
        } = summary;
        Self {
            merchant_id: merchant_id.to_owned(),
            period: period.to_owned(),
            transactions,
            amount,
            fee,
            payout,
        }
    }
}

/// The `Counter` interface. `by_merchant` keeps first-seen order, as a
/// JavaScript object does for keys that are not array indices (merchant IDs
/// are `M` and three digits, never indices).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Counter {
    pub total: u64,
    by_merchant: Vec<(String, u64)>,
}

impl Counter {
    pub fn increment(&mut self, merchant_id: &str) {
        self.total += 1;
        match self
            .by_merchant
            .iter_mut()
            .find(|(id, _)| id == merchant_id)
        {
            Some((_, count)) => *count += 1,
            None => self.by_merchant.push((merchant_id.to_owned(), 1)),
        }
    }

    pub fn by_merchant(&self) -> &[(String, u64)] {
        &self.by_merchant
    }
}

impl Serialize for Counter {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        struct ByMerchant<'a>(&'a [(String, u64)]);
        impl Serialize for ByMerchant<'_> {
            fn serialize<S: Serializer>(
                &self,
                serializer: S,
            ) -> std::result::Result<S::Ok, S::Error> {
                let mut map = serializer.serialize_map(Some(self.0.len()))?;
                for (id, count) in self.0 {
                    map.serialize_entry(id, count)?;
                }
                map.end()
            }
        }
        let mut map = serializer.serialize_map(Some(2))?;
        map.serialize_entry("total", &self.total)?;
        map.serialize_entry("by_merchant", &ByMerchant(&self.by_merchant))?;
        map.end()
    }
}

pub fn csv_rows(text: &str, columns: &[&str]) -> Result<Vec<Vec<String>>> {
    let text = text.strip_suffix('\n').unwrap_or(text);
    let mut lines = text.split('\n');
    if lines.next() != Some(columns.join(",").as_str()) {
        return Err(Error::new("Unexpected CSV header"));
    }
    lines
        .map(|line| {
            let cells: Vec<String> = line.split(',').map(str::to_owned).collect();
            if cells.len() != columns.len() || line.contains(['\r', '"']) {
                return Err(Error::new("Invalid fixture CSV row"));
            }
            Ok(cells)
        })
        .collect()
}

/// JavaScript's `Number(text)` for the forms a CSV cell can hold: trimmed,
/// empty is 0, decimal, exponent and 0x/0o/0b integer literals. Anything else
/// is NaN, which `integer` refuses like an infinity or a fraction.
fn js_number(text: &str) -> f64 {
    let trimmed = crate::validation::js_trim(text);
    if trimmed.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(digits) = trimmed.strip_prefix(prefix) {
            return u64::from_str_radix(digits, radix).map_or(f64::NAN, |value| value as f64);
        }
    }
    let finite = trimmed.trim_start_matches(['+', '-']);
    if finite.starts_with(|c: char| c.is_ascii_alphabetic()) {
        return f64::NAN;
    }
    trimmed.parse().unwrap_or(f64::NAN)
}

fn csv_integer(text: &str) -> Result<u64> {
    let value = js_number(text);
    if value.fract() != 0.0 || !(0.0..=crate::validation::MAX_SAFE_INTEGER as f64).contains(&value)
    {
        return Err(Error::new("Expected a nonnegative safe integer"));
    }
    Ok(value as u64)
}

pub fn parse_merchants(text: &str) -> Result<Vec<Merchant>> {
    let columns = [
        "merchant_id",
        "merchant_name",
        "agency_id",
        "agency_name",
        "distributor_id",
        "distributor_name",
        "fee_bp",
    ];
    let mut merchants = csv_rows(text, &columns)?
        .into_iter()
        .map(|cells| {
            let [merchant_id, merchant_name, agency_id, agency_name, distributor_id, distributor_name, fee_bp]: [String; 7] =
                cells.try_into().expect("csv_rows checked the cell count");
            Ok(Merchant { merchant_id, merchant_name, agency_id, agency_name, distributor_id, distributor_name, fee_bp: csv_integer(&fee_bp)? })
        })
        .collect::<Result<Vec<_>>>()?;
    merchants.sort_by(|a, b| js_cmp(&a.merchant_id, &b.merchant_id));
    Ok(merchants)
}

pub fn parse_transactions(text: &str) -> Result<Vec<Transaction>> {
    let columns = [
        "tx_id",
        "merchant_id",
        "date",
        "time",
        "method",
        "status",
        "amount",
    ];
    csv_rows(text, &columns)?
        .into_iter()
        .map(|cells| {
            let [tx_id, merchant_id, date, time, method, status, amount]: [String; 7] =
                cells.try_into().expect("csv_rows checked the cell count");
            let method = Method::parse(&method)?;
            let status = Status::parse(&status)?;
            Ok(Transaction {
                tx_id,
                merchant_id,
                date,
                time,
                method,
                status,
                amount: parse_money(&amount)?,
            })
        })
        .collect()
}

/// `feeFor`: the per-transaction fee, truncated (both factors are
/// nonnegative). The product is taken in i128, so only a fee beyond i64 fails.
pub fn fee_for(amount: i64, bp: u64) -> Result<i64> {
    let product = i128::from(money(amount)?) * i128::from(integer(bp)?);
    i64::try_from(product / 10_000).map_err(|_| Error::new("Fee exceeds the i64 range"))
}

/// `periodOf`: `date.slice(0, 7)`.
pub fn period_of(date: &str) -> String {
    let units: Vec<u16> = date.encode_utf16().take(7).collect();
    String::from_utf16_lossy(&units)
}

fn overflow() -> Error {
    Error::new("Money exceeds the i64 range")
}

pub fn summarize(days: &[Day]) -> Result<Summary> {
    let mut total = Summary::default();
    for day in days {
        total.transactions = total
            .transactions
            .checked_add(day.transactions)
            .ok_or_else(overflow)?;
        total.amount = total.amount.checked_add(day.amount).ok_or_else(overflow)?;
        total.fee = total.fee.checked_add(day.fee).ok_or_else(overflow)?;
        total.payout = total.payout.checked_add(day.payout).ok_or_else(overflow)?;
    }
    integer(total.transactions)?;
    Ok(total)
}

pub fn statement_csv(days: &[Day]) -> Result<String> {
    let total = summarize(days)?;
    let mut csv = String::from("date,settlement_date,transactions,amount,fee,payout\n");
    for d in days {
        csv.push_str(&format!(
            "{},{},{},{},{},{}\n",
            d.date, d.settlement_date, d.transactions, d.amount, d.fee, d.payout
        ));
    }
    csv.push_str(&format!(
        "TOTAL,,{},{},{},{}\n",
        total.transactions, total.amount, total.fee, total.payout
    ));
    Ok(csv)
}

#[derive(Default)]
pub struct Figures {
    rates: HashMap<String, u64>,
    pending: HashMap<String, Vec<Transaction>>,
    daily: HashMap<String, HashMap<String, Day>>,
    months: HashSet<String>,
}

impl Figures {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_merchant(&mut self, merchant_id: &str, fee_bp: u64) -> Result<()> {
        if self
            .rates
            .get(merchant_id)
            .is_some_and(|previous| *previous != fee_bp)
        {
            return Err(Error::new("Fee changes require a new event schema"));
        }
        self.rates.insert(merchant_id.to_owned(), integer(fee_bp)?);
        for transaction in self.pending.remove(merchant_id).unwrap_or_default() {
            self.record(transaction)?;
        }
        Ok(())
    }

    pub fn record(&mut self, transaction: Transaction) -> Result<()> {
        if transaction.status != Status::Approved {
            return Ok(());
        }
        let Some(&bp) = self.rates.get(&transaction.merchant_id) else {
            self.pending
                .entry(transaction.merchant_id.clone())
                .or_default()
                .push(transaction);
            return Ok(());
        };
        let fee = fee_for(transaction.amount, bp)?;
        let days = self
            .daily
            .entry(transaction.merchant_id.clone())
            .or_default();
        let current = match days.get(&transaction.date) {
            Some(day) => day.clone(),
            None => Day {
                date: transaction.date.clone(),
                settlement_date: settlement_date(&transaction.date)?,
                transactions: 0,
                amount: 0,
                fee: 0,
                payout: 0,
            },
        };
        // Every sum is checked before the day changes, so an overflow leaves it as it was.
        let next = Day {
            transactions: current.transactions + 1,
            amount: current
                .amount
                .checked_add(transaction.amount)
                .ok_or_else(overflow)?,
            fee: current.fee.checked_add(fee).ok_or_else(overflow)?,
            payout: current
                .payout
                .checked_add(transaction.amount - fee)
                .ok_or_else(overflow)?,
            ..current
        };
        days.insert(transaction.date.clone(), next);
        self.months.insert(period_of(&transaction.date));
        Ok(())
    }

    pub fn complete(&self) -> bool {
        self.pending.is_empty()
    }

    pub fn has_merchant(&self, merchant_id: &str) -> bool {
        self.rates.contains_key(merchant_id)
    }

    pub fn merchant_count(&self) -> usize {
        self.rates.len()
    }

    pub fn periods(&self) -> Vec<String> {
        let mut periods: Vec<String> = self.months.iter().cloned().collect();
        periods.sort_by(|a, b| js_cmp(a, b));
        periods
    }

    pub fn days(&self, merchant_id: &str, period: &str) -> Vec<Day> {
        let mut days: Vec<Day> = self
            .daily
            .get(merchant_id)
            .map(|days| {
                days.values()
                    .filter(|day| period_of(&day.date) == period)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        days.sort_by(|a, b| js_cmp(&a.date, &b.date));
        days
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::stringify;

    #[test]
    fn numbers_trim_as_javascript_does() {
        // `Number("\u00855")` is NaN; `Number(" 5\ufeff")` is 5.
        assert!(js_number("\u{85}5").is_nan());
        assert_eq!(js_number(" 5\u{feff}"), 5.0);
    }

    fn transaction(date: &str, status: Status, amount: i64) -> Transaction {
        Transaction {
            tx_id: "T0000001".into(),
            merchant_id: "M001".into(),
            date: date.into(),
            time: "00:00:00".into(),
            method: Method::Card,
            status,
            amount,
        }
    }

    // figures.test.ts "merchant ordering uses ASCII code units independent of host locale".
    #[test]
    fn merchant_ordering_uses_code_units() {
        let input = "merchant_id,merchant_name,agency_id,agency_name,distributor_id,distributor_name,fee_bp\n".to_owned()
            + &["Ma", "M_", "MA"].map(|id| format!("{id},Name,A001,Agency,D001,Distributor,100\n")).concat();
        let ids: Vec<String> = parse_merchants(&input)
            .unwrap()
            .into_iter()
            .map(|m| m.merchant_id)
            .collect();
        assert_eq!(ids, ["MA", "M_", "Ma"]);
    }

    // figures.test.ts "per-transaction truncation, cross-month settlement,
    // empty periods and out-of-order rates".
    #[test]
    fn truncation_settlement_empty_periods_and_out_of_order_rates() {
        assert_eq!(fee_for(101, 150).unwrap(), 1);
        assert_eq!(fee_for(101, 150).unwrap() * 2, 2);
        assert_eq!(fee_for(202, 150).unwrap(), 3);
        assert_eq!(settlement_date("2026-07-30").unwrap(), "2026-08-01");
        assert_eq!(settlement_date("2028-02-28").unwrap(), "2028-03-01");
        assert!(fee_for(-1, 350).is_err());
        let mut figures = Figures::new();
        figures
            .record(transaction("2026-07-30", Status::Approved, 101))
            .unwrap();
        assert!(!figures.complete());
        figures
            .record(transaction("2026-07-30", Status::Cancelled, 101))
            .unwrap();
        figures.register_merchant("M001", 150).unwrap();
        assert!(figures.complete());
        assert_eq!(figures.periods(), ["2026-07"]);
        assert_eq!(
            summarize(&figures.days("M001", "2026-07")).unwrap(),
            Summary {
                transactions: 1,
                amount: 101,
                fee: 1,
                payout: 100
            }
        );
        assert_eq!(
            statement_csv(&figures.days("M001", "2026-08")).unwrap(),
            "date,settlement_date,transactions,amount,fee,payout\nTOTAL,,0,0,0,0\n"
        );
        assert!(figures.register_merchant("M001", 151).is_err());
    }

    // figures.test.ts "amounts, per-transaction fees, daily and period totals
    // remain exact beyond binary64 integers".
    #[test]
    fn money_stays_exact_beyond_binary64_integers() {
        let mut figures = Figures::new();
        figures.register_merchant("M001", 330).unwrap();
        for date in ["2026-07-30", "2026-07-31"] {
            figures
                .record(transaction(date, Status::Approved, 9_007_199_254_740_993))
                .unwrap();
        }
        let days = figures.days("M001", "2026-07");
        assert_eq!(
            summarize(&days).unwrap(),
            Summary {
                transactions: 2,
                amount: 18_014_398_509_481_986,
                fee: 594_475_150_812_904,
                payout: 17_419_923_358_669_082
            }
        );
        assert!(statement_csv(&days)
            .unwrap()
            .ends_with("TOTAL,,2,18014398509481986,594475150812904,17419923358669082\n"));
    }

    #[test]
    fn overflow_is_an_error_and_leaves_the_day_unchanged() {
        let mut figures = Figures::new();
        figures.register_merchant("M001", 0).unwrap();
        figures
            .record(transaction("2026-07-30", Status::Approved, i64::MAX))
            .unwrap();
        assert!(figures
            .record(transaction("2026-07-30", Status::Approved, 1))
            .is_err());
        assert_eq!(figures.days("M001", "2026-07")[0].amount, i64::MAX);
        assert_eq!(fee_for(i64::MAX, 10_000).unwrap(), i64::MAX);
        assert!(fee_for(i64::MAX, 10_001).is_err());
    }

    #[test]
    fn counter_keeps_first_seen_merchant_order() {
        let mut counter = Counter::default();
        for id in ["M002", "M001", "M002"] {
            counter.increment(id);
        }
        assert_eq!(
            stringify(&counter),
            r#"{"total":3,"by_merchant":{"M002":2,"M001":1}}"#
        );
    }

    #[test]
    fn csv_cells_read_numbers_as_javascript_does() {
        for (text, expected) in [
            ("330", Some(330)),
            ("", Some(0)),
            (" 12 ", Some(12)),
            ("1e2", Some(100)),
            ("0x10", Some(16)),
            ("12.0", Some(12)),
            ("1.5", None),
            ("-1", None),
            ("inf", None),
            ("Infinity", None),
            ("NaN", None),
            ("1_0", None),
        ] {
            assert_eq!(csv_integer(text).ok(), expected, "{text:?}");
        }
    }
}
