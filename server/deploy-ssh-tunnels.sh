#!/bin/sh
# Deploy the tracked config; validate before reload, restore on failure.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
{
cat <<'REMOTE'
set -eu
file=/etc/ssh/sshd_config.d/20-tunnel-keepalive.conf
backup=$(mktemp)
existed=no
if [ -f "$file" ]; then cp "$file" "$backup"; existed=yes; fi
rollback() {
    if [ "$existed" = yes ]; then cp "$backup" "$file"; else rm -f "$file"; fi
    rm -f "$backup"
}
trap rollback EXIT
cat > "$file" <<'CONFIG'
REMOTE
cat "$here/ssh-tunnels.conf"
cat <<'REMOTE'
CONFIG
chmod 644 "$file"
/usr/sbin/sshd -t
/usr/sbin/sshd -T -C user=dev,host=mac,addr=127.0.0.1 | grep -E '^clientalive'
systemctl reload ssh
trap - EXIT
rm -f "$backup"
REMOTE
} | ssh -o BatchMode=yes -o ConnectTimeout=10 "${1:-dev}" sudo -n sh -s
