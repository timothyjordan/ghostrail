#!/usr/bin/env bash
# Build the ghostrail factory toolchain image used by the container backend.
# Usage: scripts/build-factory-image.sh [image-tag]   (default: ghostrail-factory:local)
set -euo pipefail

IMAGE="${1:-ghostrail-factory:local}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

docker build -f "$DIR/docker/factory.Dockerfile" -t "$IMAGE" "$DIR/docker"
echo "built $IMAGE"
