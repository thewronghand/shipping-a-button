//! The portal's three screens, addressed by the paths the web portal serves
//! (and Chapter 0's baseline/out holds), so a desktop screen and a web page
//! are compared by the same name.

/// A screen of the dashboard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Route {
    /// `/` or `/index.html`: the merchant list.
    Index,
    /// `/m/M001/` or `/m/M001/index.html`: a merchant, which refreshes to its
    /// latest period as the web page does.
    Merchant { merchant: String },
    /// `/m/M001/2026-07.html`: a merchant's period.
    Period { merchant: String, period: String },
}

fn is_merchant_id(text: &str) -> bool {
    text.len() == 4 && text.starts_with('M') && text[1..].bytes().all(|b| b.is_ascii_digit())
}

fn is_period(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 7
        && bytes[4] == b'-'
        && bytes[..4].iter().all(u8::is_ascii_digit)
        && bytes[5..].iter().all(u8::is_ascii_digit)
}

impl Route {
    /// The screen at a web portal path, or `None` for any other path.
    pub fn parse(path: &str) -> Option<Route> {
        if path == "/" || path == "/index.html" {
            return Some(Route::Index);
        }
        let rest = path.strip_prefix("/m/")?;
        let (merchant, page) = rest.split_once('/')?;
        if !is_merchant_id(merchant) {
            return None;
        }
        let merchant = merchant.to_owned();
        if page.is_empty() || page == "index.html" {
            return Some(Route::Merchant { merchant });
        }
        let period = page.strip_suffix(".html")?;
        is_period(period).then(|| Route::Period {
            merchant,
            period: period.to_owned(),
        })
    }

    /// The web portal path of this screen.
    pub fn path(&self) -> String {
        match self {
            Route::Index => "/".to_owned(),
            Route::Merchant { merchant } => format!("/m/{merchant}/"),
            Route::Period { merchant, period } => format!("/m/{merchant}/{period}.html"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn period(merchant: &str, period: &str) -> Route {
        Route::Period {
            merchant: merchant.to_owned(),
            period: period.to_owned(),
        }
    }

    #[test]
    fn parses_the_portal_paths() {
        assert_eq!(Route::parse("/"), Some(Route::Index));
        assert_eq!(Route::parse("/index.html"), Some(Route::Index));
        let merchant = Route::Merchant {
            merchant: "M001".to_owned(),
        };
        assert_eq!(Route::parse("/m/M001/"), Some(merchant.clone()));
        assert_eq!(Route::parse("/m/M001/index.html"), Some(merchant));
        assert_eq!(Route::parse("/m/M018/2026-09.html"), Some(period("M018", "2026-09")));
    }

    #[test]
    fn refuses_other_paths() {
        for path in [
            "", "/m", "/m/", "/m/M001", "/m/m001/", "/m/M01/", "/m/M0001/",
            "/m/M001/2026-07", "/m/M001/2026-7.html", "/m/M001/2026-07.csv",
            "/m/M001/x/2026-07.html", "/api/periods.json",
        ] {
            assert_eq!(Route::parse(path), None, "{path}");
        }
    }

    #[test]
    fn path_round_trips() {
        for route in [
            Route::Index,
            Route::Merchant {
                merchant: "M002".to_owned(),
            },
            period("M003", "2026-08"),
        ] {
            assert_eq!(Route::parse(&route.path()), Some(route));
        }
    }
}
