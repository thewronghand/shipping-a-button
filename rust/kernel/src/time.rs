//! The dates and timestamps the TypeScript kernel takes from JavaScript's
//! `Date`, on the proleptic Gregorian calendar in UTC.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{Error, Result};
use crate::validation::{matches, DATE};

// Days since 1970-01-01 of a civil date, and back (H. Hinnant's algorithms).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

/// `Date.prototype.toISOString`'s date part: four digits, or the expanded
/// `+YYYYYY` form past year 9999.
fn iso_date(days: i64) -> String {
    let (year, month, day) = civil_from_days(days);
    if (0..=9_999).contains(&year) {
        format!("{year:04}-{month:02}-{day:02}")
    } else {
        format!("+{year:06}-{month:02}-{day:02}")
    }
}

/// `settlementDate`: `new Date(`${date}T12:00:00Z`)`, two UTC days later,
/// `.toISOString().slice(0, 10)`. As in JavaScript, a day up to 31 rolls over
/// into the next month (2026-02-30 is 2026-03-02), month 0 or 13 and day 0 or
/// 32 are invalid, and the result is cut to ten characters.
pub fn settlement_date(date: &str) -> Result<String> {
    let invalid = || Error::new("Invalid time value");
    if !matches(date, DATE) {
        return Err(invalid());
    }
    let field = |range: std::ops::Range<usize>| date[range].parse::<i64>().map_err(|_| invalid());
    let (year, month, day) = (field(0..4)?, field(5..7)?, field(8..10)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err(invalid());
    }
    let days = days_from_civil(year, month, 1) + day - 1 + 2;
    Ok(iso_date(days).chars().take(10).collect())
}

/// `new Date().toISOString()`: `YYYY-MM-DDTHH:MM:SS.mmmZ`.
pub fn iso_timestamp_now() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64);
    iso_timestamp(millis)
}

pub fn iso_timestamp(millis: i64) -> String {
    let (days, of_day) = (millis.div_euclid(86_400_000), millis.rem_euclid(86_400_000));
    format!(
        "{}T{:02}:{:02}:{:02}.{:03}Z",
        iso_date(days),
        of_day / 3_600_000,
        of_day / 60_000 % 60,
        of_day / 1_000 % 60,
        of_day % 1_000
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settlement_dates_follow_javascript_dates() {
        // Values printed by Node 24 for the same expression.
        for (date, expected) in [
            ("2026-07-30", Some("2026-08-01")),
            ("2028-02-28", Some("2028-03-01")),
            ("2024-02-28", Some("2024-03-01")),
            ("2026-02-30", Some("2026-03-04")),
            ("2026-02-31", Some("2026-03-05")),
            ("2026-04-31", Some("2026-05-03")),
            ("2000-02-30", Some("2000-03-03")),
            ("0000-01-01", Some("0000-01-03")),
            ("9999-12-31", Some("+010000-01")),
            ("2026-02-32", None),
            ("2026-13-01", None),
            ("2026-00-10", None),
            ("2026-01-00", None),
            ("2026-1-01", None),
        ] {
            assert_eq!(settlement_date(date).ok().as_deref(), expected, "{date}");
        }
    }

    #[test]
    fn timestamps_are_iso_8601_milliseconds() {
        assert_eq!(iso_timestamp(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_timestamp(1_792_540_800_123), "2026-10-21T00:00:00.123Z");
        assert_eq!(iso_timestamp_now().len(), 24);
    }
}
