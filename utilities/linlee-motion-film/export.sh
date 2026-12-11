#!/usr/bin/env bash
set -euo pipefail

project=$(cd -- "$(dirname -- "$0")" && pwd)
target=${1:-A.mp4}
case "$target" in
  /*) ;;
  *) target="$PWD/$target" ;;
esac
if [[ -e "$target" ]]; then
  printf '输出文件已存在，请指定新文件名：%s\n' "$target" >&2
  exit 1
fi
target_dir=$(dirname -- "$target")
if [[ ! -d "$target_dir" ]]; then
  printf '输出目录不存在：%s\n' "$target_dir" >&2
  exit 1
fi

# Inspect both picture and soundtrack before compiling or rendering the 4K timeline.
node "$project/render.mjs" check-export
scratch=$(mktemp -d "${TMPDIR:-/tmp}/motion-export.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
swiftc -O -parse-as-library -module-cache-path "$scratch/modules" "$project/video.swift" -o "$scratch/encoder"
node "$project/render.mjs" frames "$scratch/encoder" "$scratch/picture.mp4"
"$scratch/encoder" mux "$target" "${MOTION_ASSET_DIR:-$project}/A_music.m4a" "$scratch/picture.mp4"
"$scratch/encoder" inspect "$target"
