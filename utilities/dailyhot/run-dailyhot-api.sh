#!/bin/zsh
set -euo pipefail

PROJECT_DIR="${DAILYHOT_PROJECT_DIR:-${0:A:h}}"
NODE_BIN="${NODE_BIN:-$(command -v node)}"

if [[ -z "$NODE_BIN" || ! -x "$NODE_BIN" ]]; then
  echo "node not found in PATH; set NODE_BIN explicitly." >&2
  exit 1
fi

cd "$PROJECT_DIR"
exec env NODE_ENV="${NODE_ENV:-production}" "$NODE_BIN" dist/index.js
