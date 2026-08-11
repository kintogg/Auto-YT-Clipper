#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/clippilot/clippilot.env"
token="$(openssl rand -hex 32)"
temporary="$(mktemp /etc/clippilot/clippilot.env.XXXXXX)"

awk '!/^WATCHLIST_SERVICE_(URL|TOKEN|PORT)=/ && !/^WATCHLIST_POLL_SECONDS=/' "$ENV_FILE" > "$temporary"
printf '\nWATCHLIST_SERVICE_URL=http://127.0.0.1:4321\n' >> "$temporary"
printf 'WATCHLIST_SERVICE_TOKEN=%s\n' "$token" >> "$temporary"
printf 'WATCHLIST_SERVICE_PORT=4321\n' >> "$temporary"
printf 'WATCHLIST_POLL_SECONDS=300\n' >> "$temporary"
chown root:clippilot "$temporary"
chmod 0640 "$temporary"
mv "$temporary" "$ENV_FILE"

systemctl restart clippilot-app clippilot-watchlist
