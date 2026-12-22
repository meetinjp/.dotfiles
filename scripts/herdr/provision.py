#!/usr/bin/env python3
"""Install the pinned Herdr desktop workflow for the current Linux user."""

import argparse
import filecmp
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
INSTALL = HERE.parents[1] / 'install.sh'
HOME = Path.home()
BIN = HOME / '.local/bin'
SHARE = HOME / '.local/share'
CONFIG = HOME / '.config/herdr-app'

APP = ('https://releases.herdr.dev/app/0.1.21/herdr-app-linux-x86_64.tar.gz',
       'bcd5055b2309268cdd9e7fa4b6ddfa3e3abc5c6ffb133dcbe61cea44a4a51d35')
CORE = ('https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz',
        'c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d')
LEGACY_LAUNCHER = 'f13016a8cace84c26032de82f61945b29878fab267c06a3f79f926b9576701d7'
TAKT = ('https://github.com/crmne/takt/releases/download/v0.3.0/takt_0.3.0_linux_amd64.tar.gz',
        '9cf4bb7fc31d3a0872e6eddd157e3dd6d26d623b29f6d6b5c05ede00f79f82e9')
ABTOP = ('https://github.com/graykode/abtop/releases/download/v0.5.5/source.tar.gz',
         'b1deee662f3ee3b4b511ffab9425b88e998fc44e69bda177e8f21f4de8e31ea1')
PATCHES = [HERE / 'abtop' / name for name in ('no-summaries.patch', 'codex-linux.patch')]
LEGACY_ABTOP = '72c43ecf7455afa19bda42a76a1e4020dc6036218376f43d59cf353d78cdc26c'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(folder, release):
    url, expected = release
    folder.mkdir()
    archive = folder.with_suffix('.tar.gz')
    subprocess.run(['curl', '-q', '-fsSL', '--proto', '=https', '--retry', '2',
                    '--max-time', '180', '-o', archive, url], check=True)
    if digest(archive) != expected:
        raise ValueError(f'Checksum mismatch for {url}')
    subprocess.run(['tar', '-xzf', archive, '--no-same-owner', '-C', folder], check=True)
    return folder


class Plan:
    """Check all targets before installing. Leave files from other installs alone."""

    def __init__(self):
        self.files = {}
        self.links = {}
        self.legacy = None

    def add(self, target, source):
        if target.is_symlink() or target.exists():
            if (target.is_symlink() or not target.is_file()
                    or not filecmp.cmp(target, source, shallow=False)
                    or (os.access(source, os.X_OK) and not os.access(target, os.X_OK))):
                raise ValueError(f'Preserved conflicting file: {target}')
            return
        self.files[target] = source

    def link(self, target, source):
        if target.is_symlink() and target.resolve() == source.resolve():
            return
        if (target == BIN / 'herdr-start' and not target.is_symlink() and target.is_file()
                and digest(target) == LEGACY_LAUNCHER):
            self.legacy = target
        elif target.is_symlink() or target.exists():
            raise ValueError(f'Preserved conflicting link target: {target}')
        self.links[target] = source

    def apply(self):
        for target, source in self.files.items():
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open('xb') as output, source.open('rb') as data:
                shutil.copyfileobj(data, output)
            target.chmod(0o755 if os.access(source, os.X_OK) else 0o644)
        for target, source in self.links.items():
            target.parent.mkdir(parents=True, exist_ok=True)
            if target == self.legacy:
                # Only migrate the original hand-installed launcher, retaining a backup.
                os.link(target, target.with_suffix('.pre-dotfiles'))
                target.unlink()
            target.symlink_to(os.path.relpath(source, target.parent))


def desktop_entry(launcher):
    path = str(launcher)
    if any(c in path for c in '\n\r"\\`$'):
        raise ValueError('Unsupported special character in the desktop launcher path')
    if not re.fullmatch(r'[/a-zA-Z0-9._-]+', path):
        path = '"' + path.replace('%', '%%') + '"'
    return f"""[Desktop Entry]
Type=Application
Name=Herdr
Comment=Terminals and coding agents that keep running
Exec={path}
Icon=herdr-app
Terminal=false
Categories=Development;
StartupWMClass=herdr-app
"""


def desktop(plan, work):
    app = unpack(work / 'app', APP) / 'herdr-app'
    core = unpack(work / 'core', CORE)
    for path in app.iterdir():
        plan.add(SHARE / 'herdr-app' / path.name, path)
    plan.add(SHARE / 'icons/hicolor/scalable/apps/herdr-app.svg', app / 'herdr-app.svg')
    plan.add(BIN / 'herdr-core', core / 'herdr-core')
    for name in ('LICENSE', 'THIRD-PARTY-NOTICES'):
        plan.add(SHARE / 'herdr-core' / name, core / name)
    plan.link(BIN / 'hc', BIN / 'herdr-core')
    plan.link(BIN / 'herdr-app', SHARE / 'herdr-app/herdr-app')
    plan.link(BIN / 'herdr-start', HERE / 'start.sh')
    entry = work / 'herdr-app.desktop'
    entry.write_text(desktop_entry(BIN / 'herdr-start'))
    plan.add(SHARE / 'applications' / entry.name, entry)

    layout = {'pane_gaps': 'off', 'sidebar_button': 'rail', 'space_marks': 'color', 'helpers': 'show'}
    defaults = {
        'settings.json': {'telemetry': False, 'sounds': {'enabled': False},
                          'font_ligatures': False, 'layouts': {'main': layout, 'main-accounts': layout}},
        'shared.json': {'frame.welcomed': 'skipped', 'workspace.panels': ['changes']},
    }
    for name, value in defaults.items():
        if not (CONFIG / name).exists():
            path = work / name
            path.write_text(json.dumps(value, indent=2) + '\n')
            plan.add(CONFIG / name, path)
    keys = CONFIG / 'keys.json'
    if keys.exists():
        bindings = json.loads(keys.read_text()).get('global', {})
        for key, mod in [('ctrl-shift-a', 'new-task'), ('ctrl-shift-d', 'agent-dashboard'),
                         ('ctrl-shift-m', 'monitor')]:
            if key in bindings and bindings[key] != f'mod.open:{mod}':
                raise ValueError(f'Preserved existing {key} in {keys}. Resolve the conflict first.')


def accounts(plan, work):
    release = unpack(work / 'takt', TAKT)
    plan.add(BIN / 'takt', release / 'takt')
    plan.add(SHARE / 'takt/LICENSE', release / 'LICENSE')
    # Generate the official panel in isolation before checking for local edits.
    home = work / 'panel'
    home.mkdir()
    subprocess.run([release / 'takt', 'panel', 'install', 'desktop'], check=True,
                   env={'HOME': str(home), 'PATH': os.environ['PATH']})
    panel = home / '.config/herdr-app/mods/takt'
    # Keep Fleet available in standalone panes without polling it in the sidebar.
    subprocess.run(['patch', '--batch', '--forward', '-F0', '-p1', '-i', HERE / 'takt-sidebar.patch'],
                   cwd=panel, check=True)
    for path in panel.iterdir():
        plan.add(CONFIG / 'mods/takt' / path.name, path)


def monitor(plan, work):
    dest = SHARE / 'abtop'
    binary = BIN / 'abtop'
    stamp = dest / 'dotfiles-build.json'
    recipe = [ABTOP[1], *(digest(path) for path in PATCHES)]
    for path in PATCHES:
        plan.add(dest / path.name, path)
    plan.add(dest / 'LICENSE', HERE / 'abtop/LICENSE')
    source = work / 'source.txt'
    source.write_text(f'{ABTOP[0]}\n{ABTOP[1]}  source.tar.gz\n')
    plan.add(dest / source.name, source)

    if binary.exists() or binary.is_symlink():
        if binary.is_symlink() or not binary.is_file() or not os.access(binary, os.X_OK):
            raise ValueError(f'Preserved conflicting abtop installation: {binary}')
        actual = digest(binary)
        if stamp.exists():
            if json.loads(stamp.read_text()) == {'recipe': recipe, 'sha256': actual}:
                return
            raise ValueError(f'Installed abtop or patch set changed. Inspect {stamp} before rebuilding.')
        if actual != LEGACY_ABTOP:
            raise ValueError(f'Preserved unknown abtop build: {binary}')
    else:
        src = unpack(work / 'source', ABTOP) / 'abtop-0.5.5'
        for path in PATCHES:
            subprocess.run(['patch', '--batch', '--forward', '-F0', '-p1', '-i', path],
                           cwd=src, check=True)
        subprocess.run(['cargo', 'build', '--locked', '--release', '--target-dir', work / 'target',
                        '--jobs', os.environ.get('CARGO_BUILD_JOBS', '2')], cwd=src, check=True)
        built = work / 'target/release/abtop'
        actual = digest(built)
        plan.add(binary, built)
    record = work / stamp.name
    record.write_text(json.dumps({'recipe': recipe, 'sha256': actual}) + '\n')
    plan.add(stamp, record)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    if sys.platform != 'linux' or platform.machine() != 'x86_64' or sys.version_info < (3, 11):
        parser.error('Requires Linux x86_64 and Python 3.11 or newer.')
    if os.geteuid() == 0 or os.environ.get('HERDR_APP_HOME'):
        parser.error('Run as your desktop user with HERDR_APP_HOME unset.')
    subprocess.run([INSTALL, '--dry-run', 'herdr'], check=True)
    with tempfile.TemporaryDirectory(prefix='herdr-') as tmp:
        work = Path(tmp)
        plan = Plan()
        desktop(plan, work)
        accounts(plan, work)
        monitor(plan, work)
        if not (CONFIG / 'dotfiles.done').exists():
            pending = work / 'dotfiles.pending'
            pending.touch()
            plan.add(CONFIG / pending.name, pending)
        subprocess.run([INSTALL, 'herdr'], check=True)
        plan.apply()
    print('Open Herdr from the desktop menu to finish setup.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
