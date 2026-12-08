import configparser
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
UNIT = ROOT / 'systemd/.config/systemd/user/noctalia-shell.service'
NIRI = ROOT / 'niri/.config/niri/config.kdl'
DESKTOP_PROFILE = ROOT / 'profiles/desktop'


def read_unit():
    parser = configparser.ConfigParser(strict=False, interpolation=None)
    parser.optionxform = str
    parser.read_string(UNIT.read_text())
    return parser


def startup_spawns(config):
    return re.findall(r'^spawn(?:-sh)?-at-startup .*$', config, re.MULTILINE)


class NoctaliaServiceTests(unittest.TestCase):
    def test_unit_restarts_with_a_working_start_limit(self):
        unit = read_unit()
        self.assertEqual(unit['Service']['ExecStart'], 'qs -c noctalia-shell')
        self.assertEqual(unit['Service']['Restart'], 'on-failure')
        restart_sec = int(unit['Service']['RestartSec'])
        burst = int(unit['Unit']['StartLimitBurst'])
        interval = int(unit['Unit']['StartLimitIntervalSec'])
        # The limit only trips if `burst` restarts can fit inside the interval.
        self.assertLess(restart_sec * burst, interval)

    def test_unit_is_bound_to_the_graphical_session(self):
        unit = read_unit()['Unit']
        for key in ('PartOf', 'After', 'Requisite'):
            self.assertEqual(unit[key], 'graphical-session.target', key)

    def test_niri_starts_the_service_instead_of_qs(self):
        spawns = startup_spawns(NIRI.read_text())
        direct = [
            step for line in spawns for step in line.split('; ')
            if 'systemctl' not in step and re.search(r'\bqs\b.*noctalia-shell', step)
        ]
        self.assertFalse(direct, 'qs must run as noctalia-shell.service, not a direct niri spawn')
        session = [line for line in spawns if 'noctalia-shell.service' in line]
        self.assertEqual(len(session), 1)
        steps = session[0].rstrip('"').split('; ')

        def index(fragment):
            found = next((i for i, step in enumerate(steps) if fragment in step), None)
            self.assertIsNotNone(found, f'session spawn has no step with {fragment!r}')
            return found

        anchor = index('start niri-session-anchor.service')
        portal = index('xdg-desktop-portal.service')
        reset = index('reset-failed noctalia-shell.service')
        shell = index('restart noctalia-shell.service')
        self.assertTrue(steps[portal].startswith('timeout '), 'cap the portal restart wait')
        self.assertLess(anchor, shell)
        self.assertLess(portal, shell)
        self.assertLess(reset, shell)

    def test_niri_environment_reaches_the_service(self):
        config = NIRI.read_text()
        block = re.search(r'^environment \{(.*?)^\}', config, re.MULTILINE | re.DOTALL)
        self.assertIsNotNone(block, 'niri config has no environment {} block')
        names = set(re.findall(r'^\s*([A-Z_][A-Z0-9_]*) ', block.group(1), re.MULTILINE))
        self.assertIn('QT_QPA_PLATFORM', names)
        session = next(
            (line for line in startup_spawns(config) if 'noctalia-shell.service' in line),
            None,
        )
        self.assertIsNotNone(session, 'no startup spawn starts noctalia-shell.service')
        update = next(
            (step for step in session.split('; ')
             if 'dbus-update-activation-environment --systemd' in step),
            None,
        )
        self.assertIsNotNone(update, 'session spawn does not push env with --systemd')
        imported = {token.strip('"') for token in update.split('--systemd', 1)[1].split()}
        self.assertLessEqual(names, imported, 'import every niri environment {} variable')

    def test_desktop_profile_links_the_unit_with_niri(self):
        # niri only starts the bar through noctalia-shell.service, so linking
        # niri without systemd would leave the session with no bar.
        packages = {
            line.split('#', 1)[0].strip()
            for line in DESKTOP_PROFILE.read_text().splitlines()
        }
        self.assertLessEqual({'niri', 'systemd'}, packages)


if __name__ == '__main__':
    unittest.main()
