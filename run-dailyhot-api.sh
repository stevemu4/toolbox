#!/bin/zsh
set -euo pipefail

PROJECT_DIR="/Users/fiora/Applications/agent项目库/热点聚合API代码库"
NODE_BIN="/Users/fiora/.local/node/node-v26.2.0-darwin-arm64/bin/node"

cd "$PROJECT_DIR"
exec env NODE_ENV=development "$NODE_BIN" dist/index.js
