// Preload for `next build` under Bazel (Chapter 4, S-05 deterministic build),
// set through NODE_OPTIONS=--import by tools/next_app.bzl. Never in an image:
// the deployed servers do not load it.
//
// next build draws four values at random, so two builds of the same sources
// wrote different bytes. Each is pinned here, so the same inputs give the same
// output and any change to them gives new values, as a fresh build would:
//   1. BUILD_ID: next.config.ts generateBuildId returns ACME_NEXT_BUILD_ID,
//      derived from the digest of the build's inputs
//      (tools/next-build-inputs.sh). It is public: every page carries it.
//   2. The server actions encryption key: NEXT_SERVER_ACTIONS_ENCRYPTION_KEY,
//      the variable Next reads for it. Neither app has a server action.
//   3. The preview (draft mode) keys: Next has no setting for them, but reuses
//      an unexpired .next/cache/.previewinfo, which next build does not clean.
//   4. Math.random, which names the placeholders of a cacheComponents fallback
//      shell (`%%drp:<param>:<random>%%` in [mid]'s prerendered segments).
//      Replaced by a generator seeded from the inputs digest in this process
//      and in every Node process it starts (they inherit NODE_OPTIONS).
// The keys (2, 3) come from tools/next-build-keys.ts, keyed by this machine's
// secret: only this machine can compute them, so the preview ID (the draft
// mode bypass cookie) is not public. Anyone holding the image can still read
// them (prerender-manifest.json, server-reference-manifest.json), as before.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function derive(purpose: string, digest: string): Buffer {
  return createHash("sha256").update(`${purpose}:${digest}`).digest();
}

interface Keys { previewModeId: string; previewModeSigningKey: string; previewModeEncryptionKey: string; serverActionsKey: string }

let digest = process.env.ACME_NEXT_INPUTS_DIGEST;
if (digest === undefined) {
  // The `next build` process itself; the processes it starts inherit the env.
  const file = process.env.ACME_NEXT_INPUTS_FILE;
  const keysFile = process.env.ACME_NEXT_KEYS_FILE;
  if (!file || !keysFile) throw new Error("next-build-pins: ACME_NEXT_INPUTS_FILE and ACME_NEXT_KEYS_FILE must be set");
  digest = readFileSync(file, "utf8").trim();
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`next-build-pins: bad digest in ${file}`);
  const keys = JSON.parse(readFileSync(keysFile, "utf8")) as Keys;
  process.env.ACME_NEXT_INPUTS_DIGEST = digest;
  process.env.ACME_NEXT_BUILD_ID = derive("build-id", digest).toString("base64url").slice(0, 21);
  process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = keys.serverActionsKey;
  const cache = join(".next", "cache");
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, ".previewinfo"), JSON.stringify({
    previewModeId: keys.previewModeId,
    previewModeSigningKey: keys.previewModeSigningKey,
    previewModeEncryptionKey: keys.previewModeEncryptionKey,
    // Never expires, so next build reuses it instead of drawing new keys.
    expireAt: Number.MAX_SAFE_INTEGER,
  }));
}

let state = derive("math-random", digest).readUInt32BE(0);
function next32(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}
Math.random = () => ((next32() >>> 5) * 67108864 + (next32() >>> 6)) / 9007199254740992;
