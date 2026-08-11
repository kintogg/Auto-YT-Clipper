#!/usr/bin/env bash
set -euo pipefail

APP_ROOT="${1:-/opt/clippilot/app}"
PUBLIC_URL="${2:-}"
ENV_FILE="/etc/clippilot/clippilot.env"

if [[ ! "$PUBLIC_URL" =~ ^https://[^/]+$ ]]; then
  echo "Usage: $0 [APP_ROOT] https://clips.example.com" >&2
  exit 2
fi

password="$(openssl rand -base64 24 | tr -d '\n' | tr '/+' '_-')"
password_hash="$(printf '%s' "$password" | runuser -u clippilot -- env HOME=/opt/clippilot node "$APP_ROOT/scripts/hash-admin-password.mjs")"
session_token="$(openssl rand -hex 48)"
codex_token="$(openssl rand -hex 32)"
ytdlp_token="$(openssl rand -hex 32)"
renderer_token="$(openssl rand -hex 32)"
watchlist_token="$(openssl rand -hex 32)"

umask 027
cat > "$ENV_FILE" <<EOF
NODE_ENV=production
ALLOW_LOCAL_DEV_AUTH=false
CLIPPILOT_ADMIN_USERNAME=admin
CLIPPILOT_ADMIN_PASSWORD_HASH=$password_hash
CLIPPILOT_SESSION_TOKEN=$session_token
CLIPPILOT_COOKIE_SECURE=true
AI_PROVIDER_DEFAULT=codex
AI_MODE_DEFAULT=lite
OPENROUTER_API_KEY=
GEMINI_API_KEY=
CODEX_CLI_SERVICE_URL=http://127.0.0.1:4319
CODEX_CLI_SERVICE_TOKEN=$codex_token
CODEX_CLI_SERVICE_PORT=4319
CODEX_CLI_SERVICE_HOST=127.0.0.1
CODEX_CLI_TIMEOUT_MS=240000
CODEX_PATH=
CODEX_LITE_MODEL=
CODEX_LITE_REASONING_EFFORT=low
CODEX_MODEL=
CODEX_REASONING_EFFORT=medium
YTDLP_SERVICE_URL=http://127.0.0.1:4317
YTDLP_SERVICE_TOKEN=$ytdlp_token
YTDLP_SERVICE_PORT=4317
YTDLP_MAX_BYTES=5000000000
YTDLP_DOWNLOAD_TIMEOUT_MS=3600000
YTDLP_DOWNLOAD_STALL_MS=600000
YTDLP_STALE_JOB_MS=4500000
YTDLP_REQUIRE_CAPTIONS=true
YTDLP_MAX_CONCURRENT=1
YTDLP_PATH=/opt/clippilot/venv/bin/yt-dlp
YTDLP_WORK_DIR=/var/lib/clippilot/downloads
YTDLP_COOKIES_FILE=
YTDLP_USE_BROWSER_COOKIES=false
YTDLP_JS_RUNTIME=node:/usr/bin/node
YOUTUBE_COOKIES_FILE=
YOUTUBE_HEADLESS=true
YOUTUBE_PROFILE=/var/lib/clippilot/youtube-upload-profile
YOUTUBE_BROWSER_CHANNEL=chromium
YOUTUBE_VISIBILITY=private
CLIPPILOT_AUTO_UPLOAD=true
CLIPPILOT_DELETE_AFTER_UPLOAD=true
AUTO_RENDER_UPLOAD=true
RENDER_SERVICE_URL=http://127.0.0.1:4320
RENDER_SERVICE_TOKEN=$renderer_token
RENDER_SERVICE_PORT=4320
RENDER_WORK_DIR=/var/lib/clippilot/render-jobs
RENDER_MAX_CONCURRENT=1
RENDER_MOMENT_LIMIT=1
RENDER_CAPTION_MODE=always
CAPTION_DETECTOR=codex
CAPTION_DETECTION_TIMEOUT_MS=180000
FFMPEG_PATH=/usr/bin/ffmpeg
MAX_UPLOAD_BYTES=250000000
CLIPPILOT_PUBLIC_BASE_URL=$PUBLIC_URL
TREND_AUTOPILOT_SERVICE_URL=
TREND_AUTOPILOT_SERVICE_TOKEN=
WATCHLIST_SERVICE_URL=http://127.0.0.1:4321
WATCHLIST_SERVICE_TOKEN=$watchlist_token
WATCHLIST_SERVICE_PORT=4321
WATCHLIST_POLL_SECONDS=300
YOUTUBE_DATA_API_KEY=
EOF

chown root:clippilot "$ENV_FILE"
chmod 0640 "$ENV_FILE"
printf '%s' "$password" > /root/clippilot-initial-password
chmod 0600 /root/clippilot-initial-password

echo "ClipPilot secrets configured."
