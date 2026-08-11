#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/clippilot/clippilot.env"
session_token="$(sed -n 's/^CLIPPILOT_SESSION_TOKEN=//p' "$ENV_FILE" | tail -n 1)"

curl --fail --silent --show-error \
  --cookie "clippilot_session=$session_token" \
  http://127.0.0.1:3000/api/watchlist |
  node -e 'let body=""; process.stdin.on("data", chunk => body += chunk); process.stdin.on("end", () => { const value=JSON.parse(body); for (const item of value.channels || []) console.log(JSON.stringify({ title:item.title, channelId:item.channelId, enabled:item.enabled, baselineVideo:item.lastSeenVideoId, lastCheckedAt:item.lastCheckedAt, error:item.error })); });'
