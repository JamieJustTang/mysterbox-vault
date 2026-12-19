#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TARGET="${CODEX_HOME:-$HOME/.codex}/skills/mysterbox-agent"
mkdir -p "$(dirname "$TARGET")"
rm -rf "$TARGET"
ln -s "$ROOT/skills/mysterbox-agent" "$TARGET"
printf 'Installed MysterBox skill at %s\n' "$TARGET"
