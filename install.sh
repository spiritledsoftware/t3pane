#!/bin/sh
# Install standalone t3pane binary from GitHub Releases.
#
#   curl -fsSL https://raw.githubusercontent.com/spiritledsoftware/t3pane/main/install.sh | sh
#
# Environment overrides:
#   T3PANE_VERSION      Pin a release tag (e.g. v0.1.0); defaults to latest release
#   T3PANE_INSTALL_DIR  Target bin directory (default: ~/.local/bin)
#   T3PANE_BASE_URL     Override release asset base URL (used for local/CI verification)
set -eu

REPO="spiritledsoftware/t3pane"
INSTALL_DIR="${T3PANE_INSTALL_DIR:-$HOME/.local/bin}"

os=$(uname -s | tr '[:upper:]' '[:lower:]')
arch=$(uname -m)

case "$os" in
  darwin) os="darwin" ;;
  linux) os="linux" ;;
  *)
    echo "Unsupported OS: $os" >&2
    exit 1
    ;;
esac

case "$arch" in
  arm64|aarch64) arch="arm64" ;;
  x86_64|amd64) arch="x64" ;;
  *)
    echo "Unsupported architecture: $arch" >&2
    exit 1
    ;;
esac

target="${os}-${arch}"
archive="t3pane-${target}.tar.gz"

if [ -n "${T3PANE_BASE_URL:-}" ]; then
  base_url="$T3PANE_BASE_URL"
elif [ -n "${T3PANE_VERSION:-}" ]; then
  base_url="https://github.com/${REPO}/releases/download/${T3PANE_VERSION}"
else
  base_url="https://github.com/${REPO}/releases/latest/download"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

echo "Downloading ${archive}..."
curl -fsSL "${base_url}/${archive}" -o "${tmp}/${archive}"
curl -fsSL "${base_url}/${archive}.sha256" -o "${tmp}/${archive}.sha256"

expected=$(awk '{ print $1 }' "${tmp}/${archive}.sha256")
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "${tmp}/${archive}" | awk '{ print $1 }')
else
  actual=$(shasum -a 256 "${tmp}/${archive}" | awk '{ print $1 }')
fi

if [ "$expected" != "$actual" ]; then
  echo "SHA-256 mismatch for ${archive}: expected ${expected}, got ${actual}" >&2
  exit 1
fi

tar -xzf "${tmp}/${archive}" -C "$tmp"
mkdir -p "$INSTALL_DIR"
install -m 755 "${tmp}/t3pane" "${INSTALL_DIR}/t3pane"

echo "Installed t3pane to ${INSTALL_DIR}/t3pane"
case ":$PATH:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo "Note: add ${INSTALL_DIR} to your PATH to run 't3pane' directly."
    ;;
esac
