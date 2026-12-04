import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const services = fileURLToPath(new URL("..", import.meta.url));

// D2: a second Next app without cacheComponents, because Next 16.5.0 rejects
// a route `runtime` segment config whenever cacheComponents is enabled.
const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  skipTrailingSlashRedirect: true,
  generateEtags: false,
  compress: false,
  outputFileTracingRoot: services,
  turbopack: { root: services },
};

export default config;
