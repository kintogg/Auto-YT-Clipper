#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/clippilot/clippilot.env"
session_token="$(sed -n 's/^CLIPPILOT_SESSION_TOKEN=//p' "$ENV_FILE" | tail -n 1)"

curl --fail --silent --show-error \
  --cookie "clippilot_session=$session_token" \
  http://127.0.0.1:3000/api/system/status |
  node -e 'let body=""; process.stdin.on("data", chunk => body += chunk); process.stdin.on("end", () => { const value=JSON.parse(body); if (!value.capabilities?.watchlistAutopilot) process.exit(1); console.log("watchlist-capability=ready"); });'

curl --fail --silent --show-error \
  --cookie "clippilot_session=$session_token" \
  http://127.0.0.1:3000/api/watchlist |
  node -e 'let body=""; process.stdin.on("data", chunk => body += chunk); process.stdin.on("end", () => { const value=JSON.parse(body); if (!Array.isArray(value.channels)) process.exit(1); console.log(`watchlist-channels=${value.channels.length}`); });'

curl --fail --silent --show-error http://127.0.0.1:4321/health |
  node -e 'let body=""; process.stdin.on("data", chunk => body += chunk); process.stdin.on("end", () => { const value=JSON.parse(body); if (!value.ok) process.exit(1); console.log(`watchlist-poll-seconds=${value.pollSeconds}`); });'
