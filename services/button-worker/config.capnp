# workerd configuration for button-worker (`workerd serve config.capnp`).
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
  modules = [(name = "worker.js", esModule = embed "dist/worker.js")],
  compatibilityDate = "2026-12-01",
  bindings = [(name = "BUTTON", service = "button")],
  # No implicit internet egress: the only way out is the BUTTON binding.
  globalOutbound = "button",
);

const probeWorker :Workerd.Worker = (
  modules = [(name = "probes.js", esModule = embed "dist/probes.js")],
  compatibilityDate = "2026-12-01",
);
