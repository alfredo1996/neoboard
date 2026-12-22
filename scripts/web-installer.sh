#!/bin/sh
# NeoBoard web installer (#1314):
#
#   curl -fsSL https://github.com/alfredo1996/neoboard/releases/latest/download/install.sh | sh
#
# Checks Docker, installs the `neoboard` CLI binary for this machine (checked
# against the release's SHA256SUMS, failing closed), then runs `neoboard setup`,
# which writes the secrets, starts the stack, waits for it and prints the URL
# and the first-run token. No root, no sudo, no telemetry. Read it first:
#
#   curl -fsSL https://github.com/alfredo1996/neoboard/releases/latest/download/install.sh -o install.sh
#   less install.sh && sh install.sh
#
# Environment (all optional):
#   NEOBOARD_VERSION   install this release instead of the one this script pins
#   NEOBOARD_DIR       where the install lives (default ./neoboard)
#   NEOBOARD_BIN_DIR   where the binary goes (default ~/.local/bin)
#
# Re-running is safe: docker/.env (the secrets) is never rewritten, and the
# binary and the recorded image move to the release this script pins, or to
# NEOBOARD_VERSION when given (#2676). An older script stops rather than move a
# newer install back, unless NEOBOARD_VERSION names the version.
set -eu

# ---- Names: the one place to edit for the org transfer (#1213) and the rename (#1970)
NB_REPO="alfredo1996/neoboard"
NB_CMD="neoboard"
NB_NPM_PACKAGE="@neoboard/cli"
# release.yml replaces this with the tag's version when it publishes the script.
NB_PINNED_VERSION="@VERSION@"
# ...and this with the version of the @neoboard/cli package at that tag.
NB_NPM_VERSION="@NPM_VERSION@"
# Test seam for CI: serve the assets locally. Anything but https, or http on
# loopback, is refused below.
NB_RELEASES="${NEOBOARD_RELEASES_URL:-https://github.com/$NB_REPO/releases}"
# ----

die() {
  printf 'neoboard install: %s\n' "$*" >&2
  exit 1
}
say() { printf '==> %s\n' "$*"; }

# https, or plain http to a loopback host:port ONLY. A userinfo part
# (http://127.0.0.1:1@example.com) would make curl connect elsewhere.
CURL="curl -fsSL"
case "$NB_RELEASES" in
  *@*) die "refusing a non-HTTPS download base: $NB_RELEASES" ;;
  https://*) CURL="curl -fsSL --proto =https --proto-redir =https" ;;
  *) printf '%s' "$NB_RELEASES" | grep -Eq '^http://(127\.0\.0\.1|localhost):[0-9]+(/.*)?$' ||
       die "refusing a non-HTTPS download base: $NB_RELEASES" ;;
esac

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) die "this installer supports Linux and macOS. On Windows, run it inside WSL2 (https://learn.microsoft.com/windows/wsl/install) with Docker Desktop's WSL integration on." ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) arch="" ;;
esac

# ---- Where it will live, and that it is not inside a NeoBoard checkout, where
# the binary would take the checkout for its own install (#1314).
DIR="${NEOBOARD_DIR:-$PWD/$NB_CMD}"
case "$DIR" in /*) ;; *) DIR="$PWD/$DIR" ;; esac
up="$DIR"
while [ "$up" != "/" ] && [ -n "$up" ]; do
  if [ -f "$up/package.json" ] && grep -Eq '"name"[[:space:]]*:[[:space:]]*"neoboard"' "$up/package.json"; then
    die "$DIR is inside a NeoBoard checkout ($up). Run this from another directory, or set NEOBOARD_DIR."
  fi
  up=$(dirname "$up")
done
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  die "need sha256sum or shasum to verify the download, and neither is installed."
fi

# ---- 1. Docker and Compose 2.3: the app is containers
if [ "$os" = darwin ]; then
  hint_install="Install Docker Desktop (https://docs.docker.com/desktop/setup/install/mac-install/ or: brew install --cask docker), then open it."
  hint_start="Open Docker Desktop and wait until it says it is running."
  hint_compose="Update Docker Desktop: Compose 2.3 or later ships with it."
else
  hint_install="Install Docker Engine: https://docs.docker.com/engine/install/"
  hint_start="Start it: sudo systemctl start docker"
  hint_compose="Install the Compose plugin: https://docs.docker.com/compose/install/linux/"
fi
command -v docker >/dev/null 2>&1 || die "Docker is not installed. $hint_install"
if ! docker_info=$(docker info 2>&1); then
  case "$docker_info" in
    *ermission*denied*) die "Docker needs more permission than this user has. Add yourself to the docker group (sudo usermod -aG docker \"\$USER\", then log in again). This installer never uses sudo." ;;
    *) die "The Docker daemon is not reachable. $hint_start" ;;
  esac
fi
# 2.3 is the first Compose that reads a file's top-level `name:` (#2601); doctor
# enforces it too, but by then the binary is installed. An unreadable version stops too.
compose_v=$(docker compose version --short 2>/dev/null) || compose_v=""
compose_v=${compose_v#v}
case "$compose_v" in
  [0-9]*.[0-9]*) ;;
  *) die "Docker Compose 2.3 or later is required, and its version could not be read. $hint_compose" ;;
esac
compose_major=${compose_v%%.*}
case "$compose_major" in
  *[!0-9]*) die "Docker Compose 2.3 or later is required, and its version could not be read. $hint_compose" ;;
esac
compose_minor=${compose_v#*.}
compose_minor=${compose_minor%%.*}
compose_minor=${compose_minor%%[!0-9]*}
if [ "$compose_major" -lt 2 ] || { [ "$compose_major" -eq 2 ] && [ "${compose_minor:-0}" -lt 3 ]; }; then
  die "Docker Compose 2.3 or later is required (found $compose_v). $hint_compose"
fi

# ---- 2. Which release
asked_version="${NEOBOARD_VERSION:-}"
VERSION="${NEOBOARD_VERSION:-$NB_PINNED_VERSION}"
VERSION="${VERSION#v}"
case "$VERSION" in
  *[!0-9A-Za-z.-]* | "" | @*) die "no usable version (got \"$VERSION\"). Set NEOBOARD_VERSION=1.9.2, or use the install.sh attached to a release." ;;
esac
printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' ||
  die "NEOBOARD_VERSION must look like 1.9.2 (got \"$VERSION\")."

# Migrations only go forward, so an older script run over a newer install must
# not move the image back: stop before anything is downloaded or changed. Asking
# for a version by name (NEOBOARD_VERSION) is the deliberate way back (#2676).
# Not sort -V: it puts 1.10.0-rc.2 after 1.10.0. A tag that is not a version
# (a local or custom image) is never "newer".
newer_than() { # $1 > $2 as versions: X.Y.Z[-pre], a pre-release below its release
  awk -v a="$1" -v b="$2" '
    function core(v, o,  i, c) { i = index(v, "-"); split(i ? substr(v, 1, i - 1) : v, c, "."); o[1] = c[1] + 0; o[2] = c[2] + 0; o[3] = c[3] + 0; return i ? substr(v, i + 1) : "" }
    function pre(x, y,  p, q, n, m, k) {
      if (x == y) return 0
      if (x == "") return 1
      if (y == "") return -1
      n = split(x, p, "."); m = split(y, q, ".")
      for (k = 1; k <= n && k <= m; k++) {
        if (p[k] == q[k]) continue
        if (p[k] ~ /^[0-9]+$/ && q[k] ~ /^[0-9]+$/) return p[k] + 0 > q[k] + 0 ? 1 : -1
        if (p[k] ~ /^[0-9]+$/) return -1
        if (q[k] ~ /^[0-9]+$/) return 1
        return p[k] > q[k] ? 1 : -1
      }
      return n > m ? 1 : (n < m ? -1 : 0)
    }
    BEGIN {
      pa = core(a, x); pb = core(b, y)
      for (k = 1; k <= 3; k++) if (x[k] != y[k]) exit (x[k] > y[k] ? 0 : 1)
      exit (pre(pa, pb) > 0 ? 0 : 1)
    }'
}
if [ -z "$asked_version" ] && [ -f "$DIR/docker/.env" ]; then
  # The line Compose uses: the last assignment, in every form the CLI's
  # repinImage reads (indent, export, spaces, `:`), minus CR, quotes, an inline
  # comment and an @digest.
  recorded=$(awk 'match($0, /^[ \t]*(export[ \t]+)?NEOBOARD_IMAGE[ \t]*[=:]/) { v = substr($0, RLENGTH + 1) }
    END { gsub(/\r|"|\047/, "", v); sub(/^[ \t]+/, "", v); sub(/[ \t]+#.*/, "", v); sub(/@.*/, "", v); sub(/[ \t]+$/, "", v); print v }' "$DIR/docker/.env")
  recorded="${recorded##*:}"
  if printf '%s' "$recorded" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' && newer_than "$recorded" "$VERSION"; then
    die "$DIR already runs NeoBoard $recorded, and this script is for $VERSION: migrations only go forward. Nothing was changed. To move back on purpose, run it with NEOBOARD_VERSION=$VERSION on the sh side of the pipe; to upgrade, use the install.sh of release $recorded or newer."
  fi
fi

# ---- 3. The CLI
BIN_DIR="${NEOBOARD_BIN_DIR:-$HOME/.local/bin}"
cli="$BIN_DIR/$NB_CMD"

install_binary() {
  asset="$NB_CMD-$os-$arch"
  base="$NB_RELEASES/download/v$VERSION"
  tmp=$(mktemp -d)
  say "Downloading $asset $VERSION"
  $CURL "$base/$asset" -o "$tmp/$asset" || { rm -rf "$tmp"; die "could not download $base/$asset"; }
  $CURL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS" || { rm -rf "$tmp"; die "could not download $base/SHA256SUMS"; }
  want=$(awk -v f="$asset" '{ n = $2; sub(/^\*/, "", n) } n == f { print $1 }' "$tmp/SHA256SUMS")
  [ -n "$want" ] || { rm -rf "$tmp"; die "SHA256SUMS has no entry for $asset; nothing installed."; }
  got=$(sha256 "$tmp/$asset")
  [ "$want" = "$got" ] || { rm -rf "$tmp"; die "checksum mismatch for $asset (expected $want, got $got); nothing installed."; }
  mkdir -p "$BIN_DIR"
  # Rename within BIN_DIR: a move across filesystems is a copy, and a copy cut
  # short would leave a partial file at the path later runs trust.
  chmod 755 "$tmp/$asset"
  mv "$tmp/$asset" "$BIN_DIR/.$NB_CMD.new"
  rm -rf "$tmp"
  # Right architecture is not enough (a glibc binary does not run on musl), so
  # prove it runs before it replaces a CLI that works.
  if "$BIN_DIR/.$NB_CMD.new" --version >/dev/null 2>&1; then
    mv "$BIN_DIR/.$NB_CMD.new" "$cli"
    BINARY_RUNS=1
  else
    rm -f "$BIN_DIR/.$NB_CMD.new"
    BINARY_RUNS=0
  fi
}

install_from_npm() {
  # No binary for this machine: the npm package is the same CLI, needs Node 20+.
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] ||
    die "no prebuilt binary for $(uname -s) $(uname -m), and Node 20+ with npm is not available for the npm fallback."
  say "Installing $NB_NPM_PACKAGE $NB_NPM_VERSION from npm"
  case "$NB_NPM_VERSION" in
    *[!0-9A-Za-z.-]* | "" | @*) die "no usable npm version (got \"$NB_NPM_VERSION\"); use the install.sh attached to a release." ;;
  esac
  npm install -g "$NB_NPM_PACKAGE@$NB_NPM_VERSION" || die "npm install -g failed. This installer never uses sudo; see https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally"
  # npm -g installs into <prefix>/bin, which a shell may not have on PATH.
  cli="$(npm prefix -g)/bin/$NB_CMD"
  [ -x "$cli" ] || die "npm installed $NB_NPM_PACKAGE but $cli is not there."
}

# A re-run moves the CLI to this script's release, the same as a clean install:
# keeping the old one said "Setup complete" on an unchanged app (#2676).
if [ -z "$arch" ]; then
  install_from_npm
elif [ -x "$cli" ] && [ "$("$cli" --version 2>/dev/null)" = "$VERSION" ]; then
  say "$NB_CMD $VERSION is already installed"
else
  install_binary
  if [ "$BINARY_RUNS" != 1 ]; then
    say "The downloaded binary does not run on this machine"
    install_from_npm
  fi
fi

# ---- 4. Set up
mkdir -p "$DIR"
NEOBOARD_DIR="$DIR"
export NEOBOARD_DIR
# setup pins this release into docker/.env (the secrets in it stay as they are).
NEOBOARD_VERSION="$VERSION"
export NEOBOARD_VERSION

say "Running: $NB_CMD setup (in $DIR)"
"$cli" setup || die "setup did not finish; see the messages above, then: $NB_CMD doctor"

if [ "$cli" != "$NB_CMD" ]; then
  cli_dir=$(dirname "$cli")
  case ":$PATH:" in
    *":$cli_dir:"*) ;;
    *) printf '\n%s is not on your PATH. Add this to your shell profile:\n  export PATH="%s:$PATH"\n' "$cli_dir" "$cli_dir" ;;
  esac
fi

printf '\nNeoBoard is installed in %s\n' "$DIR"
printf 'From any directory: %s stop, %s logs -f, %s status. To use another install, set NEOBOARD_DIR.\n' "$NB_CMD" "$NB_CMD" "$NB_CMD"
