#!/usr/bin/env bash
set -euo pipefail
dest=${1:?Usage: bash company/pack.sh /new/output/directory}
# No overwrites. Always build in a new directory outside the pnpm workspace.
mkdir -- "$dest"
dest=$(cd -- "$dest" && pwd -P)
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
case "$dest/" in "$PWD/"*) echo 'Choose an output path outside dailyhot.' >&2; exit 2;; esac
npm test
cmp company/pnpm-lock.yaml pnpm-lock.yaml
mkdir "$dest/app"
cp company/{install.sh,verify.mjs} "$dest/"
cp -R company/{dist,launch.mjs,LICENSE,package.json,pnpm-lock.yaml} public "$dest/app/"
cd "$dest/app"
pnpm install --prod --frozen-lockfile --ignore-scripts --ignore-workspace
cd ..
node verify.mjs --write
bash install.sh verify
