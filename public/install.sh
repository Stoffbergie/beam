#!/bin/sh
# Installs the beam CLI from its GitHub release, checked against SHA256SUMS.
# BEAM_INSTALL_DIR picks the folder (default ~/.local/bin).
set -eu

fail() {
  echo "beam install: $1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) system=unknown-linux-musl ;;
  Darwin) system=apple-darwin ;;
  *) fail "no build for $(uname -s); see https://github.com/Stoffbergie/beam/releases/latest" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) machine=x86_64 ;;
  aarch64 | arm64) machine=aarch64 ;;
  *) fail "no build for $(uname -m)" ;;
esac

files="${BEAM_DOWNLOAD_URL:-https://github.com/Stoffbergie/beam/releases/latest/download}"
archive="beam-$machine-$system.tar.gz"
folder="${BEAM_INSTALL_DIR:-$HOME/.local/bin}"
download="$(mktemp -d)"
trap 'rm -rf "$download"' EXIT

curl -fsSL -o "$download/$archive" "$files/$archive" || fail "could not download $files/$archive"
curl -fsSL -o "$download/SHA256SUMS" "$files/SHA256SUMS" || fail "could not download $files/SHA256SUMS"

expected="$(awk -v file="$archive" '{ sub(/^\*?(\.\/)?/, "", $2); if ($2 == file) print $1 }' "$download/SHA256SUMS")"
if command -v sha256sum >/dev/null; then
  actual="$(sha256sum "$download/$archive")"
else
  actual="$(shasum -a 256 "$download/$archive")"
fi
[ "${actual%% *}" = "$expected" ] || fail "checksum mismatch for $archive"

tar -xzf "$download/$archive" -C "$download"
mkdir -p "$folder"
install -m 755 "$download/beam" "$folder/beam"
version="$("$folder/beam" --version)" || fail "$folder/beam does not run on this machine"
echo "Installed $version to $folder/beam"
case ":$PATH:" in
  *":$folder:"*) ;;
  *) echo "$folder is not on your PATH; run it as $folder/beam" ;;
esac
