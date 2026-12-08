//! `--dump-html <path> [--press]`: a screen without a window (D6 checks ①
//! and ②).
//!
//! It builds the same Blitz document the window shows, drives it until the
//! screen's data has loaded (or failed), resolves style and layout, and
//! writes the document as HTML (html.rs) to standard output. The wait is a
//! condition, not a quiet period: the app records when the screen it rendered
//! holds its data (`Probe`), and the driver polls the document until then. A
//! deadline only turns a hang into a failure; it never ends the wait with a
//! partial page.
//!
//! `--press` then clicks the button the way the window delivers a click
//! (hit test at its centre, mouse down and up through Blitz's event driver
//! into the Dioxus handler), waits until the press has ended, and dumps the
//! document again. A headless run has no window for the dialog to attach to,
//! so `--press` requires the test seam (save.rs).

use std::future::poll_fn;
use std::process::ExitCode;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use blitz_dom::{Document, DocumentConfig};
use blitz_traits::events::{BlitzMouseButtonEvent, MouseEventButton, MouseEventButtons, UiEvent};
use blitz_traits::shell::{ColorScheme, Viewport};
use dioxus::prelude::*;
use dioxus_native::DioxusDocument;

use crate::api::Api;
use crate::app::{App, AppProps, Probe};
use crate::html;
use crate::route::Route;
use crate::save::{Outcome, Seam, SAVE_PATH_ENV};

/// How long a screen's data or a press may take before the run fails.
const DEADLINE: Duration = Duration::from_secs(30);

/// Polls the document, applying the Dioxus work it has, until `done` holds
/// for it.
pub(crate) async fn run_until(
    doc: &mut DioxusDocument,
    done: impl Fn(&DioxusDocument) -> bool,
    what: &str,
) -> Result<(), String> {
    let deadline = Instant::now() + DEADLINE;
    while !done(doc) {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(|| format!("{what}: not done within {DEADLINE:?}"))?;
        let work = poll_fn(|cx| {
            if doc.poll(Some(Context::from_waker(cx.waker()))) {
                Poll::Ready(())
            } else {
                Poll::Pending
            }
        });
        tokio::time::timeout(remaining, work)
            .await
            .map_err(|_| format!("{what}: not done within {DEADLINE:?}"))?;
    }
    Ok(())
}

/// Whether a click at (x, y) lands on the node `id` or inside it.
pub(crate) fn hits(doc: &DioxusDocument, x: f32, y: f32, id: usize) -> bool {
    let mut hit = doc.hit(x, y).map(|hit| hit.node_id);
    while let Some(node_id) = hit.filter(|&node_id| node_id != id) {
        hit = doc.get_node(node_id).and_then(|node| node.parent);
    }
    hit == Some(id)
}

/// A click at (x, y): mouse down and up, as the window delivers them.
pub(crate) fn click_at(doc: &mut DioxusDocument, x: f32, y: f32) {
    let event = |buttons| BlitzMouseButtonEvent {
        x,
        y,
        button: MouseEventButton::Main,
        buttons,
        mods: keyboard_types::Modifiers::empty(),
    };
    doc.handle_ui_event(UiEvent::MouseMove(event(MouseEventButtons::None)));
    doc.handle_ui_event(UiEvent::MouseDown(event(MouseEventButtons::Primary)));
    doc.handle_ui_event(UiEvent::MouseUp(event(MouseEventButtons::None)));
}

/// Clicks the element `selector` selects at its centre, as the window does.
pub(crate) fn click(doc: &mut DioxusDocument, selector: &str) -> Result<(), String> {
    let id = doc
        .query_selector(selector)
        .map_err(|error| format!("{selector}: {error:?}"))?
        .ok_or_else(|| format!("{selector}: not on the screen"))?;
    let node = doc.get_node(id).ok_or("node")?;
    let origin = node.absolute_position(0.0, 0.0);
    let size = node.final_layout.size;
    let (x, y) = (origin.x + size.width / 2.0, origin.y + size.height / 2.0);
    // The hit test must land on the element or inside it, or the click would
    // go to something else.
    if !hits(doc, x, y, id) {
        return Err(format!("{selector}: its centre ({x}, {y}) does not hit it"));
    }
    click_at(doc, x, y);
    Ok(())
}

/// The app's document as the window builds it, without a window.
pub(crate) fn document(props: AppProps) -> DioxusDocument {
    DioxusDocument::new(
        VirtualDom::new_with_props(App, props),
        DocumentConfig {
            viewport: Some(Viewport::new(1024, 768, 1.0, ColorScheme::Light)),
            ..Default::default()
        },
    )
}

/// Dumps the screen at `route`, after a press when `press` is set. Exit 0
/// when the screen loaded (and the press saved or was cancelled), 1 when it
/// failed or did not finish in time.
pub fn run(route: Route, press: bool) -> ExitCode {
    // The seam is read here and nowhere else: only a headless press may
    // stand in for the dialog.
    let seam = if press { Seam::from_env() } else { Seam::Dialog };
    if press && seam == Seam::Dialog {
        eprintln!("dashboard: --press needs {SAVE_PATH_ENV} (a path, or empty to cancel): a headless run has no window for the dialog");
        return ExitCode::from(2);
    }
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("dashboard: tokio runtime: {error}");
            return ExitCode::FAILURE;
        }
    };
    let _entered = runtime.enter();
    let api = match Api::from_env() {
        Ok(api) => api,
        Err(error) => {
            eprintln!("dashboard: {error}");
            return ExitCode::FAILURE;
        }
    };
    let probe = Probe::default();
    let props = AppProps {
        start: route.clone(),
        api,
        probe: probe.clone(),
        follow_refresh: false,
        seam,
    };
    let mut doc = document(props);
    doc.initial_build();
    let path = route.path();
    if let Err(error) = runtime.block_on(run_until(&mut doc, |_| probe.state().screen.is_some(), &path)) {
        eprintln!("dashboard: {error}");
        return ExitCode::FAILURE;
    }
    doc.resolve(0.0);
    let mut failed = false;
    if let Some(Err(error)) = probe.state().screen {
        eprintln!("dashboard: {path}: {error}");
        failed = true;
    } else if press {
        let pressed = click(&mut doc, "a.button")
            .and_then(|()| runtime.block_on(run_until(&mut doc, |_| probe.state().press.is_some(), "press")));
        if let Err(error) = pressed {
            eprintln!("dashboard: {error}");
            return ExitCode::FAILURE;
        }
        doc.resolve(0.0);
        match probe.state().press {
            Some(Outcome::Saved { path, bytes }) => eprintln!("press: saved {bytes} bytes to {}", path.display()),
            Some(Outcome::Cancelled) => eprintln!("press: cancelled"),
            Some(Outcome::Failed(error)) => {
                eprintln!("press: failed: {error}");
                failed = true;
            }
            None => unreachable!("run_until waited for the press"),
        }
    }
    println!("{}", html::document(&doc));
    if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
