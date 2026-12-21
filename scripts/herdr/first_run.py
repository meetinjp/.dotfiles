"""Finish setup once Herdr has generated its own defaults."""

import fcntl
import json
from pathlib import Path
import subprocess
import tempfile
import time


HOME = Path.home()
CONFIG = HOME / '.config/herdr-app'
APP = HOME / '.local/bin/herdr-app'


def bind_shortcut(path):
    if path.is_symlink():
        raise ValueError(f'Cannot edit a linked keymap. Add Ctrl+Shift+A manually in {path}')
    original = path.read_text()
    keys = json.loads(original)
    bindings = keys.setdefault('global', {})
    key, action = 'ctrl-shift-a', 'mod.open:new-task'
    if key in bindings:
        if bindings[key] != action:
            raise ValueError(f'Preserved existing Ctrl+Shift+A in {path}. Resolve the conflict first.')
        return
    bindings[key] = action
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode='w') as stream:
        temp = Path(stream.name)
        json.dump(keys, stream, indent=2, ensure_ascii=False)
        stream.write('\n')
    try:
        if path.read_text() != original:
            raise ValueError(f'Keymap changed during setup: {path}')
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def app(*args):
    return subprocess.check_output([APP, *args], text=True, timeout=5)


def configure():
    for _ in range(120):
        try:
            if (CONFIG / 'keys.json').is_file():
                app('status')
                break
        except subprocess.CalledProcessError:
            pass
        time.sleep(0.25)
    else:
        raise TimeoutError('Herdr did not start within 30 seconds. Reopen Herdr to retry.')
    bind_shortcut(CONFIG / 'keys.json')


def main():
    pending = CONFIG / 'dotfiles.pending'
    with pending.open() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if pending.exists():
            configure()
            pending.rename(CONFIG / 'dotfiles.done')


if __name__ == '__main__':
    main()
