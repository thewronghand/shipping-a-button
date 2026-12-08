import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const services = fileURLToPath(new URL("..", import.meta.url));

// Every option here closes a gap the T1 spike measured between Next 16.5.0
// defaults and the Chapter 0 contract (see docs/architecture/chapter-2.md).
const config: NextConfig = {
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  skipTrailingSlashRedirect: true,
  generateEtags: false,
  compress: false,
  outputFileTracingRoot: services,
  turbopack: { root: services },
  // Under Bazel, tools/next-build-pins.ts sets a BUILD_ID derived from the
  // build's inputs (S-05 deterministic build); elsewhere Next draws one.
  generateBuildId: () => process.env.ACME_NEXT_BUILD_ID ?? null,
};

export default config;
