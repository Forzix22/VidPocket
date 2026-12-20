#!/usr/bin/env bash
set -euo pipefail
npm ci --omit=dev
mkdir -p tools
temp_dir="$(mktemp -d)"
trap 'rm -rf "$temp_dir"' EXIT
base='https://github.com/yt-dlp/yt-dlp/releases/latest/download'
curl --fail --location --retry 3 "$base/yt-dlp_linux" -o "$temp_dir/yt-dlp_linux"
curl --fail --location --retry 3 "$base/SHA2-256SUMS" -o "$temp_dir/SHA2-256SUMS"
(cd "$temp_dir" && grep '  yt-dlp_linux$' SHA2-256SUMS | sha256sum --check --strict)
install -m 755 "$temp_dir/yt-dlp_linux" tools/yt-dlp
tools/yt-dlp --version
ffmpeg -version | head -n 1
