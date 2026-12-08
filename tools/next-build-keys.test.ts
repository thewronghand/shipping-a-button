// The Next apps' pinned keys (Chapter 4, S-05; review r1 major 3) are this
// machine's: what next build wrote equals tools/next-build-keys.ts's output,
// and it is not the plain digest derivation anyone with the repository could
// compute. The BUILD_ID stays a public function of the inputs digest.
// Skips an app with no Bazel build (a working copy's `bun run test`).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const publicDerivation = (purpose: string, digest: string): Buffer => createHash("sha256").update(`${purpose}:${digest}`).digest();

for (const app of ["portal-next", "api-edge"]) {
  const file = (path: string): URL => new URL(`../services/${app}/${path}`, import.meta.url);
  test(`${app}: next build carries this machine's keys`, { skip: !existsSync(file("next-build-keys.json")) && "no Bazel next build" }, () => {
    const digest = readFileSync(file("next-build-inputs.sha256"), "utf8").trim();
    assert.match(digest, /^[0-9a-f]{64}$/);
    const keys = JSON.parse(readFileSync(file("next-build-keys.json"), "utf8")) as Record<string, string>;
    const preview = (JSON.parse(readFileSync(file(".next/prerender-manifest.json"), "utf8")) as { preview: Record<string, string> }).preview;
    const actions = JSON.parse(readFileSync(file(".next/server/server-reference-manifest.json"), "utf8")) as { encryptionKey: string };

    assert.deepEqual(preview, {
      previewModeId: keys.previewModeId,
      previewModeSigningKey: keys.previewModeSigningKey,
      previewModeEncryptionKey: keys.previewModeEncryptionKey,
    });
    assert.equal(actions.encryptionKey, keys.serverActionsKey);

    assert.notEqual(preview.previewModeId, publicDerivation("preview-id", digest).subarray(0, 16).toString("hex"));
    assert.notEqual(preview.previewModeSigningKey, publicDerivation("preview-signing", digest).toString("hex"));
    assert.notEqual(preview.previewModeEncryptionKey, publicDerivation("preview-encryption", digest).toString("hex"));
    assert.notEqual(actions.encryptionKey, publicDerivation("server-actions", digest).toString("base64"));

    assert.equal(readFileSync(file(".next/BUILD_ID"), "utf8"), publicDerivation("build-id", digest).toString("base64url").slice(0, 21));
  });
}
