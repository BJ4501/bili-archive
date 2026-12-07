# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24.14.0-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/index.html web/vite.config.ts web/tsconfig.json web/tsconfig.app.json web/tsconfig.node.json ./
COPY web/src ./src
COPY web/public ./public
RUN npm run build

FROM --platform=$BUILDPLATFORM node:24.14.0-alpine AS userscript
WORKDIR /userscript
COPY userscript/package.json userscript/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY userscript/tsconfig.json userscript/build.mjs ./
COPY userscript/src ./src
RUN npm run build

FROM node:24.14.0-alpine AS builder
WORKDIR /app/server
# hadolint ignore=DL3018
RUN apk add --no-cache python3 make g++
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/scripts/copy-assets.mjs ./scripts/copy-assets.mjs
COPY server/src ./src
RUN npm run build \
    && npm prune --omit=dev --no-audit --no-fund \
    && rm -rf node_modules/better-sqlite3/deps \
              node_modules/*/build/Release/obj.target \
              node_modules/@*/*/build/Release/obj.target

FROM node:24.14.0-alpine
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
# hadolint ignore=DL3018
RUN apk add --no-cache ffmpeg su-exec shadow tzdata ca-certificates \
    && su-exec nobody true \
    && groupmod -n app -g "$APP_GID" node \
    && usermod -l app -u "$APP_UID" -g app -d /config -s /sbin/nologin node \
    && mkdir -p /config /data \
    && chown app:app /config /data \
    && rm -rf /usr/local/lib/node_modules/npm \
              /usr/local/lib/node_modules/corepack \
              /opt/yarn-* \
              /usr/local/bin/npm \
              /usr/local/bin/npx \
              /usr/local/bin/corepack \
              /usr/local/bin/yarn \
              /usr/local/bin/yarnpkg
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
    CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8686/api/health"]
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["bili-archive", "serve"]
