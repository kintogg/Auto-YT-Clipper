#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 || ! "$1" =~ ^[0-9a-fA-F-]{36}$ ]]; then
  echo "Usage: $0 JOB_UUID OUTPUT_DIRECTORY" >&2
  exit 2
fi

job_id="$1"
output_directory="$2"
token="$(sed -n 's/^RENDER_SERVICE_TOKEN=//p' /etc/clippilot/clippilot.env | tail -n 1)"
install -d -o clippilot -g clippilot "$output_directory"

for kind in plan media captions; do
  case "$kind" in
    plan) filename="plan.json" ;;
    media) filename="source.mp4" ;;
    captions) filename="source.vtt" ;;
  esac
  curl --fail --silent --show-error \
    --header "Authorization: Bearer $token" \
    "http://127.0.0.1:3000/api/jobs/$job_id/render/input?kind=$kind" \
    --output "$output_directory/$filename"
done

chown -R clippilot:clippilot "$output_directory"
