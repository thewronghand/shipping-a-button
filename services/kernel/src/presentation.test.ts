import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { beaconScript, commify, percent, style } from "./presentation.ts";

const repository = new URL("../../../", import.meta.url);

test("presentation keeps the baseline style sheet and a hover-only beacon", () => {
  // pretest builds baseline/out; the style sheet is Chapter 0's, byte for byte.
  assert.ok(readFileSync(new URL("baseline/out/index.html", repository), "utf8").includes(`<style>\n${style}</style>`));
  assert.equal(beaconScript.includes("page-viewed"), false);
  assert.equal(beaconScript.includes("period-selected"), false);
  assert.ok(beaconScript.includes("sendBeacon('/i/button-hovered'"));
  assert.equal(beaconScript.includes("button-pressed"), false);
});

test("number formatting groups BigInt digits and renders basis points as percent", () => {
  assert.equal(commify(123_456_789_012_345_678_901n), "123,456,789,012,345,678,901");
  assert.equal(commify(999), "999");
  assert.equal(percent(150), "1.50");
  assert.equal(percent(5), "0.05");
});
