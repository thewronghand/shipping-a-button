import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";

// Next's client runtime (README C-15). Only the files this build wrote under
// `.next/static` are served, keyed by their exact public path; everything else
// under `/_next/` stays 404 as in Chapter 0. Bodies are read once at start.
export interface Asset { body: Buffer; type: string }
export type Assets = ReadonlyMap<string, Asset>;

// The pinned header set besides Content-Type, Content-Length and Connection.
// Build file names carry content hashes, so a path never changes its bytes.
export const assetHeaders = { "Cache-Control": "public, max-age=31536000, immutable" } as const;

const types: Readonly<Record<string, string>> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

// `staticDir` is the build's `.next/static`. A file type without a pinned
// Content-Type fails the start rather than being served with a guessed one.
export function staticAssets(staticDir: string): Assets {
  const assets = new Map<string, Asset>();
  for (const entry of readdirSync(staticDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const type = types[extname(entry.name)];
    if (type === undefined) throw new Error(`No pinned Content-Type for build asset ${file}`);
    const path = "/_next/static/" + relative(staticDir, file).split(sep).join("/");
    assets.set(path, { body: readFileSync(file), type });
  }
  if (assets.size === 0) throw new Error(`No build assets under ${staticDir}`);
  return assets;
}
