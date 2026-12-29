#!/bin/zsh
set -e
set -o pipefail

# The binary installer places omp in ~/.local/bin, which is not on PATH by default.
export PATH="$HOME/.local/bin:$PATH"
curl -fsSL https://omp.sh/install | sh -s -- --binary
version="$(omp --version)"
echo "omp $version"
rm -rf "$HOME/.cache" "$HOME/.npm/_cacache"
