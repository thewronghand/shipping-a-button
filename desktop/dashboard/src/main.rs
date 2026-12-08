//! Chapter 5 (S-06, D6): the Acme Payments dashboard as a desktop client,
//! drawn by Dioxus Native (Blitz: Stylo, Taffy, Vello on wgpu) on macOS arm64.
//! It reads the public FR-5 JSON API at the portal's ingress (api.rs), and
//! its download button opens a save dialog before it requests the statement
//! (save.rs).
//!
//! Usage:
//!   dashboard [PATH]                  a window at PATH (default `/`)
//!   dashboard --dump-html PATH        the screen at PATH as HTML, no window
//!   dashboard --dump-html PATH --press
//!                                     the same after pressing its button
//!                                     (needs ACME_DESKTOP_SAVE_PATH)
//! PATH is a web portal path: `/`, `/m/M001/` or `/m/M001/2026-07.html`.
//! Environment: ACME_DESKTOP_BASE_URL (default http://127.0.0.1:8098),
//! ACME_DESKTOP_SAVE_PATH (the test seam, save.rs; read by `--press` only:
//! the window always opens the save dialog).

mod api;
mod app;
mod figures;
mod headless;
mod html;
mod route;
mod save;

use std::process::ExitCode;

use dioxus_native::{Config, LogicalSize, WindowAttributes};

use crate::api::Api;
use crate::app::{App, AppProps, Probe};
use crate::route::Route;
use crate::save::Seam;

const USAGE: &str = "usage: dashboard [PATH] | dashboard --dump-html PATH [--press]
PATH: /, /m/M001/ or /m/M001/2026-07.html
environment: ACME_DESKTOP_BASE_URL (default http://127.0.0.1:8098), ACME_DESKTOP_SAVE_PATH (with --press only, the test seam: an absolute path, or empty to cancel)";

#[derive(Debug, PartialEq, Eq)]
enum Mode {
    Help,
    Window(Route),
    Dump { route: Route, press: bool },
}

fn route(path: &str) -> Result<Route, String> {
    Route::parse(path).ok_or_else(|| format!("not a portal screen: {path}"))
}

fn parse(args: &[String]) -> Result<Mode, String> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        [] => Ok(Mode::Window(Route::Index)),
        ["--help"] | ["-h"] => Ok(Mode::Help),
        ["--dump-html", path] => Ok(Mode::Dump { route: route(path)?, press: false }),
        ["--dump-html", path, "--press"] => Ok(Mode::Dump { route: route(path)?, press: true }),
        [path] if !path.starts_with('-') => Ok(Mode::Window(route(path)?)),
        _ => Err(format!("unexpected arguments: {}", args.join(" "))),
    }
}

/// The window's app: it saves through the real dialog, and nothing in the
/// environment replaces it (the seam is the headless `--press` mode's only).
fn window_props(start: Route, api: Api) -> AppProps {
    AppProps {
        start,
        api,
        probe: Probe::default(),
        follow_refresh: true,
        seam: Seam::Dialog,
    }
}

/// The window. Without dioxus-native's `net` feature nothing starts a tokio
/// runtime, and reqwest needs one: it is entered here, on the main thread,
/// where Dioxus Native runs the app's tasks.
fn window(start: Route) -> ExitCode {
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
    let attributes = WindowAttributes::default()
        .with_title("Acme Payments — Merchant Portal")
        .with_inner_size(LogicalSize::new(1000.0, 900.0));
    dioxus_native::launch_cfg_with_props(
        App,
        window_props(start, api),
        Vec::new(),
        vec![Box::new(Config::new().with_window_attributes(attributes))],
    );
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match parse(&args) {
        Ok(Mode::Help) => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Ok(Mode::Window(start)) => window(start),
        Ok(Mode::Dump { route, press }) => headless::run(route, press),
        Err(error) => {
            eprintln!("dashboard: {error}\n{USAGE}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| (*arg).to_owned()).collect()
    }

    #[test]
    fn parses_the_modes() {
        assert_eq!(parse(&args(&[])), Ok(Mode::Window(Route::Index)));
        assert_eq!(
            parse(&args(&["/m/M001/2026-07.html"])),
            Ok(Mode::Window(Route::parse("/m/M001/2026-07.html").unwrap()))
        );
        assert_eq!(
            parse(&args(&["--dump-html", "/"])),
            Ok(Mode::Dump { route: Route::Index, press: false })
        );
        assert_eq!(
            parse(&args(&["--dump-html", "/", "--press"])),
            Ok(Mode::Dump { route: Route::Index, press: true })
        );
        assert!(parse(&args(&["--press", "--dump-html", "/"])).is_err());
        assert!(parse(&args(&["/nope"])).is_err());
        assert!(parse(&args(&["--dump-html"])).is_err());
    }

    #[test]
    fn the_window_opens_the_dialog_whatever_the_seam_variable_holds() {
        let api = Api::new("http://127.0.0.1:9").unwrap();
        // A leftover path or an empty value in the shell (`bazel run` passes
        // the shell's environment through) must not reach the window.
        let _env = crate::save::SEAM_ENV_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        for value in ["/tmp/acme-leftover.csv", ""] {
            std::env::set_var(crate::save::SAVE_PATH_ENV, value);
            assert_eq!(window_props(Route::Index, api.clone()).seam, Seam::Dialog, "{value:?}");
        }
        std::env::remove_var(crate::save::SAVE_PATH_ENV);
    }
}
