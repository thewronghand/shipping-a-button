// The Next keys of one `next build` (Chapter 4, S-05; review r1 major 3), for
// each Next workspace's :next_build_keys. tools/next-build-pins.ts hands them
// to next build so that two builds of the same inputs write the same bytes.
//
// Each key is HMAC-SHA256 keyed by this machine's secret
// (tools/next_build_secret.bzl) over `<purpose>:<inputs digest>`: the same
// inputs give the same keys on this machine, new inputs give new keys, and
// without the secret no one can compute them from the public repository.
//   previewModeId, previewModeSigningKey, previewModeEncryptionKey: the
//     preview (draft mode) keys; previewModeId is the bypass cookie's value.
//   serverActionsKey: NEXT_SERVER_ACTIONS_ENCRYPTION_KEY (AES-256).
// Usage: node next-build-keys.ts <secret file> <inputs digest file> <out.json>
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [secretFile, digestFile, out] = process.argv.slice(2);
if (!secretFile || !digestFile || !out) throw new Error("Usage: next-build-keys.ts <secret file> <inputs digest file> <out.json>");

const secret = readFileSync(secretFile, "utf8").trim();
if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error(`next-build-keys: ${secretFile} is not 32 bytes in hex`);
const digest = readFileSync(digestFile, "utf8").trim();
if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`next-build-keys: bad digest in ${digestFile}`);

const key = (purpose: string): Buffer => createHmac("sha256", Buffer.from(secret, "hex")).update(`${purpose}:${digest}`).digest();

writeFileSync(out, `${JSON.stringify({
  previewModeId: key("preview-id").subarray(0, 16).toString("hex"),
  previewModeSigningKey: key("preview-signing").toString("hex"),
  previewModeEncryptionKey: key("preview-encryption").toString("hex"),
  serverActionsKey: key("server-actions").toString("base64"),
}, null, 2)}\n`);
