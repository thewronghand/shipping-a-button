//! The Blitz document as HTML, for the headless dump (D6 check ①).
//!
//! blitz-dom's own `outer_html` is a debugging aid and parity cannot read it
//! (Chapter 5 T1): it keeps the two attributes dioxus-native-dom's
//! `MutationWriter::create_event_listener` sets on an element with a handler
//! (`click="<rust func>"` and `data-dioxus-id`), writes an element without
//! children as `<td />` (parity's patterns expect `<td></td>`), and does not
//! escape text. This serializer follows the HTML standard's fragment
//! serialization instead: every non-void element gets its end tag, text is
//! escaped (`& < >` and no-break space) except inside raw text elements such
//! as `<style>`, attribute values are escaped (`& "` and no-break space), and
//! the listener placeholders are left out. tools/parity.ts reads the result
//! unchanged.

use blitz_dom::{BaseDocument, NodeData};

/// The attribute dioxus-native-dom adds to find an element with handlers.
const DIOXUS_ID: &str = "data-dioxus-id";

/// The events of dioxus-html's own list (the one its `on…` listener
/// functions are generated from), each by the name dioxus-core hands the
/// renderer: without its `on` (`mounted` for `onmounted`). The list comes
/// through `with_html_event_groups!`, exported by dioxus-html but hidden from
/// its docs: if its shape changes, this stops compiling instead of missing
/// events.
macro_rules! listener_names {
    (enum Event { $(
        #[convert = $converter:ident]
        #[events = [$( $( #[$attr:meta] )* $name:ident => $raw:ident, )*]]
        $( #[raw = [$( $raw_only:ident ),* $(,)?]] )?
        $group:ident($data:ident),
    )* }) => {
        &[$($( stringify!($raw), )*)*]
    };
}

const LISTENERS: &[&str] = dioxus::html::with_html_event_groups!(listener_names);

/// Whether `name` is a listener placeholder's. dioxus-native-dom writes one
/// for every handler, of any event, named after the event (`click` for
/// `onclick`, `mounted` for `onmounted`), so this filter knows every event
/// Dioxus has, not only the ones Blitz dispatches. Told by name, not by the
/// placeholder value, so that an attribute of the page whose value happens to
/// read `<rust func>` stays.
fn is_listener(name: &str) -> bool {
    LISTENERS.contains(&name)
}

const VOID_ELEMENTS: [&str; 13] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
];
const RAW_TEXT_ELEMENTS: [&str; 7] = ["style", "script", "xmp", "iframe", "noembed", "noframes", "plaintext"];

/// The whole document: `<!DOCTYPE html>` and the root's children.
pub fn document(doc: &BaseDocument) -> String {
    let mut out = String::from("<!DOCTYPE html>");
    for &child in &doc.root_node().children {
        write_node(doc, child, false, &mut out);
    }
    out
}

fn write_node(doc: &BaseDocument, id: usize, raw_text: bool, out: &mut String) {
    let Some(node) = doc.get_node(id) else { return };
    match &node.data {
        NodeData::Document => {
            for &child in &node.children {
                write_node(doc, child, false, out);
            }
        }
        NodeData::Element(element) => {
            let name: &str = &element.name.local;
            out.push('<');
            out.push_str(name);
            for attribute in element.attrs() {
                let attribute_name: &str = &attribute.name.local;
                if attribute_name == DIOXUS_ID || is_listener(attribute_name) {
                    continue;
                }
                out.push(' ');
                out.push_str(attribute_name);
                out.push_str("=\"");
                escape(&attribute.value, true, out);
                out.push('"');
            }
            out.push('>');
            if VOID_ELEMENTS.contains(&name) {
                return;
            }
            let raw = RAW_TEXT_ELEMENTS.contains(&name);
            for &child in &node.children {
                write_node(doc, child, raw, out);
            }
            out.push_str("</");
            out.push_str(name);
            out.push('>');
        }
        NodeData::Text(text) if raw_text => out.push_str(&text.content),
        NodeData::Text(text) => escape(&text.content, false, out),
        // Blitz keeps no comment text, and anonymous blocks are layout boxes,
        // not part of the DOM.
        NodeData::Comment | NodeData::AnonymousBlock(_) => {}
    }
}

fn escape(text: &str, attribute: bool, out: &mut String) {
    for character in text.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '\u{a0}' => out.push_str("&nbsp;"),
            '"' if attribute => out.push_str("&quot;"),
            '<' if !attribute => out.push_str("&lt;"),
            '>' if !attribute => out.push_str("&gt;"),
            _ => out.push(character),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use blitz_dom::DocumentConfig;
    use dioxus::prelude::*;
    use dioxus_native::DioxusDocument;

    #[allow(non_snake_case)]
    fn Sample() -> Element {
        let text = "Tom & Jerry <b> \u{a0}\u{203a} ok";
        rsx! {
            style { "p > a {{ color: red; }}" }
            meta { http_equiv: "refresh", content: "0; url=a&b.html" }
            p { class: "crumb", "{text}" }
            p { title: "<rust func>", "a value, not a listener" }
            p { onmounted: move |_| {}, onfocus: move |_| {}, "events Blitz does not dispatch" }
            table {
                tbody {
                    tr { td {} td { class: "n", "1,000" } }
                }
            }
            a {
                class: "button",
                href: "x.csv",
                download: "say \"hi\".csv",
                onclick: move |event: MouseEvent| event.prevent_default(),
                "Go"
            }
        }
    }

    #[test]
    fn writes_what_parity_reads() {
        let mut doc = DioxusDocument::new(VirtualDom::new(Sample), DocumentConfig::default());
        doc.initial_build();
        assert_eq!(
            document(&doc),
            concat!(
                "<!DOCTYPE html><html><head></head><body><main id=\"main\">",
                "<style>p > a { color: red; }</style>",
                "<meta http-equiv=\"refresh\" content=\"0; url=a&amp;b.html\">",
                "<p class=\"crumb\">Tom &amp; Jerry &lt;b&gt; &nbsp;› ok</p>",
                "<p title=\"<rust func>\">a value, not a listener</p>",
                "<p>events Blitz does not dispatch</p>",
                "<table><tbody><tr><td></td><td class=\"n\">1,000</td></tr></tbody></table>",
                "<a class=\"button\" href=\"x.csv\" download=\"say &quot;hi&quot;.csv\">Go</a>",
                "</main></body></html>",
            )
        );
    }

    #[test]
    fn blitz_marks_the_listener_as_this_serializer_expects() {
        // If dioxus-native-dom stops writing these, the filter above is stale.
        let mut doc = DioxusDocument::new(VirtualDom::new(Sample), DocumentConfig::default());
        doc.initial_build();
        let attributes = |selector: &str| -> Vec<(String, String)> {
            let id = doc.query_selector(selector).unwrap().unwrap();
            doc.get_node(id)
                .unwrap()
                .attrs()
                .unwrap()
                .iter()
                .map(|attribute| (attribute.name.local.to_string(), attribute.value.clone()))
                .collect()
        };
        let placeholder = |name: &str| (name.to_owned(), "<rust func>".to_owned());
        let button = attributes("a.button");
        assert!(button.contains(&placeholder("click")), "{button:?}");
        assert!(button.iter().any(|(name, _)| name == DIOXUS_ID), "{button:?}");
        let other = attributes("p:not([class]):not([title])");
        assert!(other.contains(&placeholder("mounted")), "{other:?}");
        assert!(other.contains(&placeholder("focus")), "{other:?}");
        for name in ["click", "mounted", "focus"] {
            assert!(is_listener(name), "{name}");
        }
        assert!(!is_listener("title"));
    }
}
