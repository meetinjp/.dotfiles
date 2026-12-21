#!/usr/bin/env bash
# Desktop sessions don't load the interactive shell's NVM environment.
export PATH="$HOME/.local/bin:$PATH"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if ! command -v codex >/dev/null && [[ -s "$NVM_DIR/nvm.sh" ]]; then
	# shellcheck source=/dev/null
	source "$NVM_DIR/nvm.sh" --no-use
	nvm use --silent default >/dev/null
fi

config="$HOME/.config/herdr-app"
if [[ -z "${HERDR_APP_HOME:-}" && -f "$config/dotfiles.pending" ]]; then
	script="$(readlink -f "${BASH_SOURCE[0]}")"
	python3 "$(dirname "$script")/first_run.py" >"$config/dotfiles.log" 2>&1 &
fi
exec "$HOME/.local/bin/herdr-app" "$@"
