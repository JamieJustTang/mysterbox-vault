#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

npm run lint
npm run build
npm run test:vlt2

(cd src-tauri && cargo check -q)

SKILL_PYTHON="${SKILL_PYTHON:-python3}"
if [ -x "$ROOT/../../../../mysterbox-agent/work/skill-venv/bin/python" ]; then
  SKILL_PYTHON="$ROOT/../../../../mysterbox-agent/work/skill-venv/bin/python"
fi
"$SKILL_PYTHON" "$HOME/.codex/skills/.system/skill-creator/scripts/quick_validate.py" skills/mysterbox-agent

set +e
STATUS=$(node cli/mysterbox.mjs agent status --json 2>/dev/null)
CODE=$?
set -e
printf '%s\n' "$STATUS"
if [ "$CODE" -eq 2 ] && printf '%s' "$STATUS" | grep -q 'VAULT_LOCKED'; then
  echo 'Agent CLI correctly reported VAULT_LOCKED when the desktop app was unavailable.'
elif [ "$CODE" -eq 0 ] && printf '%s' "$STATUS" | grep -q '"unlocked":true'; then
  echo 'Agent CLI status reported an unlocked desktop vault.'
elif [ "$CODE" -eq 0 ] && printf '%s' "$STATUS" | grep -q '"unlocked":false'; then
  echo 'Agent CLI status reported a running but locked desktop vault.'
else
  echo "Agent CLI status returned an unexpected result: $STATUS" >&2
  exit 1
fi

echo 'Agent CLI end-to-end preflight passed.'
