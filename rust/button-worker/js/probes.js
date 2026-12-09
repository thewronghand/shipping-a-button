// The probe Worker's main module (config.capnp's probeWorker) on 8081: the
// Rust `probe` handler (src/lib.rs) in an instance of its own, as Chapter 2's
// probes.ts ran in a Worker of its own. Like that Worker, it exports only the
// handler object.
import wasmModule from "./index_bg.wasm";
import * as exports from "./index.js";

exports.initSync({ module: wasmModule });

export default {
  fetch(request) {
    return exports.probe(request);
  },
};
