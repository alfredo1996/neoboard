#!/usr/bin/env bash
# --------------------------------------------------------------------------
# NeoBoard Demo Setup — bootstraps the CLI, then delegates to `neoboard demo`.
# Sets up services, installs deps, runs migrations, and seeds demo data.
# --------------------------------------------------------------------------
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CLI_BIN="$ROOT_DIR/cli/dist/index.js"

# Bootstrap: build the CLI if it hasn't been compiled yet
if [ ! -f "$CLI_BIN" ]; then
  echo "==> Bootstrapping NeoBoard CLI..."
  # npm ci never rewrites package-lock.json; a subshell cd, not --prefix, which
  # leaks into the postinstall's `npm link` as the global prefix (#1309, #2614).
  (cd "$ROOT_DIR" && npm ci && npm -w cli run build)
  echo ""
fi

# Delegate to CLI
node "$CLI_BIN" demo
