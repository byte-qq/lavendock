#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

cli_version=0.179.0
base_image=lezi-desktop-base:local
cli_image="lezi-desktop-cli:$cli_version"
release_image="${LEZI_IMAGE:-lezi-desktop:local}"
revision=$(git rev-parse --verify HEAD)

# Build from committed files only. Local profiles and working files stay outside the context.
git archive "$revision" |
  docker build -f Dockerfile -t "$base_image" -
git archive "$revision" |
  docker build -f Dockerfile.cli --build-arg "CODEX_VERSION=$cli_version" -t "$cli_image" -
git archive "$revision" |
  docker build -f Dockerfile.desktop \
    --build-arg "UI_BASE=$base_image" --build-arg "CLI_IMAGE=$cli_image" \
    --label "org.opencontainers.image.revision=$revision" -t "$release_image" -
