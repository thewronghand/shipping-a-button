//! Port of `services/kernel/src/json.ts`. Money is i64 here, so a money
//! token is an exact JSON integer that fits it; serde_json reads such a token
//! as an integer, never through f64, and writes it back unquoted.

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use crate::error::{Error, Result};

const MONEY_FIELDS: [&str; 3] = ["amount", "fee", "payout"];

/// `parseJson`: any `amount`, `fee` or `payout` member, at any depth, must be
/// a JSON integer token (`1.0`, `1e3`, `"1"` and `null` are refused). Unlike
/// Node, `-0` is refused too: serde_json reads it as a double.
pub fn parse_json(text: &str) -> Result<Value> {
    let value: Value =
        serde_json::from_str(text).map_err(|error| Error::new(format!("Invalid JSON: {error}")))?;
    check_money(&value)?;
    Ok(value)
}

/// `parseJson` into a typed value.
pub fn parse_json_as<T: DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_value(parse_json(text)?)
        .map_err(|error| Error::new(format!("Unexpected JSON: {error}")))
}

fn check_money(value: &Value) -> Result<()> {
    match value {
        Value::Array(items) => items.iter().try_for_each(check_money),
        Value::Object(members) => members.iter().try_for_each(|(key, member)| {
            check_money(member)?;
            if !MONEY_FIELDS.contains(&key.as_str()) {
                return Ok(());
            }
            match member.as_number() {
                Some(number) if number.is_i64() => Ok(()),
                Some(number) if number.is_u64() => {
                    Err(Error::new(format!("Money exceeds the i64 range for {key}")))
                }
                _ => Err(Error::new(format!("Expected a JSON integer for {key}"))),
            }
        }),
        _ => Ok(()),
    }
}

/// `stringifyJson`: `JSON.stringify` of the same value. Struct fields
/// serialise in declaration order, which the types keep equal to the
/// TypeScript objects' key order; serde_json escapes strings as
/// `JSON.stringify` does (`\b \t \n \f \r`, other controls as lowercase
/// `\u00xx`, nothing else).
pub fn stringify<T: Serialize + ?Sized>(value: &T) -> String {
    serde_json::to_string(value).expect("kernel values serialise to JSON")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // json.test.ts "BigInt JSON uses exact unquoted integer tokens and
    // preserves number/string types elsewhere".
    #[test]
    fn money_uses_exact_unquoted_integer_tokens() {
        let value = json!({"amount": 9_007_199_254_740_993_i64, "fee": 1, "payout": 9_007_199_254_740_992_i64, "transactions": 2, "text": "9007199254740993", "nested": [{"amount": 0}]});
        let expected = r#"{"amount":9007199254740993,"fee":1,"payout":9007199254740992,"transactions":2,"text":"9007199254740993","nested":[{"amount":0}]}"#;
        #[derive(Serialize)]
        struct Nested {
            amount: i64,
        }
        #[derive(Serialize)]
        struct Wire {
            amount: i64,
            fee: i64,
            payout: i64,
            transactions: u64,
            text: &'static str,
            nested: Vec<Nested>,
        }
        let wire = Wire {
            amount: 9_007_199_254_740_993,
            fee: 1,
            payout: 9_007_199_254_740_992,
            transactions: 2,
            text: "9007199254740993",
            nested: vec![Nested { amount: 0 }],
        };
        assert_eq!(stringify(&wire), expected);
        assert_eq!(parse_json(expected).unwrap(), value);
        for token in [r#""1""#, "1.5", "null", "1e3", "true", "{}"] {
            let error = parse_json(&format!(r#"{{"amount":{token}}}"#)).unwrap_err();
            assert!(error.message().contains("integer"), "{token}: {error}");
        }
        // Node reads `-0` as the integer 0n; serde_json reads it as a double,
        // as it does `-0.0`, so the one token is refused here.
        assert!(parse_json(r#"{"x":[{"fee":-0}]}"#).is_err());
        assert!(parse_json(r#"{"payout":9223372036854775808}"#).is_err());
    }

    #[test]
    fn strings_escape_as_json_stringify_does() {
        // JSON.stringify("\u0000\u0001\b\t\n\u000b\f\r\u001f\u007f\"\\/ 한")
        let expected = "\"\\u0000\\u0001\\b\\t\\n\\u000b\\f\\r\\u001f\u{7f}\\\"\\\\/\u{2028}한\"";
        assert_eq!(
            stringify("\u{0}\u{1}\u{8}\t\n\u{b}\u{c}\r\u{1f}\u{7f}\"\\/\u{2028}한"),
            expected
        );
    }
}
