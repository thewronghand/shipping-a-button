import assert from "node:assert/strict";
import { test } from "node:test";
import { dependencies, route } from "./routes.ts";

test("each portal route gates only the downstreams it reads", () => {
  const cases: [string, string[]][] = [
    ["/", ["hierarchy"]], ["/m/M001", ["hierarchy"]],
    ["/m/M001/", ["hierarchy", "settlement"]],
    ["/api/merchants.json", ["hierarchy"]], ["/api/periods.json", ["settlement"]], ["/api/counter.json", ["counter"]],
    ["/api/m/M001/2026-07/summary.json", ["settlement"]],
    ["/m/M001/2026-07.html", ["hierarchy", "settlement", "counter"]],
  ];
  for (const [path, expected] of cases) {
    const found = route(path);
    assert.ok(found);
    assert.deepEqual(dependencies(found), expected, path);
  }
});
