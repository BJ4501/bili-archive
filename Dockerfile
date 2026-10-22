# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/index.html web/vite.config.ts web/tsconfig.json web/tsconfig.app.json web/tsconfig.node.json ./
COPY web/src ./src
COPY web/public ./public
RUN npm run build

FROM --platform=$BUILDPLATFORM node:22-slim AS userscript
WORKDIR /userscript
COPY userscript/package.json userscript/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY userscript/tsconfig.json userscript/build.mjs ./
COPY userscript/src ./src
RUN npm run build

FROM python:3.12-slim AS builder
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
WORKDIR /src
COPY server/pyproject.toml ./
COPY server/src ./src
RUN pip install .

FROM python:3.12-slim
ARG APP_UID=1000
ARG APP_GID=1000
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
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
    && groupadd -g "$APP_GID" app \
    && useradd -l -u "$APP_UID" -g app -d /config -M -s /usr/sbin/nologin app \
    && mkdir -p /config /data \
    && chown app:app /config /data
COPY --from=builder /opt/venv /opt/venv
COPY --from=web /web/dist /app/web
COPY --from=userscript /userscript/dist/bili-archive.user.js /app/userscript/bili-archive.user.js
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh
VOLUME ["/config", "/data"]
EXPOSE 8686
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s --retries=3 \
    CMD ["curl", "-fsS", "http://localhost:8686/api/health"]
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["bili-archive", "serve"]
