#!/bin/sh
# Installs the latest EnvPilot release (or ENVPILOT_VERSION) into
# ENVPILOT_INSTALL_DIR (default: ~/.local/bin).
set -eu

REPO="errty-r/EnvPilot"
INSTALL_DIR="${ENVPILOT_INSTALL_DIR:-$HOME/.local/bin}"

detect_target() {
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os:$arch" in
    Linux:x86_64 | Linux:amd64) echo "x86_64-unknown-linux-gnu" ;;
    Darwin:arm64) echo "aarch64-apple-darwin" ;;
    Darwin:x86_64) echo "x86_64-apple-darwin" ;;
    *)
      echo "envpilot: unsupported platform $os/$arch (prebuilt: Linux x86_64, macOS arm64/x86_64)" >&2
      exit 1
      ;;
  esac
}

TARGET="$(detect_target)"
if [ -n "${ENVPILOT_VERSION:-}" ]; then
  TAG="$ENVPILOT_VERSION"
  case "$TAG" in
    v*) ;;
    *) TAG="v$TAG" ;;
  esac
else
  TAG="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" |
    sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [ -z "$TAG" ]; then
    echo "envpilot: could not determine the latest release (set ENVPILOT_VERSION)" >&2
    exit 1
  fi
fi

ARCHIVE="envpilot-${TAG}-${TARGET}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

echo "Downloading EnvPilot ${TAG} for ${TARGET}..."
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS" -o "${TMP}/SHA256SUMS"
if ! grep -F "  ${ARCHIVE}" "${TMP}/SHA256SUMS" > "${TMP}/SUM"; then
  echo "envpilot: checksum for ${ARCHIVE} not found in SHA256SUMS" >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  (cd "$TMP" && sha256sum -c SUM >/dev/null)
else
  (cd "$TMP" && shasum -a 256 -c SUM >/dev/null)
fi

tar -xzf "${TMP}/${ARCHIVE}" -C "${TMP}"
mkdir -p "${INSTALL_DIR}"
for binary in envpilot envpilot-tui envpilot-engine; do
  if [ ! -f "${TMP}/${binary}" ]; then
    echo "envpilot: archive is missing ${binary}" >&2
    exit 1
  fi
  cp "${TMP}/${binary}" "${INSTALL_DIR}/${binary}"
  chmod 755 "${INSTALL_DIR}/${binary}"
done

echo "Installed EnvPilot ${TAG} to ${INSTALL_DIR}"
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) echo "Add ${INSTALL_DIR} to your PATH to run \`envpilot\`." ;;
esac
