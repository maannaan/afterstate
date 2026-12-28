#!/usr/bin/env bash
# Builds locally and deploys to the VM named in deploy/production.env.
# Usage: deploy/deploy.sh [ssh-key]
set -euo pipefail
cd "$(dirname "$0")/.."

set -a; . deploy/production.env; set +a
HOST_IP=${AFTERSTATE_HOST_IP:-$(node -p 'new URL(process.env.AFTERSTATE_CONSOLE_ORIGIN).hostname.match(/(\d+-\d+-\d+-\d+)\.sslip\.io$/)[1].replaceAll("-", ".")')}
KEY=${1:-$HOME/.ssh/afterstate_ed25519}
# Set AFTERSTATE_KNOWN_HOSTS to a known_hosts file to pin the VM's host key.
if [ -n "${AFTERSTATE_KNOWN_HOSTS:-}" ]; then
  HOST_CHECK="-o StrictHostKeyChecking=yes -o UserKnownHostsFile=$AFTERSTATE_KNOWN_HOSTS"
else
  HOST_CHECK="-o StrictHostKeyChecking=accept-new"
fi
SSH="ssh -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 $HOST_CHECK"
TARGET=ubuntu@$HOST_IP

pnpm build

if [ "$($SSH "$TARGET" 'if test -d /opt/afterstate; then echo ready; else echo fresh; fi')" = fresh ]; then
  $SSH "$TARGET" 'sudo bash -s' < deploy/setup-vm.sh
fi

rsync -az --delete -e "$SSH" --rsync-path="sudo rsync" \
  --exclude node_modules --exclude data --exclude '*.sqlite*' --exclude '*.pem' --exclude '*.key' \
  --exclude '*.private.json' --exclude '.env*' --exclude .DS_Store --exclude docs --exclude deploy/out \
  --exclude tests --exclude vendor/conformance \
  package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json apps packages examples scripts deploy vendor \
  "$TARGET:/opt/afterstate/"

hosts=$(for o in "$AFTERSTATE_CONSOLE_ORIGIN" "$AFTERSTATE_MOVEGO_ORIGIN" "$AFTERSTATE_SKYROUTE_ORIGIN" "$AFTERSTATE_COASTSTAY_ORIGIN"; do echo "${o#https://}"; done | paste -sd, - | sed 's/,/, /g')

$SSH "$TARGET" "sudo bash -s" <<EOF
set -euo pipefail
cd /opt/afterstate
pnpm install --prod --frozen-lockfile --filter @afterstate/api... --filter @afterstate/provider-signers...
chmod -R a+rX /opt/afterstate
cat > /etc/afterstate.env <<'ENV'
$(cat deploy/production.env)
ENV
cp deploy/afterstate.service /etc/systemd/system/afterstate.service
printf '%s {\n\treverse_proxy 127.0.0.1:8080\n}\n' '$hosts' > /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable afterstate
systemctl restart afterstate
systemctl reload caddy || systemctl restart caddy
for i in \$(seq 1 30); do curl -fs http://127.0.0.1:8080/healthz && exit 0; sleep 1; done
journalctl -u afterstate -n 50 --no-pager
exit 1
EOF
echo
echo "Deployed $AFTERSTATE_CONSOLE_ORIGIN/"
