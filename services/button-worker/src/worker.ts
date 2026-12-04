import { handle } from "./handler.ts";

// workerd treats every named export of the main module as an entrypoint, so
// this module exports only the handler object; the logic lives in handler.ts.
export default { fetch: handle };
