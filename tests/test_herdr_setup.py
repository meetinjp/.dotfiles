import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts.herdr import first_run, provision


class HerdrSetupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='herdr setup ')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_keymap_merge_preserves_all_other_shortcuts(self):
        keys = self.root / 'keys.json'
        keys.write_text('{"global":{"alt-1":"space.select:1"},"terminal":{"ctrl-v":"paste"}}')
        first_run.bind_shortcut(keys)
        before = keys.read_bytes()
        first_run.bind_shortcut(keys)
        self.assertEqual(keys.read_bytes(), before)
        self.assertEqual(json.loads(before), {
            'global': {'alt-1': 'space.select:1', 'ctrl-shift-a': 'mod.open:new-task'},
            'terminal': {'ctrl-v': 'paste'},
        })

    def test_conflicting_shortcut_is_preserved(self):
        keys = self.root / 'keys.json'
        original = '{"global":{"ctrl-shift-a":"app.help"}}'
        keys.write_text(original)
        with self.assertRaises(ValueError):
            first_run.bind_shortcut(keys)
        self.assertEqual(keys.read_text(), original)

    def test_project_picker_only_changes_spaces_and_the_accounts_layout_shortcut(self):
        layout = self.root / 'layouts/main-accounts.json'
        layout.parent.mkdir()
        layout.write_text(json.dumps({'children': [{'children': [
            {'id': 'spaces', 'content': {'mod': 'sheet-side', 'props': {'part': 'spaces'}}},
            {'id': 'agents', 'content': {'mod': 'sheet-side'}},
        ]}, {'id': 'takt', 'content': {'mod': 'takt'}}]}))
        keys = self.root / 'keys.json'
        keys.write_text('{"global":{"ctrl-shift-n":"space.new"}}')
        panel = self.root / 'mods/project-side'
        panel.mkdir(parents=True)
        (panel / 'mod.json').write_text('{"cloned_from":{"name":"sheet-side"}}')
        with patch.object(first_run, 'CONFIG', self.root), patch.object(first_run, 'app'), \
                patch.object(first_run.subprocess, 'run') as command:
            command.return_value.returncode = 0  # Already patched.
            first_run.project_sidebar()
            first_run.project_sidebar()
        sidebar, takt = json.loads(layout.read_text())['children']
        spaces, agents = sidebar['children']
        self.assertEqual(spaces['content'], {'mod': 'project-side', 'props': {'part': 'spaces'}})
        self.assertEqual(agents['content']['mod'], 'sheet-side')
        self.assertEqual(takt['content']['mod'], 'takt')
        self.assertEqual(json.loads(keys.read_text()), {
            'global': {'ctrl-shift-n': 'space.new'},
            'layout:main-accounts': {'ctrl-shift-n': 'project-side.new'},
        })

    def test_failed_setup_keeps_retry_marker(self):
        pending = self.root / 'dotfiles.pending'
        pending.touch()
        with patch.object(first_run, 'CONFIG', self.root), patch.object(first_run, 'configure') as run:
            run.side_effect = ValueError()
            with self.assertRaises(ValueError):
                first_run.main()
            self.assertTrue(pending.exists())
            run.side_effect = None
            first_run.main()
            self.assertFalse(pending.exists())
            self.assertTrue((self.root / 'dotfiles.done').exists())

    def test_unverified_download_never_extracted(self):
        (self.root / 'tool.tar.gz').write_text('wrong content')
        with patch.object(provision.subprocess, 'run') as command:
            with self.assertRaisesRegex(ValueError, 'Checksum mismatch'):
                provision.unpack(self.root / 'tool', ('https://example.invalid/tool', '0' * 64))
            command.assert_called_once()
            self.assertEqual(command.call_args.args[0][0], 'curl')

    def test_conflicts_before_install_and_repeat_install(self):
        target = self.root / 'bin/program'
        source = self.root / 'source'
        source.write_text('managed')
        source.chmod(0o755)
        plan = provision.Plan()
        plan.add(target, source)
        with self.assertRaises(ValueError):
            plan.link(source, target)
        self.assertFalse(target.exists())
        plan.apply()
        self.assertTrue(target.stat().st_mode & 0o100)
        again = provision.Plan()
        again.add(target, source)
        self.assertFalse(again.files)
        target.write_text('mine')
        with self.assertRaises(ValueError):
            again.add(target, source)
        self.assertEqual(target.read_text(), 'mine')

    def test_desktop_exec_quotes_spaces_and_escapes_field_codes(self):
        self.assertIn('Exec="/home/a b/%%u/start"', provision.desktop_entry('/home/a b/%u/start'))

    def test_accounts_uses_a_private_copy_and_keeps_layout_edits(self):
        main = self.root / 'main.json'
        original = '{"type":"row","children":[{"id":"sidebar"}]}'
        main.write_text(original)
        with patch.object(first_run, 'app', return_value='herdr-app 0.1.21'):
            first_run.accounts_layout(self.root)
        self.assertEqual(main.read_text(), original)
        clone = self.root / 'main-accounts.json'
        sidebar, panel = json.loads(clone.read_text())['children']
        self.assertEqual(sidebar['id'], 'sidebar')
        self.assertEqual(panel['content']['props'], {'view': 'accounts', 'docked': True})
        clone.write_text('{"custom":true}')
        first_run.accounts_layout(self.root)
        self.assertEqual(clone.read_text(), '{"custom":true}')

    def test_dashboard_uses_a_private_clone_and_preserves_other_shortcuts(self):
        keys = self.root / 'keys.json'
        keys.write_text('{"global":{"ctrl-shift-d":"app.help"}}')
        panel = self.root / 'mods/agent-dashboard'
        panel.mkdir(parents=True)
        manifest = panel / 'mod.json'
        manifest.write_text('{}')
        with patch.object(first_run, 'CONFIG', self.root), patch.object(first_run, 'app') as app, \
                patch.object(first_run.subprocess, 'run') as command:
            with self.assertRaisesRegex(ValueError, 'unrelated mod'):
                first_run.bind_dashboard()
            command.assert_not_called()
            manifest.write_text('{"cloned_from":{"name":"agents"}}')
            command.return_value.returncode = 0
            with self.assertRaisesRegex(ValueError, 'ctrl-shift-d'):
                first_run.bind_dashboard()
            self.assertEqual(json.loads(keys.read_text())['global']['ctrl-shift-d'], 'app.help')
            keys.write_text('{"global":{"alt-1":"space.select:1"}}')
            first_run.bind_dashboard()
            app.assert_called_with('check', panel)
            self.assertEqual(json.loads(keys.read_text())['global'], {
                'alt-1': 'space.select:1', 'ctrl-shift-d': 'mod.open:agent-dashboard',
            })

    def test_monitor_binds_on_demand_without_opening_a_space(self):
        keys = self.root / 'keys.json'
        keys.write_text('{"global":{"alt-1":"space.select:1"}}')
        with patch.object(first_run, 'CONFIG', self.root), patch.object(first_run, 'app') as app:
            first_run.bind_monitor()
            app.assert_called_once_with('check', self.root / 'mods/monitor')
            self.assertEqual(json.loads(keys.read_text())['global'], {
                'alt-1': 'space.select:1', 'ctrl-shift-m': 'mod.open:monitor',
            })
            original = '{"global":{"ctrl-shift-m":"app.help"}}'
            keys.write_text(original)
            with self.assertRaises(ValueError):
                first_run.bind_monitor()
            self.assertEqual(keys.read_text(), original)

    def test_unknown_abtop_build_is_preserved(self):
        binary = self.root / 'abtop'
        binary.write_text('unknown build')
        binary.chmod(0o755)
        with patch.object(provision, 'BIN', self.root), patch.object(
                provision, 'SHARE', self.root / 'share'):
            with self.assertRaisesRegex(ValueError, 'unknown abtop'):
                provision.monitor(provision.Plan(), self.root)
        self.assertEqual(binary.read_text(), 'unknown build')
