#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! "$1" =~ ^[0-9a-fA-F-]{36}$ ]]; then
  echo "Usage: $0 DOWNLOAD_UUID" >&2
  exit 2
fi

ENV_FILE="/etc/clippilot/clippilot.env"
session_token="$(sed -n 's/^CLIPPILOT_SESSION_TOKEN=//p' "$ENV_FILE" | tail -n 1)"

curl --fail --silent --show-error \
  --request DELETE \
  --cookie "clippilot_session=$session_token" \
  "http://127.0.0.1:3000/api/downloads/$1"
echo
