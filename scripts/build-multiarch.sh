#!/usr/bin/env bash
# Build (and optionally push) the linux/amd64 + linux/arm64 image with docker buildx.
# Usage: scripts/build-multiarch.sh [version] [--push]
#   IMAGE=ghcr.io/<owner>/bili-archive  PLATFORMS=linux/amd64,linux/arm64
# Without --push the result stays in the build cache (multi-platform images cannot be --load'ed).
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE="${IMAGE:-ghcr.io/bj4501/bili-archive}"
PLATFORMS="${PLATFORMS:-linux/amd64,linux/arm64}"
BUILDER="${BUILDER:-bili-archive-builder}"
VERSION=""
OUTPUT=()

for arg in "$@"; do
    case "$arg" in
        --push) OUTPUT=(--push) ;;
        -*) echo "unknown option: $arg" >&2; exit 2 ;;
        *) VERSION="${arg#v}" ;;
    esac
done
if [ -z "$VERSION" ]; then
    VERSION="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' server/package.json)"
fi

if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
    docker buildx create --name "$BUILDER" --driver docker-container >/dev/null
fi

TAGS=(-t "$IMAGE:$VERSION")
if [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    TAGS+=(-t "$IMAGE:${VERSION%.*}" -t "$IMAGE:latest")
fi

docker buildx build \
    --builder "$BUILDER" \
    --platform "$PLATFORMS" \
    --label "org.opencontainers.image.version=$VERSION" \
    --label "org.opencontainers.image.source=https://github.com/${IMAGE#ghcr.io/}" \
    "${TAGS[@]}" \
    "${OUTPUT[@]}" \
    .
