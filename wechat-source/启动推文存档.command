#!/bin/zsh
cd "${0:A:h}"
if /usr/bin/curl -fsS --max-time 2 http://127.0.0.1:8765/health 2>/dev/null | /usr/bin/grep -qx 'wechat-archive-local-v2'; then
  /usr/bin/open -a 'Google Chrome' http://127.0.0.1:8765
  exit 0
fi
archive_node=$(command -v node)
if [[ -z "$archive_node" ]]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$candidate" ]]; then archive_node="$candidate"; break; fi
  done
fi
if [[ ! -x "$archive_node" ]]; then
  print '未找到 Node.js。请安装 Node.js 22 或更新版本后重试。'
  read '?按回车退出'; exit 1
fi
"$archive_node" server.mjs &
archive_pid=$!
trap 'kill "$archive_pid" 2>/dev/null' EXIT INT TERM
for archive_i in {1..30}; do
  if /usr/bin/curl -fsS --max-time 1 http://127.0.0.1:8765/health 2>/dev/null | /usr/bin/grep -qx 'wechat-archive-local-v2'; then
    /usr/bin/open -a 'Google Chrome' http://127.0.0.1:8765
    wait "$archive_pid"; exit $?
  fi
  sleep 0.2
done
print '启动失败：请查看上方错误信息。'
read '?按回车退出'
