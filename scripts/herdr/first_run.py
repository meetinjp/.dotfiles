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


def bind_shortcut(path, section='global', key='ctrl-shift-a', action='mod.open:new-task'):
    original = path.read_text()
    keys = json.loads(original)
    bindings = keys.setdefault(section, {})
    if key in bindings:
        if bindings[key] != action:
            raise ValueError(f'Preserved existing {key} in {path}. Resolve the conflict first.')
        return
    bindings[key] = action
    replace_json(path, original, keys)


def replace_json(path, original, data):
    if path.is_symlink():
        raise ValueError(f'Cannot edit a linked configuration: {path}')
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode='w') as stream:
        temp = Path(stream.name)
        json.dump(data, stream, indent=2, ensure_ascii=False)
        stream.write('\n')
    try:
        if path.read_text() != original:
            raise ValueError(f'Configuration changed during setup: {path}')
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


def project_sidebar():
    # Keep the built-in sidebar intact. Only the Spaces block uses this clone.
    path = CONFIG / 'layouts/main-accounts.json'
    original = path.read_text()
    layout = json.loads(original)
    blocks = [layout]
    for block in blocks:
        blocks.extend(block.get('children', []))
    content = next((b['content'] for b in blocks if b.get('id') == 'spaces'), {})
    if content.get('mod') not in ('sheet-side', 'project-side'):
        raise ValueError(f'Expected the Herdr Spaces sidebar in {path}')

    panel = CONFIG / 'mods/project-side'
    if not panel.exists():
        app('do', 'mod.clone', '{"name":"sheet-side","as":"project-side"}')
    manifest = json.loads((panel / 'mod.json').read_text())
    if manifest.get('cloned_from', {}).get('name') != 'sheet-side':
        raise ValueError(f'Preserved unrelated mod: {panel}')
    app('check', CONFIG / 'mods/finish-task')
    for name in ('project-side.patch', 'finish-menu.patch'):
        patch = ['patch', '-s', '-F0', '-p1', '-i', Path(__file__).with_name(name)]
        applied = subprocess.run([*patch, '--dry-run', '--force', '--reverse'], cwd=panel, capture_output=True)
        if applied.returncode:
            subprocess.run([*patch, '--dry-run', '--forward', '--batch'], cwd=panel, check=True)
            subprocess.run([*patch, '--forward', '--batch'], cwd=panel, check=True)
    app('check', panel)
    if content['mod'] != 'project-side':
        content['mod'] = 'project-side'
        replace_json(path, original, layout)
    bind_shortcut(CONFIG / 'keys.json', 'layout:main-accounts', 'ctrl-shift-n', 'project-side.new')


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
    project_sidebar()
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
