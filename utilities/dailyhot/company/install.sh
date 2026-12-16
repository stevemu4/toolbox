#!/usr/bin/env bash
set -euo pipefail

unit=dailyhot-api.service
unit_path=/etc/systemd/system/$unit
install_dir=/opt/dailyhot-api
bundle_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
port=6688

listeners() {
  ss -H -ltn "sport = :$port"
}

status() {
  printf 'Host: %s\n' "$(hostname)"
  systemctl show "$unit" --property=LoadState,ActiveState,SubState || true
  printf 'Listeners on %s:\n' "$port"
  listeners
}

if [[ ${1:-check} == verify ]]; then
  exec node "$bundle_dir/verify.mjs"
fi

if [[ ${1:-check} == check ]]; then
  status
  exit 0
fi

if [[ $1 != apply || $EUID != 0 ]]; then
  printf 'Usage: bash install.sh verify | bash install.sh check | sudo bash install.sh apply [absolute-node-path]\n' >&2
  exit 2
fi

for command in ss curl systemctl systemd-analyze; do
  command -v "$command" >/dev/null
done

if [[ -e $unit_path || -e $install_dir ]] || systemctl cat "$unit" >/dev/null 2>&1 || [[ -n $(listeners) ]]; then
  status >&2
  printf 'Existing unit, directory or listener found. No files were changed.\n' >&2
  exit 2
fi

node_path=${2:-$(command -v node || true)}
if [[ ! $node_path =~ ^/[[:alnum:]_./+-]+$ || ! -x $node_path || $node_path == /home/* || $node_path == /root/* ]]; then
  printf 'Provide the absolute path to a system-accessible Node.js binary.\n' >&2
  exit 2
fi
"$node_path" -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 20 || (major === 20 && minor < 19)) process.exit(1);'
expected=$("$node_path" "$bundle_dir/verify.mjs")

created_dir=false
created_unit=false
rollback_failed_install() {
  if $created_unit; then
    systemctl disable --now "$unit" >/dev/null 2>&1 || true
    rm -f -- "$unit_path"
    systemctl daemon-reload || true
  fi
  if $created_dir; then rm -rf -- "$install_dir"; fi
}
trap 'rollback_failed_install' ERR

mkdir -- "$install_dir"
created_dir=true
cp -a -- "$bundle_dir/app/." "$install_dir/"
chown -hR root:root "$install_dir"
chmod 755 "$install_dir"

created_unit=true
cat > "$unit_path" <<EOF
[Unit]
Description=DailyHotApi for the consumer daily agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
DynamicUser=yes
WorkingDirectory=$install_dir
ExecStart=$node_path $install_dir/launch.mjs
Environment=NODE_ENV=production HOST=127.0.0.1 PORT=$port USE_REDIS=false USE_LOG_FILE=false CACHE_TTL=3600
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes

[Install]
WantedBy=multi-user.target
EOF
chmod 644 "$unit_path"
systemd-analyze verify "$unit_path"
systemctl daemon-reload
systemctl enable --now "$unit"

healthy=false
for attempt in {1..12}; do
  if systemctl is-active --quiet "$unit" && current=$(curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz") && [[ "$current" == "$expected" ]]; then
    healthy=true
    break
  fi
  sleep 1
done
if ! $healthy || ! listeners | awk -v p="$port" 'NF && $4 != "127.0.0.1:" p {bad=1} END {exit bad || NR!=1}'; then
  journalctl -u "$unit" -n 12 --no-pager >&2 || true
  printf 'Startup or loopback check failed. Rolling back this install.\n' >&2
  rollback_failed_install
  exit 1
fi

trap - ERR
status
