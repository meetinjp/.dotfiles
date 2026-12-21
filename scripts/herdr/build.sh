#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# Herdr generates combined GPUI and Herdr declarations when it loads the mod.
mod="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/new-task"
if [[ ! -f "$mod/gpui-kit.d.ts" ]]; then
	herdr-app check "$mod"
fi
cp "$mod/gpui-kit.d.ts" gpui-kit.d.ts
for arg in "$@"; do
	if [[ "$arg" == --watch || "$arg" == -w ]]; then
		tsc --project finish-task "$@" &
		watcher=$!
		trap 'kill "$watcher" 2>/dev/null || true' EXIT
		tsc --project . "$@"
		exit
	fi
done
tsc --project . "$@"
exec tsc --project finish-task "$@"
