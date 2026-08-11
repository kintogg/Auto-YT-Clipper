#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 MODEL low|medium|high|xhigh" >&2
  exit 2
fi

model="$1"
effort="$2"
if [[ ! "$model" =~ ^[a-zA-Z0-9._-]+$ ]]; then
  echo "Model contains unsupported characters." >&2
  exit 2
fi
case "$effort" in
  low|medium|high|xhigh) ;;
  *) echo "Unsupported reasoning effort: $effort" >&2; exit 2 ;;
esac

environment_file="/etc/clippilot/clippilot.env"
temporary="$(mktemp /etc/clippilot/clippilot.env.XXXXXX)"
trap 'rm -f "$temporary"' EXIT

awk -v model="$model" -v effort="$effort" '
  BEGIN { saw_model=0; saw_effort=0 }
  /^CODEX_LITE_MODEL=/ { print "CODEX_LITE_MODEL=" model; saw_model=1; next }
  /^CODEX_LITE_REASONING_EFFORT=/ { print "CODEX_LITE_REASONING_EFFORT=" effort; saw_effort=1; next }
  { print }
  END {
    if (!saw_model) print "CODEX_LITE_MODEL=" model
    if (!saw_effort) print "CODEX_LITE_REASONING_EFFORT=" effort
  }
' "$environment_file" > "$temporary"

install -o root -g root -m 600 "$temporary" "$environment_file"
echo "Configured Codex Lite model=$model reasoning=$effort"
