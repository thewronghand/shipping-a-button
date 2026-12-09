//! The wasm-bindgen command line tool that writes the glue must be exactly the
//! wasm-bindgen crate version the Worker links: the tool refuses a module of
//! another schema version, and the two are pinned in two lockfiles
//! (Cargo.lock, wasm-bindgen-cli/Cargo.lock; MODULE.bazel says why).

/// The locked version of `name` in a Cargo.lock.
fn locked(lockfile: &str, name: &str) -> String {
    let text = std::fs::read_to_string(lockfile).unwrap_or_else(|error| panic!("{lockfile}: {error}"));
    let entry = format!("[[package]]\nname = \"{name}\"\nversion = \"");
    let start = text.find(&entry).unwrap_or_else(|| panic!("{name} is not in {lockfile}")) + entry.len();
    assert!(text[start..].find(&entry).is_none(), "{name} is locked twice in {lockfile}");
    text[start..start + text[start..].find('"').expect("a closing quote")].to_owned()
}

#[test]
fn the_glue_tool_is_the_linked_wasm_bindgen_version() {
    let worker = std::env::var("WORKER_LOCK").expect("WORKER_LOCK");
    let cli = std::env::var("CLI_LOCK").expect("CLI_LOCK");
    let crate_version = locked(&worker, "wasm-bindgen");
    assert_eq!(locked(&cli, "wasm-bindgen-cli"), crate_version);
    assert_eq!(locked(&cli, "wasm-bindgen-cli-support"), crate_version);
}
