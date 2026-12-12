#!/usr/bin/env bash
# Build the ghostrail factory toolchain image used by the container backend.
# Usage: scripts/build-factory-image.sh [--cached] [image-tag]   (default: ghostrail-factory:local)
set -euo pipefail

CACHED=0
IMAGE="ghostrail-factory:local"
for arg in "$@"; do
  if [ "$arg" = "--cached" ]; then
    CACHED=1
  else
    IMAGE="$arg"
  fi
done

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ "$CACHED" -eq 1 ]; then
  docker build -f "$DIR/docker/factory.Dockerfile" -t "$IMAGE" "$DIR/docker"
else
  docker build --pull --no-cache -f "$DIR/docker/factory.Dockerfile" -t "$IMAGE" "$DIR/docker"
fi
echo "built $IMAGE"
