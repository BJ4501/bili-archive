#!/bin/sh
# PRD §6: start as root, align the app user with PUID/PGID, fix /config and /data ownership,
# then drop privileges. The app migrates the database itself on startup.
set -eu

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
CONFIG_DIR="${CONFIG_DIR:-/config}"
DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" != "0" ]; then
    exec "$@"
fi

case "$PUID$PGID" in
    *[!0-9]*) echo "PUID/PGID must be numeric" >&2; exit 2 ;;
esac
if [ "$PUID" = "0" ] || [ "$PGID" = "0" ]; then
    echo "refusing to run as root: set PUID/PGID to a non-zero id" >&2
    exit 2
fi

if [ "$(id -g app)" != "$PGID" ]; then
    groupmod -o -g "$PGID" app
fi
if [ "$(id -u app)" != "$PUID" ]; then
    usermod -o -u "$PUID" app
fi

mkdir -p "$CONFIG_DIR" "$DATA_DIR"
chown -R app:app "$CONFIG_DIR"
if [ "$(stat -c %u:%g "$DATA_DIR")" != "$PUID:$PGID" ]; then
    echo "fixing ownership of $DATA_DIR (may take a while on large archives)"
    chown -R app:app "$DATA_DIR"
fi

exec su-exec app "$@"
