# Chapter 2: Bun is the package manager and script runner (D6); every service
# still runs on Node 24. Next apps run their standalone output behind a thin
# Node front server; button-worker runs workerd.
FROM oven/bun:1.3.5-slim@sha256:6111acec4c5a703f2069d6e681967c047920ff2883e7e5a5e64f4ac95ddeb27f AS bun

FROM node:24.11.1-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57 AS workspace
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app/services
COPY services/package.json services/bun.lock ./
COPY services/kernel/package.json ./kernel/package.json
COPY services/kernel/src/patch-kafkajs.ts ./kernel/src/patch-kafkajs.ts
COPY services/ingest/package.json ./ingest/package.json
COPY services/hierarchy/package.json ./hierarchy/package.json
COPY services/settlement/package.json ./settlement/package.json
COPY services/button/package.json ./button/package.json
COPY services/counter/package.json ./counter/package.json
COPY services/interactions/package.json ./interactions/package.json
COPY services/portal-next/package.json ./portal-next/package.json
COPY services/api-edge/package.json ./api-edge/package.json
COPY services/button-worker/package.json ./button-worker/package.json
COPY services/design-system/package.json ./design-system/package.json

# Plain Node services: production dependencies of their workspaces only, so
# Next/React/SWC stay out of those images. The root postinstall (kafkajs Node
# 24 timer patch) is not part of a filtered install; run and check it here.
FROM workspace AS dependencies
RUN bun install --frozen-lockfile --production \
      --filter @acme/kernel --filter @acme/ingest --filter @acme/hierarchy --filter @acme/settlement \
      --filter @acme/button --filter @acme/counter --filter @acme/interactions \
 && node kernel/src/patch-kafkajs.ts \
 && grep -q 'Math.max(0, this.throttledUntil - Date.now())' node_modules/kafkajs/src/network/requestQueue/index.js \
 && test ! -e node_modules/next

# Full install (dev dependencies included: next build type-checks) and builds.
FROM workspace AS build
ENV NEXT_TELEMETRY_DISABLED=1
RUN bun install --frozen-lockfile
COPY services /app/services
RUN bun run --cwd portal-next build \
 && bun run --cwd api-edge build \
 && bun run --cwd button-worker build

FROM node:24.11.1-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57 AS runtime
ARG SERVICE
ENV NODE_ENV=production
ENV NODE_OPTIONS=--max-old-space-size=160
WORKDIR /app/services/${SERVICE}
COPY --from=dependencies /app/services/node_modules /app/services/node_modules
COPY services /app/services
USER node
EXPOSE 8080 8081
CMD ["node", "src/main.ts"]

FROM runtime AS ingest
COPY baseline/data /app/data
COPY golden/data.sha256 /app/data/data.sha256

FROM runtime AS service

# Next's standalone tree (server.js is unused) plus the front server source,
# the kernel, and kafkajs for portal-next's event publisher.
FROM node:24.11.1-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57 AS next-app
ARG APP
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_OPTIONS=--max-old-space-size=192
WORKDIR /app/services/${APP}
COPY --from=build /app/services/${APP}/.next/standalone /app/services
# Standalone output leaves out the client assets; portal-next serves exactly
# these files (README C-15). api-edge has some too and never serves them.
COPY --from=build /app/services/${APP}/.next/static /app/services/${APP}/.next/static
COPY --from=dependencies /app/services/node_modules/kafkajs /app/services/node_modules/kafkajs
# Node strips types only outside node_modules, so the traced copy of the
# kernel that standalone places in node_modules is replaced by a workspace link.
COPY services/kernel /app/services/kernel
RUN rm -rf /app/services/node_modules/@acme/kernel \
 && mkdir -p /app/services/node_modules/@acme \
 && ln -s ../../kernel /app/services/node_modules/@acme/kernel
COPY services/${APP}/src /app/services/${APP}/src
USER node
EXPOSE 8080 8081
CMD ["node", "src/server.ts"]

# T1: workerd exits at start on a slim image without a CA bundle. The CA
# bundle and its openssl/libssl3 dependencies are pinned to the bookworm-security
# versions current on 2026-12-04; Debian drops superseded security versions,
# so a later build fails here instead of silently taking a newer bundle.
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS button-worker
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 openssl=3.0.22-1~deb12u2 libssl3=3.0.22-1~deb12u2 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 1000 --home-dir /app worker
# The workerd binary comes from the Bun lockfile (button-worker devDependency,
# integrity-checked by the frozen install in the build stage).
COPY --from=build /app/services/node_modules/@cloudflare/workerd-linux-arm64/bin/workerd /usr/local/bin/workerd
WORKDIR /app/button-worker
COPY --from=build /app/services/button-worker/dist ./dist
COPY services/button-worker/config.capnp ./config.capnp
USER worker
EXPOSE 8080 8081
CMD ["workerd", "serve", "config.capnp"]
