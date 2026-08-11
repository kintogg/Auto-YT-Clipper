#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/clippilot/clippilot.env"
session_token="$(sed -n 's/^CLIPPILOT_SESSION_TOKEN=//p' "$ENV_FILE" | tail -n 1)"

curl --fail --silent --show-error \
  --cookie "clippilot_session=$session_token" \
  http://127.0.0.1:3000/api/downloads |
  node -e 'let body=""; process.stdin.on("data", chunk => body += chunk); process.stdin.on("end", () => { const value=JSON.parse(body); for (const item of value.downloads || []) console.log(JSON.stringify({ id:item.id, sourceId:item.sourceId, sourceUrl:item.sourceUrl, status:item.status, progress:item.progressPercent, size:item.media?.sizeBytes || null, error:item.error, createdAt:item.createdAt, updatedAt:item.updatedAt })); });'
