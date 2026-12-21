"""Finish a local Herdr task using Git's normal worktree and branch checks."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def git(folder, *args, return_stderr=False):
    # Never inherit a different repository or index from the launching shell.
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env['GIT_GRAFT_FILE'] = os.devnull
    result = subprocess.run(
        ['/usr/bin/git', '--no-optional-locks', '--no-replace-objects', '-c', 'advice.graftFileDeprecated=false',
         '-c', 'core.fsmonitor=false', '-c', 'core.ignoreCase=false', '-c', 'core.fileMode=true',
         '-c', 'core.symlinks=true', *args], cwd=folder, env=env, capture_output=True, timeout=120)
    stderr = result.stderr.decode(errors='replace').strip()
    if result.returncode:
        raise ValueError(stderr or f'Git {args[0]} failed.')
    if return_stderr:
        return stderr
    return os.fsdecode(result.stdout).removesuffix('\n')


def worktree_root(home):
    settings = home / 'settings.json'
    config = json.loads(settings.read_text()) if settings.exists() else {}
    directory = (config.get('worktrees') or {}).get('directory')
    if directory is None:
        directory = '~/.herdr/worktrees'
    if not isinstance(directory, str) or not (directory == '~' or directory.startswith(('/', '~/'))):
        raise ValueError('Expected an absolute worktree directory or a path under ~/.')
    return Path(directory).expanduser().resolve()


def project_name(primary):
    # Same UTF-16 code units and 32-bit multiplication as New Task's projectDirectory.
    value = 2166136261
    units = str(primary).encode('utf-16-le')
    for i in range(0, len(units), 2):
        value = (value ^ int.from_bytes(units[i:i+2], 'little')) * 16777619 & 0xffffffff
    return f'{primary.name}-{value:08x}'


def check_files(folder):
    # Git can delete ignored files through a bind mount. Check file mounts too.
    with open('/proc/self/mountinfo', 'rb') as mounts:
        for line in mounts:
            mount = re.sub(rb'\\([0-7]{3})', lambda m: bytes([int(m[1], 8)]), line.split(b' ', 5)[4])
            if Path(os.fsdecode(mount)).is_relative_to(folder):
                raise ValueError('Unmount volumes inside the worktree before finishing.')

    for entry in git(folder, 'ls-files', '-vz', '--stage').split('\0'):
        if entry.startswith('S ') or entry[:1].islower():
            raise ValueError('Git skips checks on some tracked files. Inspect them manually.')
        if entry.startswith('H 160000 '):
            raise ValueError('Manage worktrees containing submodules manually.')
    if git(folder, 'status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none'):
        raise ValueError('Uncommitted changes or untracked files. Save them before finishing.')

    # Git can omit nested .git entries even from an exhaustive status.
    pending = [folder]
    while pending:
        parent = pending.pop()
        if not os.access(parent, os.W_OK | os.X_OK):
            raise ValueError(f'Cannot remove files in read-only directory: {parent}')
        with os.scandir(parent) as entries:
            for entry in entries:
                if entry.name == '.git' and parent != folder:
                    raise ValueError('Nested Git metadata. Inspect it manually.')
                if entry.is_dir(follow_symlinks=False):
                    pending.append(Path(entry.path))
                elif not entry.is_symlink() and not entry.is_file(follow_symlinks=False):
                    raise ValueError(f'Special file in checkout: {entry.path}')


def identity(path):
    stat = path.lstat()
    return stat.st_dev, stat.st_ino, stat.st_ctime_ns


def ignored_files(folder):
    # Bind confirmation to the files shown without reading their contents.
    names = git(folder, 'ls-files', '--others', '--ignored', '--exclude-standard', '-z')
    digest = hashlib.sha256()
    examples = []
    count = dependencies = builds = candidates = 0
    for name in names.split('\0'):
        if not name:
            continue
        count += 1
        path = Path(name)
        digest.update(os.fsencode(name) + b'\0' + str(identity(folder / path)).encode())
        rank = 0 if path.name.startswith('.env') else 1 if path.suffix.lower() in (
            '.zip', '.sql', '.sqlite', '.csv', '.dump', '.db') else 2
        if 'node_modules' in path.parts[:-1]:
            dependencies += 1
            if rank == 2:
                continue
        elif 'dist' in path.parts[:-1]:
            builds += 1
            if rank == 2:
                continue
        candidates += 1
        examples = sorted([*examples, (rank, name)])[:50]
    return digest.hexdigest(), dict(count=count, dependencies=dependencies, builds=builds,
                                    truncated=candidates > len(examples),
                                    examples=[name for _, name in examples])


def merged_base(primary, branch, head):
    # branch -d alone may accept a pushed task that never reached main.
    base = git(primary, 'branch', '--show-current')
    if base not in ('main', 'master'):
        return None
    if git(primary, 'rev-list', '--max-count=1', head, '--not', 'refs/heads/' + base):
        return None
    if branch is None:
        return base
    ref = 'refs/heads/' + branch
    if git(primary, 'rev-parse', '--verify', ref) != head:
        return None
    dependencies = git(primary, 'for-each-ref', '--format=%(symref)%00%(upstream)')
    if any(ref in row.split('\0') for row in dependencies.split('\n')):
        return None
    return base


def inspect(folder, root):
    if folder.resolve(strict=True) != folder or folder.parent.parent != root:
        raise ValueError('Only local New Task worktrees can be finished here.')
    records = git(folder, 'worktree', 'list', '--porcelain', '-z').split('\0\0')
    primary = Path(records[0].split('\0')[0].removeprefix('worktree '))
    entry = next((r.split('\0') for r in records[1:] if r.startswith(f'worktree {folder}\0')), [])
    if not entry or 'bare' in records[0].split('\0') or any(s.startswith('locked') for s in entry):
        raise ValueError('Expected an unlocked linked checkout.')

    common = git(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    if str(primary) == common and git(primary, 'config', '--default', '', '--get', 'core.worktree'):
        primary = Path(git(primary, 'rev-parse', '--show-toplevel'))
    branch = None
    if 'detached' not in entry:
        ref = git(folder, 'symbolic-ref', '--no-recurse', 'HEAD')
        if not ref.startswith('refs/heads/') or 'branch ' + ref not in entry:
            raise ValueError('Expected a local task branch.')
        branch = ref.removeprefix('refs/heads/')
    task = branch or folder.name
    head = git(folder, 'rev-parse', '--verify', 'HEAD')
    admin = Path(git(folder, 'rev-parse', '--absolute-git-dir'))
    if (not re.fullmatch(r'(?:task|fix|feat|docs|test|research|refactor|chore)[/-][a-zA-Z0-9._-]+', task)
            or folder != root / project_name(primary) / task.replace('/', '-')
            or 'HEAD ' + head not in entry
            or git(folder, 'rev-parse', '--show-toplevel') != str(folder)
            or git(primary, 'rev-parse', '--path-format=absolute', '--git-common-dir') != common
            or (folder / '.git').is_symlink() or (admin / 'gitdir').read_bytes().rstrip(b'\r\n') != os.fsencode(folder / '.git')):
        raise ValueError('This checkout does not match its New Task branch and folder.')
    if any((admin / name).exists() for name in (
            'MERGE_HEAD', 'MERGE_AUTOSTASH', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START',
            'rebase-apply', 'rebase-merge', 'sequencer', 'index.lock', 'HEAD.lock')):
        raise ValueError('Unfinished Git operation. Complete or abort it before finishing.')

    # Git can empty both directories before discovering it cannot remove them.
    for parent in (folder.parent, admin.parent):
        if not parent.stat().st_mode & 0o222 or not os.access(parent, os.W_OK | os.X_OK):
            raise ValueError(f'Cannot remove the worktree because {parent} is read-only.')
    check_files(folder)
    digest, ignored = ignored_files(folder)
    base = merged_base(primary, branch, head)
    if branch is None and not base:
        raise ValueError(f'Detached commit {head[:8]} is not confirmed on main or master. '
                         'Create a branch here to keep your work before removing this worktree.')
    stamp = [str(primary), str(folder), identity(folder), str(admin), identity(folder / '.git'),
             branch, head, base, digest]
    token = hashlib.sha256(json.dumps(stamp).encode()).hexdigest()
    return dict(token=token, primary=str(primary), branch=branch, head=head, base=base, **ignored)


def finish(folder, root, request):
    plan = inspect(folder, root)
    if request['action'] == 'preview':
        return plan
    if plan['token'] != request['token'] or (plan['count'] and not request['ack']):
        raise ValueError('Checkout or ignored files changed. Review them before finishing.')
    if request['action'] == 'prepare':
        return None  # Check again before Herdr closes the tabs.
    if request['action'] != 'finish':
        raise ValueError('Invalid action.')

    primary, branch = Path(plan['primary']), plan['branch']
    git(primary, 'worktree', 'remove', '--', str(folder))
    if branch is None:
        return 'Removed detached worktree. Kept all branches.'
    try:
        if plan['base'] and merged_base(primary, branch, plan['head']) == plan['base']:
            # Git can delete the ref but fail to clear its tracking settings.
            warning = git(primary, 'branch', '-d', '--', branch, return_stderr=True)
            if warning:
                return {'warning': f'Removed worktree and local branch {branch}.\n{warning}'}
            return 'Removed worktree and local branch.'
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        return {'warning': f'Removed worktree. Check local branch {branch}.\n{error}'}
    return f'Removed worktree. Kept local branch {branch}.'


if __name__ == '__main__':
    try:
        root = worktree_root(Path(sys.argv[1]))
        print(json.dumps(finish(Path(sys.argv[2]), root, json.loads(sys.argv[3]))))
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error))
