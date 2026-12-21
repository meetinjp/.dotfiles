#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# Herdr generates combined GPUI and Herdr declarations when it loads the mod.
mod="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/new-task"
if [[ ! -f "$mod/gpui-kit.d.ts" ]]; then
	herdr-app check "$mod"
fi
cp "$mod/gpui-kit.d.ts" gpui-kit.d.ts
exec tsc --project . "$@"
