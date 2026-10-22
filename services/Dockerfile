FROM node:24.11.1-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57 AS dependencies
WORKDIR /app/services
COPY services/package.json services/package-lock.json ./
COPY services/kernel/package.json ./kernel/package.json
COPY services/kernel/src/patch-kafkajs.ts ./kernel/src/patch-kafkajs.ts
COPY services/ingest/package.json ./ingest/package.json
COPY services/hierarchy/package.json ./hierarchy/package.json
COPY services/settlement/package.json ./settlement/package.json
COPY services/button/package.json ./button/package.json
COPY services/counter/package.json ./counter/package.json
COPY services/interactions/package.json ./interactions/package.json
COPY services/portal/package.json ./portal/package.json
RUN npm ci --omit=dev --no-audit --no-fund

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
