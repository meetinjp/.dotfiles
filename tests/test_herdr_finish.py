"""Finish task always operates on temporary Git repositories in these tests."""

import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


MOD = Path(__file__).resolve().parents[1] / 'herdr/.config/herdr-app/mods/finish-task'
SPEC = importlib.util.spec_from_file_location('cleanup', MOD / 'cleanup.py')
cleanup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cleanup)


@unittest.skipUnless(sys.platform == 'linux', 'Herdr Desktop Linux')
class FinishTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='herdr finish ')
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name).resolve()
        self.enterContext(patch.dict(os.environ, HOME=str(home), XDG_CONFIG_HOME=str(home / '.config')))
        self.primary = home / 'editor'
        self.primary.mkdir()
        self.root = home / 'worktrees'
        self.folder = self.root / cleanup.project_name(self.primary) / 'fix-login'
        self.git(self.primary, 'init', '-b', 'main')
        (self.primary / '.gitignore').write_text('.env\nexports/\nnode_modules/\n')
        self.git(self.primary, 'add', '.')
        self.git(self.primary, 'commit', '-m', 'base')
        self.git(self.primary, 'worktree', 'add', '-b', 'fix/login', str(self.folder))

    def git(self, folder, *args):
        return cleanup.git(folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', *args)

    def plan(self):
        return cleanup.inspect(self.folder, self.root)

    def finish(self, plan, **options):
        request = dict(token=plan['token'], action='finish', ack=False)
        request.update(options)
        return cleanup.finish(self.folder, self.root, request)

    def test_unchanged_branch_deleted_only_locally(self):
        self.git(self.primary, 'update-ref', 'refs/remotes/origin/fix/login', 'HEAD')
        plan = self.plan()
        self.assertEqual(plan['base'], 'main')
        self.assertIsNone(self.finish(plan, action='prepare'))
        self.assertTrue(self.folder.exists())
        self.finish(plan)
        self.assertFalse(self.folder.exists())
        self.assertEqual(self.git(self.primary, 'branch', '--list', 'fix/login'), '')
        self.assertEqual(self.git(self.primary, 'rev-parse', 'refs/remotes/origin/fix/login'), plan['head'])

    def test_squash_merge_with_pushed_upstream_keeps_branch(self):
        (self.folder / 'login').touch()
        self.git(self.folder, 'add', '.')
        self.git(self.folder, 'commit', '-m', 'work')
        self.git(self.folder, 'remote', 'add', 'origin', str(self.primary))
        self.git(self.folder, 'update-ref', 'refs/remotes/origin/fix/login', 'HEAD')
        self.git(self.folder, 'branch', '-u', 'origin/fix/login')
        self.git(self.primary, 'merge', '--squash', 'fix/login')
        self.git(self.primary, 'commit', '-m', 'squashed')
        plan = self.plan()
        self.assertIsNone(plan['base'])
        self.finish(plan)
        self.assertFalse(self.folder.exists())
        self.assertEqual(self.git(self.primary, 'rev-parse', 'fix/login'), plan['head'])

    def test_non_default_primary_branch_does_not_authorize_deletion(self):
        self.git(self.primary, 'switch', '-c', 'experiment')
        plan = self.plan()
        self.assertIsNone(plan['base'])
        self.finish(plan)
        self.assertEqual(self.git(self.primary, 'rev-parse', 'fix/login'), plan['head'])

    def test_detached_head_on_main_removes_only_the_worktree(self):
        attached = self.plan()
        self.git(self.folder, 'switch', '--detach')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.finish(attached, action='prepare')
        plan = self.plan()
        self.assertIsNone(plan['branch'])
        self.assertEqual(plan['base'], 'main')
        self.assertIsNone(self.finish(plan, action='prepare'))
        self.assertIn('Kept all branches', self.finish(plan))
        self.assertFalse(self.folder.exists())
        self.assertEqual(self.git(self.primary, 'rev-parse', 'fix/login'), plan['head'])

    def test_detached_commit_outside_main_is_preserved(self):
        self.git(self.folder, 'switch', '--detach')
        self.git(self.folder, 'commit', '--allow-empty', '-m', 'only here')
        with self.assertRaisesRegex(ValueError, 'Detached commit .*branch'):
            self.plan()
        self.assertTrue(self.folder.exists())

    def test_branch_in_use_elsewhere_survives_removal(self):
        other = self.root / 'other'
        self.git(self.primary, 'worktree', 'add', '--force', str(other), 'fix/login')
        self.assertIn('Check local branch', self.finish(self.plan())['warning'])
        self.assertEqual(self.git(other, 'rev-parse', 'HEAD'), self.git(self.primary, 'rev-parse', 'main'))

    def test_branch_deletion_reports_stale_tracking_settings(self):
        self.git(self.folder, 'branch', '-u', 'main')
        lock = self.primary / '.git/config.lock'
        lock.write_text('busy')
        with patch.dict(os.environ, LC_ALL='C'):
            result = self.finish(self.plan())
        self.assertFalse(self.folder.exists())
        self.assertEqual(self.git(self.primary, 'branch', '--list', 'fix/login'), '')
        self.assertEqual(self.git(self.primary, 'config', 'branch.fix/login.merge'), 'refs/heads/main')
        self.assertEqual(lock.read_text(), 'busy')
        self.assertIn('fix/login', result['warning'])
        self.assertIn('config', result['warning'])

    def test_local_tracking_branch_keeps_its_upstream(self):
        self.git(self.folder, 'branch', '-u', 'main')
        self.git(self.primary, 'branch', '--track', 'next', 'fix/login')
        plan = self.plan()
        self.assertIsNone(plan['base'])
        self.assertIn('Kept local branch', self.finish(plan))
        self.assertFalse(self.folder.exists())
        self.assertEqual(self.git(self.primary, 'rev-parse', 'next@{upstream}'), plan['head'])
        self.assertEqual(self.git(self.primary, 'config', 'branch.fix/login.merge'), 'refs/heads/main')

    def test_upstream_must_also_contain_task_tip(self):
        self.git(self.primary, 'branch', 'upstream')
        self.git(self.folder, 'branch', '-u', 'upstream')
        self.git(self.folder, 'commit', '--allow-empty', '-m', 'new work')
        self.git(self.primary, 'merge', '--ff-only', 'fix/login')
        plan = self.plan()
        self.assertIn('Check local branch', self.finish(plan)['warning'])
        self.assertEqual(self.git(self.primary, 'rev-parse', 'fix/login'), plan['head'])

    def test_clean_merge_with_autostash_blocks_cleanup(self):
        plan = self.plan()
        self.git(self.primary, 'commit', '--allow-empty', '-m', 'incoming')
        (self.folder / '.gitignore').write_text('private edits')
        self.git(self.folder, 'merge', '--autostash', '--no-ff', '--no-commit', 'main')
        self.assertEqual(self.git(self.folder, 'status', '--porcelain'), '')
        with self.assertRaisesRegex(ValueError, 'Unfinished Git operation'):
            self.finish(plan)
        self.git(self.folder, 'merge', '--abort')
        self.assertEqual((self.folder / '.gitignore').read_text(), 'private edits')

    def test_case_distinct_untracked_file_blocks_cleanup(self):
        self.git(self.folder, 'config', 'core.ignoreCase', 'true')
        plan = self.plan()
        extra = self.folder / '.GITIGNORE'
        extra.write_text('private edits')
        with self.assertRaisesRegex(ValueError, 'Uncommitted'):
            self.finish(plan)
        self.assertEqual(extra.read_text(), 'private edits')
        self.assertEqual(self.git(self.folder, 'config', '--local', 'core.ignoreCase'), 'true')

    def test_executable_bit_edit_blocks_removal_even_if_git_ignores_file_mode(self):
        self.git(self.folder, 'config', 'core.fileMode', 'false')
        plan = self.plan()
        path = self.folder / '.gitignore'
        path.chmod(0o755)
        self.assertEqual(self.git(self.folder, '-c', 'core.fileMode=false', 'status', '--porcelain'), '')
        with self.assertRaisesRegex(ValueError, 'Uncommitted'):
            self.finish(plan)
        self.assertTrue(path.stat().st_mode & 0o100)
        self.assertEqual(self.git(self.folder, 'config', '--local', 'core.fileMode'), 'false')

    def test_staged_only_edits_block_cleanup(self):
        plan = self.plan()
        path = self.folder / '.gitignore'
        original = path.read_bytes()
        path.write_text('staged only')
        self.git(self.folder, 'add', '.gitignore')
        path.write_bytes(original)
        with self.assertRaisesRegex(ValueError, 'Uncommitted'):
            self.finish(plan)
        self.assertEqual(self.git(self.folder, 'show', ':.gitignore'), 'staged only')
        self.assertEqual(path.read_bytes(), original)

    def test_nested_git_directory_and_gitfile_block_cleanup(self):
        plan = self.plan()
        nested = self.folder / 'exports' / '.git'
        nested.mkdir(parents=True)
        (nested / 'private').write_text('keep')
        with self.assertRaisesRegex(ValueError, 'Nested Git metadata'):
            self.finish(plan, ack=True)
        self.assertEqual((nested / 'private').read_text(), 'keep')
        nested.rename(nested.with_name('saved'))
        nested.write_text('gitdir: ../missing\n')
        with self.assertRaisesRegex(ValueError, 'Nested Git metadata'):
            self.plan()

    def test_ignored_symlink_does_not_follow_external_git_metadata(self):
        (self.folder / 'exports').mkdir()
        (self.folder / 'exports/external').symlink_to(self.primary, target_is_directory=True)
        plan = self.plan()
        self.assertEqual(plan['count'], 1)
        self.finish(plan, ack=True)
        self.assertTrue((self.primary / '.git').is_dir())
        self.assertFalse(self.folder.exists())

    def test_home_worktree_directory_matches_new_task(self):
        home = self.root.parent
        folder = home / cleanup.project_name(self.primary) / 'fix-login'
        folder.parent.mkdir()
        self.git(self.primary, 'worktree', 'move', str(self.folder), str(folder))
        (home / 'settings.json').write_text(json.dumps({'worktrees': {'directory': '~'}}))
        result = subprocess.run([sys.executable, '-I', MOD / 'cleanup.py', home, folder, '{"action":"preview"}'],
                                text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['branch'], 'fix/login')

    def test_untracked_tracked_and_hidden_edits_block_cleanup(self):
        plan = self.plan()
        (self.folder / 'new').touch()
        with self.assertRaisesRegex(ValueError, 'Uncommitted'):
            self.finish(plan, action='prepare')
        (self.folder / 'new').unlink()
        (self.folder / '.gitignore').write_text('changed')
        with self.assertRaisesRegex(ValueError, 'Uncommitted'):
            self.finish(plan)
        self.git(self.folder, 'update-index', '--assume-unchanged', '.gitignore')
        with self.assertRaisesRegex(ValueError, 'skips checks'):
            self.finish(plan)
        self.assertTrue(self.folder.exists())

    def test_ignored_exports_and_env_require_current_acknowledgement(self):
        (self.folder / '.env').write_text('private')
        (self.folder / 'exports').mkdir()
        (self.folder / 'exports/data.zip').touch()
        plan = self.plan()
        self.assertEqual(plan['count'], 2)
        self.assertEqual(plan['examples'], ['.env', 'exports/data.zip'])
        self.assertNotIn('private', str(plan))
        with self.assertRaisesRegex(ValueError, 'ignored files'):
            self.finish(plan)
        (self.folder / '.env').write_text('changed')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.finish(plan, ack=True)
        self.finish(self.plan(), ack=True)
        self.assertFalse(self.folder.exists())

    def test_ignored_groups_keep_acknowledgement_and_show_other_files(self):
        (self.folder / 'node_modules/dist').mkdir(parents=True)
        dep = self.folder / 'node_modules/dist/dependency.js'
        dep.touch()
        plan = self.plan()
        self.assertEqual((plan['count'], plan['dependencies'], plan['builds']), (1, 1, 0))
        with self.assertRaisesRegex(ValueError, 'ignored files'):
            self.finish(plan)
        dep.write_text('changed')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.finish(plan, ack=True)
        (self.folder / 'exports/dist').mkdir(parents=True)
        (self.folder / 'exports/dist/app.js').touch()
        for i in range(6):
            (self.folder / f'exports/{i}.sqlite').touch()
        (self.folder / '.env').touch()
        plan = self.plan()
        self.assertEqual((plan['count'], plan['dependencies'], plan['builds']), (9, 1, 1))
        self.assertEqual(plan['examples'], ['.env', *(f'exports/{i}.sqlite' for i in range(6))])

    def test_grouped_secrets_and_exports_take_priority_without_double_counting(self):
        (self.folder / 'exports/dist').mkdir(parents=True)
        (self.folder / 'node_modules').mkdir()
        important = ['exports/dist/.env.local', 'exports/dist/backup.SQL', 'node_modules/data.sqlite']
        for name in important:
            (self.folder / name).touch()
        for i in range(47):
            (self.folder / f'exports/{i}.txt').touch()
        plan = self.plan()
        self.assertEqual((plan['count'], plan['dependencies'], plan['builds']), (50, 1, 2))
        self.assertFalse(plan['truncated'])
        (self.folder / 'exports/extra.txt').touch()
        plan = self.plan()
        self.assertTrue(plan['truncated'])
        self.assertEqual(len(plan['examples']), 50)
        self.assertEqual(plan['examples'][:3], important)

    def test_replaced_checkout_and_changed_commit_block_cleanup(self):
        plan = self.plan()
        self.git(self.primary, 'worktree', 'remove', str(self.folder))
        self.git(self.primary, 'worktree', 'add', str(self.folder), 'fix/login')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.finish(plan)
        plan = self.plan()
        self.git(self.folder, 'commit', '--allow-empty', '-m', 'late commit')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.finish(plan)
        self.assertTrue(self.folder.exists())

    def test_primary_unmanaged_and_locked_worktrees_block_cleanup(self):
        with self.assertRaises(ValueError):
            cleanup.inspect(self.primary, self.root)
        with self.assertRaises(ValueError):
            cleanup.inspect(self.folder, self.root / 'other')
        self.git(self.primary, 'worktree', 'lock', str(self.folder))
        with self.assertRaisesRegex(ValueError, 'unlocked'):
            self.plan()

    def test_change_when_closing_tabs_keeps_checkout(self):
        plan = self.plan()
        self.finish(plan, action='prepare')
        (self.folder / '.env').write_text('created on exit')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.finish(plan)
        self.assertEqual((self.folder / '.env').read_text(), 'created on exit')

    def test_read_only_parent_blocks_cleanup_before_any_files_are_removed(self):
        plan = self.plan()
        admin = Path(self.git(self.folder, 'rev-parse', '--absolute-git-dir'))
        for parent in (self.folder.parent, admin.parent):
            mode = parent.stat().st_mode
            parent.chmod(0o555)
            try:
                for action in ('preview', 'prepare', 'finish'):
                    with self.subTest(parent=parent, action=action), self.assertRaisesRegex(ValueError, 'read-only'):
                        self.finish(plan, action=action)
            finally:
                parent.chmod(mode)
            self.assertTrue((self.folder / '.gitignore').is_file())
            self.assertEqual(self.plan(), plan)

    def test_mounted_file_blocks_cleanup(self):
        encoded = os.fsencode(self.folder / '.gitignore').replace(b' ', rb'\040')
        info = b'15 1 8:1 /external ' + encoded + b' rw - ext4 /dev/test rw\n'
        with patch.object(cleanup, 'open', return_value=io.BytesIO(info), create=True):
            with self.assertRaisesRegex(ValueError, 'Unmount'):
                self.plan()

    def test_git_refusal_does_not_force_removal_or_delete_branch(self):
        plan = self.plan()
        original = cleanup.git

        def lock_before_remove(folder, *args):
            if args[:2] == ('worktree', 'remove'):
                self.assertEqual(args, ('worktree', 'remove', '--', str(self.folder)))
                original(self.primary, 'worktree', 'lock', str(self.folder))
            return original(folder, *args)

        with patch.object(cleanup, 'git', side_effect=lock_before_remove):
            with self.assertRaises(ValueError):
                self.finish(plan)
        self.assertEqual(self.git(self.folder, 'rev-parse', 'HEAD'), plan['head'])

    def test_changed_branch_after_removal_is_kept(self):
        plan = self.plan()
        original = cleanup.git

        def advance_after_remove(folder, *args):
            result = original(folder, *args)
            if args[:2] == ('worktree', 'remove'):
                self.git(folder, 'commit', '--allow-empty', '-m', 'new work')
                self.git(folder, 'branch', '-f', 'fix/login', 'HEAD')
            return result

        with patch.object(cleanup, 'git', side_effect=advance_after_remove):
            self.assertIn('Kept local branch', self.finish(plan))
        self.assertEqual(self.git(self.primary, 'rev-parse', 'fix/login'), self.git(self.primary, 'rev-parse', 'main'))
