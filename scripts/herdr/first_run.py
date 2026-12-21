"""Finish setup once Herdr has generated its own defaults."""

import fcntl
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import time


HOME = Path.home()
CONFIG = HOME / '.config/herdr-app'
APP = HOME / '.local/bin/herdr-app'


def bind_shortcut(path):
    original = path.read_text()
    keys = json.loads(original)
    bindings = keys.setdefault('global', {})
    key, action = 'ctrl-shift-a', 'mod.open:new-task'
    if key in bindings:
        if bindings[key] != action:
            raise ValueError(f'Preserved existing Ctrl+Shift+A in {path}. Resolve the conflict first.')
        return
    if path.is_symlink():
        raise ValueError(f'Cannot edit a linked keymap. Add Ctrl+Shift+A manually in {path}')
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


def accounts_layout(directory):
    target = directory / 'main-accounts.json'
    if target.exists():
        return False
    layout = json.loads((directory / 'main.json').read_text())
    if layout.get('type') != 'row':
        raise ValueError('Expected the Herdr main layout to be a row.')
    layout['cloned_from'] = {'name': 'main', 'version': app('--version').split()[-1]}
    layout['children'].append({
        'id': 'takt', 'type': 'block', 'size': {'px': 340}, 'min': 260, 'max': 800,
        'resizable': True,
        'content': {'mod': 'takt', 'props': {'view': 'accounts', 'docked': True}},
    })
    with target.open('x') as stream:
        json.dump(layout, stream, indent=2)
        stream.write('\n')
    return True


def open_monitor():
    spaces = json.loads(app('ls'))['spaces']
    if any(not s.get('machine') and s.get('name') == 'Monitor' for s in spaces):
        return
    binary = HOME / '.local/bin/abtop'
    record = json.loads((HOME / '.local/share/abtop/dotfiles-build.json').read_text())
    with binary.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != record['sha256']:
            raise ValueError('Refusing to launch a different abtop build.')
    app('do', 'space.new', json.dumps({
        'name': 'Monitor', 'folder': str(HOME), 'machine': '', 'tab': 'abtop',
        'focus': False, 'argv': [str(binary), '--mouse'],
    }))


def configure():
    for _ in range(120):
        try:
            if (CONFIG / 'keys.json').is_file():
                status = json.loads(app('status'))
                break
        except subprocess.CalledProcessError:
            pass
        time.sleep(0.25)
    else:
        raise TimeoutError('Herdr did not start within 30 seconds. Reopen Herdr to retry.')
    bind_shortcut(CONFIG / 'keys.json')
    accounts_layout(CONFIG / 'layouts')
    if status['layout'] == 'main':
        app('do', 'layout.switch', '--name', 'main-accounts')
    open_monitor()


def main():
    pending = CONFIG / 'dotfiles.pending'
    with pending.open() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if pending.exists():
            configure()
            pending.rename(CONFIG / 'dotfiles.done')


if __name__ == '__main__':
    main()
