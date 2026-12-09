//! Number formatting as the web portal writes it, and the fee rate, which the
//! desktop client has to derive.
//!
//! The desktop is the first consumer of the public FR-5 JSON API that is not
//! a test (D6), and that API does not carry the merchant's fee rate: the
//! period page's crumb shows it ("fee rate 3.30%"), but portal-next reads it
//! from hierarchy inside the cluster (`fee_bp`), and `/api/merchants.json`
//! has names and identifiers only. So the client derives the rate from the
//! period's public summary and shows it only when the summary admits exactly
//! one rate (`fee_rate_bp`).

/// The kernel's `commify` (services/kernel presentation.ts): a comma before
/// every group of three digits that ends the number, `-` left alone.
pub fn commify(value: impl std::fmt::Display) -> String {
    let text = value.to_string();
    let (sign, digits) = match text.strip_prefix('-') {
        Some(digits) => ("-", digits),
        None => ("", text.as_str()),
    };
    let mut out = String::from(sign);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// The kernel's `percent`: basis points as a percentage with two decimals
/// (330 -> "3.30").
pub fn percent(bp: u64) -> String {
    format!("{}.{:02}", bp / 100, bp % 100)
}

/// Why no single fee rate follows from a summary.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FeeRateError {
    /// No amount, so the fee says nothing about the rate.
    NoAmount,
    /// The summary is not one Chapter 0's fee rule can produce: negative
    /// figures, or no integer rate fits.
    NoRate,
    /// More than one integer rate fits the summary.
    Ambiguous { low: i128, high: i128 },
}

impl std::fmt::Display for FeeRateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FeeRateError::NoAmount => write!(f, "no amount in this period"),
            FeeRateError::NoRate => write!(f, "no fee rate fits this period's figures"),
            FeeRateError::Ambiguous { low, high } => {
                write!(f, "rates from {low} to {high} bp all fit this period's figures")
            }
        }
    }
}

/// The merchant's fee rate in basis points, from a period's public summary:
/// `amount` A, `fee` F and `transactions` N.
///
/// Chapter 0's fee is a sum of per-transaction floors (baseline/button.pl:
/// `floor(amount * fee_bp / 10000)` per transaction). With integer amounts a
/// floor loses at most 9999/10000 of a won, so each transaction's fee f
/// satisfies `a*bp - 9999 <= 10000*f <= a*bp`, and summed over the N
/// transactions `10000*F <= A*bp <= 10000*F + 9999*N`, that is `bp` lies in
/// `[10000*F/A, (10000*F + 9999*N)/A]`. That interval is computed in exact
/// integer arithmetic, and the rate is returned only when exactly one integer
/// lies in it: then it is the only rate the figures allow, not a nearest
/// guess.
pub fn fee_rate_bp(amount: i64, fee: i64, transactions: u64) -> Result<u64, FeeRateError> {
    if amount == 0 {
        return Err(FeeRateError::NoAmount);
    }
    if amount < 0 || fee < 0 {
        return Err(FeeRateError::NoRate);
    }
    let a = i128::from(amount);
    let f = i128::from(fee);
    let n = i128::from(transactions);
    // Smallest bp with A*bp >= 10000*F.
    let low = ceil_div(f * 10_000, a);
    // Largest bp with A*bp <= 10000*F + 9999*N.
    let high = (f * 10_000 + n * 9_999) / a;
    match high - low {
        0 => u64::try_from(low).map_err(|_| FeeRateError::NoRate),
        count if count < 0 => Err(FeeRateError::NoRate),
        _ => Err(FeeRateError::Ambiguous { low, high }),
    }
}

/// `ceil(numerator / denominator)` for a non-negative numerator and a
/// positive denominator.
fn ceil_div(numerator: i128, denominator: i128) -> i128 {
    (numerator + denominator - 1) / denominator
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commify_groups_digits_as_the_kernel_does() {
        assert_eq!(commify(0), "0");
        assert_eq!(commify(999), "999");
        assert_eq!(commify(1000), "1,000");
        assert_eq!(commify(572_706_700), "572,706,700");
        assert_eq!(commify(-1_234_567), "-1,234,567");
        assert_eq!(commify(i64::MIN), "-9,223,372,036,854,775,808");
    }

    #[test]
    fn percent_writes_two_decimals() {
        assert_eq!(percent(330), "3.30");
        assert_eq!(percent(275), "2.75");
        assert_eq!(percent(205), "2.05");
        assert_eq!(percent(150), "1.50");
        assert_eq!(percent(5), "0.05");
    }

    // golden/summary.tsv and each merchant's rate as Chapter 0's pages show
    // it (baseline/out/m/<mid>/<period>.html), for all 54 screens.
    const SUMMARY: &str = include_str!("../../../golden/summary.tsv");
    const RATES: [(&str, u64); 18] = [
        ("M001", 330),
        ("M002", 275),
        ("M003", 240),
        ("M004", 200),
        ("M005", 330),
        ("M006", 210),
        ("M007", 340),
        ("M008", 285),
        ("M009", 310),
        ("M010", 305),
        ("M011", 180),
        ("M012", 250),
        ("M013", 295),
        ("M014", 205),
        ("M015", 265),
        ("M016", 220),
        ("M017", 255),
        ("M018", 310),
    ];

    #[test]
    fn the_54_screens_each_admit_exactly_their_merchants_rate() {
        let mut screens = 0;
        for line in SUMMARY.lines().skip(1) {
            let fields: Vec<&str> = line.split('\t').collect();
            let [mid, _period, transactions, amount, fee, _payout] = fields[..] else {
                panic!("malformed summary line {line}");
            };
            let expected = RATES.iter().find(|(m, _)| *m == mid).expect("rate").1;
            let derived = fee_rate_bp(
                amount.parse().unwrap(),
                fee.parse().unwrap(),
                transactions.parse().unwrap(),
            );
            assert_eq!(derived, Ok(expected), "{line}");
            screens += 1;
        }
        assert_eq!(screens, 54);
    }

    #[test]
    fn no_amount_gives_no_rate() {
        assert_eq!(fee_rate_bp(0, 0, 0), Err(FeeRateError::NoAmount));
        assert_eq!(fee_rate_bp(0, 0, 3), Err(FeeRateError::NoAmount));
    }

    #[test]
    fn an_interval_holding_two_integers_gives_no_rate() {
        // A = 10,000 and N = 2 widen the interval to [100, 101.9998]: 100 and
        // 101 both fit F = 100.
        assert_eq!(
            fee_rate_bp(10_000, 100, 2),
            Err(FeeRateError::Ambiguous { low: 100, high: 101 })
        );
    }

    #[test]
    fn a_rate_one_floor_per_transaction_cannot_reach_is_ruled_out() {
        // Two transactions of 18,429 won in all and 608 won of fees: 330 bp
        // fits (e.g. 9,214 + 9,215 -> 304 + 304), and 331 bp would need
        // 331 * 18,429 = 6,099,999 = 10000 * 608 + 19,999, a loss of 19,999
        // over two floors that lose at most 9,999 each. Bounding the loss by
        // a whole won per transaction (< 20,000) would let 331 in.
        assert_eq!(fee_rate_bp(18_429, 608, 2), Ok(330));
    }

    #[test]
    fn an_interval_holding_no_integer_gives_no_rate() {
        // [10000*F/A, (10000*F + 9999*N)/A] = [3.3333.., 3.6666..] for
        // A = 30,000, F = 10, N = 1: no integer.
        assert_eq!(fee_rate_bp(30_000, 10, 1), Err(FeeRateError::NoRate));
        assert_eq!(fee_rate_bp(10_000, -1, 1), Err(FeeRateError::NoRate));
    }

    #[test]
    fn the_bounds_are_exact_at_their_edges() {
        // One transaction of 10,000 at 330 bp: fee exactly 330, so the
        // interval is [330, 330.9999]: 330 is its lower edge (included), and
        // 331 lies just past its upper one.
        assert_eq!(fee_rate_bp(10_000, 330, 1), Ok(330));
        // Extreme figures stay exact in i128: one transaction of i64::MAX.
        let fee = i64::try_from(i128::from(i64::MAX) * 330 / 10_000).unwrap();
        assert_eq!(fee_rate_bp(i64::MAX, fee, 1), Ok(330));
    }
}
