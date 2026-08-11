#!/usr/bin/env bash
set -euo pipefail

channel_id="${1:-}"
if [[ ! "$channel_id" =~ ^UC[A-Za-z0-9_-]{20,30}$ ]]; then
  echo "Pass one UC channel ID." >&2
  exit 1
fi

ENV_FILE="/etc/clippilot/clippilot.env"
session_token="$(sed -n 's/^CLIPPILOT_SESSION_TOKEN=//p' "$ENV_FILE" | tail -n 1)"

curl --fail-with-body --silent --show-error \
  --cookie "clippilot_session=$session_token" \
  --header "content-type: application/json" \
  --data "{\"channel\":\"$channel_id\"}" \
  http://127.0.0.1:3000/api/watchlist |
  node -e 'let body=""; process.stdin.on("data", chunk => body += chunk); process.stdin.on("end", () => { const value=JSON.parse(body); if (!value.channel) { console.error(value.error || "Channel was not added."); process.exit(1); } console.log(`channel=${value.channel.title}`); console.log(`channel-id=${value.channel.channelId}`); console.log(`enabled=${value.channel.enabled}`); console.log(`baseline-video=${value.channel.lastSeenVideoId || "none"}`); });'
