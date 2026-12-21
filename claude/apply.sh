#!/usr/bin/env bash
# Idempotently merge dotfiles-managed Claude Code config keys into
# ~/.claude.json. Claude Code live-mutates that file, so we can't stow or
# symlink it — we reconcile the specific keys we care about instead.
set -euo pipefail

python3 - <<'PY'
import fcntl
import json
import os
import sys
from pathlib import Path

DESIRED = {
    "editorMode": "vim",
}

path = Path.home() / ".claude.json"

# Hold an exclusive flock on the file across the read-modify-write window
# so a concurrent claude write can't race our in-place truncate-and-write.
# When we are the one creating the file (session-token data), use
# O_CREAT|O_EXCL with 0o600 so claude can't slip a 0644 file under us
# between our exists()-check and create.
try:
    os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600))
except FileExistsError:
    pass
with path.open("r+", encoding="utf-8") as f:
    fcntl.flock(f.fileno(), fcntl.LOCK_EX)
    raw = f.read()
    try:
        data = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError as e:
        print(f"error: {path} is not valid JSON: {e}", file=sys.stderr)
        sys.exit(1)
    if not isinstance(data, dict):
        print(f"error: {path} is not a JSON object", file=sys.stderr)
        sys.exit(1)

    changed = [k for k, v in DESIRED.items() if data.get(k) != v]
    data.update(DESIRED)

    # Append at launch so the server keeps its Node options and exits on stdin EOF.
    package = "@delorenj/mcp-server-trello"
    servers = data.get("mcpServers")
    trello = servers.get("trello") if isinstance(servers, dict) else None
    if isinstance(trello, dict) and trello.get("command") == "npx" and trello.get("args") == ["-y", package]:
        hook = "--import=data:text/javascript,process.stdin.once('end',()=>process.exit(0))"
        launch = f'NODE_OPTIONS="$NODE_OPTIONS {hook}" exec mcp-server-trello'
        trello["args"] = ["-y", "--package=" + package, "-c", launch]
        changed.append("mcpServers.trello.args")

    if changed:
        f.seek(0)
        f.truncate()
        f.write(json.dumps(data, indent=2) + "\n")
        print(f"updated {path}: set {', '.join(changed)}")
    else:
        print(f"{path}: already up to date")
    # flock released when f closes.
PY
