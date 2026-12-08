# workerd configuration for button-worker (`workerd serve config.capnp`).
# Chapter 5 (S-06): both Workers are the Rust Worker's Wasm and its
# wasm-bindgen glue (index.js and the snippets the glue imports by these
# names), each started by its own main module (js/). The files sit beside
# this one in the image (BUILD.bazel's :dist).
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .statementWorker),
    (name = "probes", worker = .probeWorker),
    (name = "button", external = (address = "button.acme.svc.cluster.local:8080", http = ())),
  ],
  sockets = [
    (name = "http", address = "*:8080", http = (), service = "main"),
    (name = "probes", address = "*:8081", http = (), service = "probes"),
  ],
);

const statementWorker :Workerd.Worker = (
  modules = [
    (name = "shim.js", esModule = embed "shim.js"),
    (name = "index.js", esModule = embed "index.js"),
    (name = "index_bg.wasm", wasm = embed "index_bg.wasm"),
    (name = "snippets/worker-b9c84fa4ce09ac7e/inline0.js", esModule = embed "snippets/worker-b9c84fa4ce09ac7e/inline0.js"),
    (name = "snippets/worker-sys-3e78a6307044c773/inline0.js", esModule = embed "snippets/worker-sys-3e78a6307044c773/inline0.js"),
  ],
  compatibilityDate = "2026-12-01",
  bindings = [(name = "BUTTON", service = "button")],
  # No implicit internet egress: the only way out is the BUTTON binding.
  globalOutbound = "button",
);

const probeWorker :Workerd.Worker = (
  modules = [
    (name = "probes.js", esModule = embed "probes.js"),
    (name = "index.js", esModule = embed "index.js"),
    (name = "index_bg.wasm", wasm = embed "index_bg.wasm"),
    (name = "snippets/worker-b9c84fa4ce09ac7e/inline0.js", esModule = embed "snippets/worker-b9c84fa4ce09ac7e/inline0.js"),
    (name = "snippets/worker-sys-3e78a6307044c773/inline0.js", esModule = embed "snippets/worker-sys-3e78a6307044c773/inline0.js"),
  ],
  compatibilityDate = "2026-12-01",
);
