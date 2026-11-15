# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24.14.0-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/index.html web/vite.config.ts web/tsconfig.json web/tsconfig.app.json web/tsconfig.node.json ./
COPY web/src ./src
COPY web/public ./public
RUN npm run build

FROM --platform=$BUILDPLATFORM node:24.14.0-bookworm-slim AS userscript
WORKDIR /userscript
COPY userscript/package.json userscript/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY userscript/tsconfig.json userscript/build.mjs ./
COPY userscript/src ./src
RUN npm run build

FROM node:24.14.0-bookworm-slim AS builder
WORKDIR /app/server
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/scripts/copy-assets.mjs ./scripts/copy-assets.mjs
COPY server/src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24.14.0-bookworm-slim
ARG APP_UID=1000
ARG APP_GID=1000
ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    PUID=1000 \
    PGID=1000 \
    CONFIG_DIR=/config \
    DATA_DIR=/data \
    WEB_DIST_DIR=/app/web \
    USERSCRIPT_PATH=/app/userscript/bili-archive.user.js
# hadolint ignore=DL3008
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg curl gosu tzdata ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && gosu nobody true \
    && groupmod -n app -g "$APP_GID" node \
    && usermod -l app -u "$APP_UID" -g app -d /config -s /usr/sbin/nologin node \
    && mkdir -p /config /data \
    && chown app:app /config /data
WORKDIR /app/server
COPY --from=builder /app/server/node_modules ./node_modules
COPY --from=builder /app/server/dist ./dist
COPY server/package.json ./package.json
COPY server/migrations ./migrations
RUN chmod 0755 dist/main.js && ln -s /app/server/dist/main.js /usr/local/bin/bili-archive
COPY --from=web /web/dist /app/web
COPY --from=userscript /userscript/dist/bili-archive.user.js /app/userscript/bili-archive.user.js
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh
VOLUME ["/config", "/data"]
EXPOSE 8686
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s --retries=3 \
    CMD ["curl", "-fsS", "http://localhost:8686/api/health"]
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["bili-archive", "serve"]
