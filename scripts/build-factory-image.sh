#!/usr/bin/env bash
# Build the ghostrail factory toolchain image used by the container backend.
# Usage: scripts/build-factory-image.sh [--cached] [image-tag]   (default: ghostrail-factory:local)
set -euo pipefail

CACHED=0
IMAGE=""
for arg in "$@"; do
  case "$arg" in
    --cached)
      CACHED=1
      ;;
    -h|--help)
      echo "Usage: scripts/build-factory-image.sh [--cached] [image-tag]   (default: ghostrail-factory:local)"
      exit 0
      ;;
    -*)
      echo "Unknown option: $arg" >&2
      echo "Usage: scripts/build-factory-image.sh [--cached] [image-tag]" >&2
      exit 2
      ;;
    "")
      echo "Image tag must not be empty" >&2
      echo "Usage: scripts/build-factory-image.sh [--cached] [image-tag]" >&2
      exit 2
      ;;
    *)
      if [ -n "$IMAGE" ]; then
        echo "Unexpected extra argument: $arg" >&2
        echo "Usage: scripts/build-factory-image.sh [--cached] [image-tag]" >&2
        exit 2
      fi
      IMAGE="$arg"
      ;;
  esac
done
IMAGE="${IMAGE:-ghostrail-factory:local}"

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ "$CACHED" -eq 1 ]; then
  docker build -f "$DIR/docker/factory.Dockerfile" -t "$IMAGE" "$DIR/docker"
else
  docker build --pull --no-cache -f "$DIR/docker/factory.Dockerfile" -t "$IMAGE" "$DIR/docker"
fi
echo "built $IMAGE"
