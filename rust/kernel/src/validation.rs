//! Port of `services/kernel/src/validation.ts`.

use serde_json::{Map, Value};

use crate::error::{Error, Result};

/// `Number.MAX_SAFE_INTEGER`: the TypeScript kernel's integers (counts, basis
/// points) must be safe integers, so the Rust port keeps the same bound.
pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// JavaScript's WhiteSpace and LineTerminator characters, which `trim()`
/// and `Number()` strip. Unicode's White_Space differs: it has U+0085 (NEL),
/// which JavaScript keeps, and lacks U+FEFF, which JavaScript strips.
pub fn is_js_whitespace(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

/// `String.prototype.trim()`.
pub fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

pub fn object(value: &Value) -> Result<&Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| Error::new("Expected an object"))
}

/// `string(value)`; a missing field is `undefined` in TypeScript and fails alike.
pub fn string(value: Option<&Value>) -> Result<&str> {
    value
        .and_then(Value::as_str)
        .ok_or_else(|| Error::new("Expected a string"))
}

pub fn integer(value: u64) -> Result<u64> {
    if value > MAX_SAFE_INTEGER {
        return Err(Error::new("Expected a nonnegative safe integer"));
    }
    Ok(value)
}

/// `integer(value)` for a decoded JSON value. JavaScript parses every JSON
/// number as a double, so `150.0` and `1.5e2` are the integer 150 there too.
pub fn integer_value(value: Option<&Value>) -> Result<u64> {
    let invalid = || Error::new("Expected a nonnegative safe integer");
    let number = value.and_then(Value::as_number).ok_or_else(invalid)?;
    if let Some(unsigned) = number.as_u64() {
        return integer(unsigned);
    }
    if number.as_i64() == Some(0) {
        return Ok(0);
    }
    match number.as_f64() {
        Some(float) if float.fract() == 0.0 && (0.0..=MAX_SAFE_INTEGER as f64).contains(&float) => {
            Ok(float as u64)
        }
        _ => Err(invalid()),
    }
}

/// Money is i64 minor units (planning, 2026-10-22: the Rust model of the
/// TypeScript BigInt). Nonnegative, as `money(value)` requires.
pub fn money(value: i64) -> Result<i64> {
    if value < 0 {
        return Err(Error::new("Expected nonnegative BigInt money"));
    }
    Ok(value)
}

/// `parseMoney`: `^(?:0|[1-9]\d*)$`. Beyond the i64 range is an error here,
/// where BigInt would carry on.
pub fn parse_money(text: &str) -> Result<i64> {
    let digits = !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    if !digits || (text.len() > 1 && text.starts_with('0')) {
        return Err(Error::new("Expected integer minor units"));
    }
    text.parse::<i64>()
        .map_err(|_| Error::new("Money exceeds the i64 range"))
}

/// An identifier pattern: alternatives in which `#` is an ASCII digit (`\d`
/// without the `u` flag) and any other character stands for itself, matched
/// against the whole string as the TypeScript `^…$` patterns are.
pub type Pattern = &'static [&'static str];

pub const DISTRIBUTOR: Pattern = &["D##"];
pub const AGENCY: Pattern = &["A##"];
pub const MERCHANT: Pattern = &["M###"];
pub const PARENT: Pattern = &["D##", "A##"];
pub const CHILD: Pattern = &["A##", "M###"];
pub const TRANSACTION: Pattern = &["T#######"];
pub const DATE: Pattern = &["####-##-##"];
pub const TIME: Pattern = &["##:##:##"];
pub const PERIOD: Pattern = &["####-##"];

pub fn matches(text: &str, pattern: Pattern) -> bool {
    pattern.iter().any(|template| {
        template.len() == text.len()
            && template.bytes().zip(text.bytes()).all(|(t, c)| {
                if t == b'#' {
                    c.is_ascii_digit()
                } else {
                    t == c
                }
            })
    })
}

pub fn identifier<'a>(value: Option<&'a Value>, pattern: Pattern) -> Result<&'a str> {
    let result = string(value)?;
    if !matches(result, pattern) {
        return Err(Error::new(format!("Invalid identifier: {result}")));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trim_strips_javascript_whitespace_only() {
        // `"\u0085x\u0085".trim()` keeps NEL; `"\ufeff x\u2028".trim()` is "x".
        assert_eq!(js_trim("\u{85}x\u{85}"), "\u{85}x\u{85}");
        assert_eq!(js_trim("\u{feff} x\u{2028}\u{3000}"), "x");
        assert!(
            !is_js_whitespace('\u{85}')
                && is_js_whitespace('\u{feff}')
                && is_js_whitespace('\u{a0}')
        );
    }

    #[test]
    fn patterns_match_whole_ascii_strings() {
        assert!(matches("M001", MERCHANT));
        assert!(!matches("M001\n", MERCHANT));
        assert!(!matches("m001", MERCHANT));
        assert!(!matches("M٠٠١", MERCHANT));
        assert!(matches("A01", CHILD) && matches("M001", CHILD) && !matches("D01", CHILD));
        assert_eq!(
            identifier(Some(&json!("X1")), MERCHANT)
                .unwrap_err()
                .message(),
            "Invalid identifier: X1"
        );
    }

    #[test]
    fn integers_follow_javascript_numbers() {
        for (text, expected) in [
            ("150", Some(150)),
            ("150.0", Some(150)),
            ("1.5e2", Some(150)),
            ("-0", Some(0)),
            ("1.5", None),
            ("-1", None),
            ("9007199254740992", None),
            ("\"1\"", None),
        ] {
            let value: Value = serde_json::from_str(text).unwrap();
            assert_eq!(integer_value(Some(&value)).ok(), expected, "{text}");
        }
        assert!(integer_value(None).is_err());
    }

    #[test]
    fn money_text_is_canonical_minor_units() {
        assert_eq!(parse_money("0").unwrap(), 0);
        assert_eq!(
            parse_money("9007199254740993").unwrap(),
            9_007_199_254_740_993
        );
        for text in [
            "-1",
            "1.5",
            "1e3",
            "",
            "01",
            "+1",
            " 1",
            "9223372036854775808",
        ] {
            assert!(parse_money(text).is_err(), "{text}");
        }
    }
}
