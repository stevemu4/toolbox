#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
git pull --ff-only
pnpm install --frozen-lockfile
pnpm test
expected=$(node --input-type=module -e 'import {release} from "./dist/release.js";console.log(release)')
pm2 startOrRestart ecosystem.config.cjs --only daily-news --update-env
for attempt in {1..12}; do
  if current=$(curl -fsS --max-time 2 http://127.0.0.1:6688/healthz) && [[ "$current" == "$expected" ]]; then
    printf 'DailyHot %s is ready.\n' "$expected"
    exit 0
  fi
  sleep 1
done
printf 'DailyHot did not confirm release %s. Verify PM2 status and restore the previous artifact.\n' "$expected" >&2
exit 1
