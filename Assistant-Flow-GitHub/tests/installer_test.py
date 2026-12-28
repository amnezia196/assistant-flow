"""Filesystem and command-line regression checks for the optional installer.

Uses isolated temporary vaults. It never reads an actual Obsidian vault.
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('af_installer', ROOT / 'scripts' / 'install_plugin.py')
installer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(installer)


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='assistant-flow-тест ')
        self.base = Path(self.temp.name)
        self.payload = {
            'main.js': b'module.exports = class Example {};\n',
            'manifest.json': json.dumps({'id': 'assistant-flow', 'version': '0.2.1'}).encode(),
            'styles.css': b'.assistant-flow { color: inherit; }\n',
        }

    def tearDown(self):
        self.temp.cleanup()

    def source(self, layout='repository'):
        root = self.base / ('исходники с пробелами ' + layout)
        folder = root / ('dist/assistant-flow' if layout == 'repository' else 'assistant-flow')
        folder.mkdir(parents=True)
        for name, value in self.payload.items():
            (folder / name).write_bytes(value)
        return root, folder

    def vault(self, name='Мои заметки'):
        path = self.base / name
        (path / '.obsidian').mkdir(parents=True)
        return path

    def registry(self, entries):
        path = self.base / 'obsidian.json'
        path.write_text(json.dumps({'vaults': entries}), encoding='utf-8-sig')
        return path

    def test_payload_found_in_repository_and_distribution(self):
        for layout in ('repository', 'distribution'):
            with self.subTest(layout=layout):
                root, _ = self.source(layout)
                payload, version = installer.load_payload(root)
                self.assertEqual(payload, self.payload)
                self.assertEqual(version, '0.2.1')

    def test_missing_asset_fails_before_destination_is_created(self):
        root, source = self.source()
        (source / 'styles.css').unlink()
        vault = self.vault()
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/install_plugin.py'), '--source-root', str(root), '--vault', str(vault)], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((vault / '.obsidian/plugins').exists())

    def test_wrong_plugin_manifest_rejected_before_destination_is_created(self):
        root, source = self.source()
        (source / 'manifest.json').write_text('{"id":"another-plugin","version":"1.0.0"}')
        vault = self.vault()
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/install_plugin.py'), '--source-root', str(root), '--vault', str(vault)], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((vault / '.obsidian/plugins').exists())

    def test_registry_skips_invalid_paths_and_deduplicates(self):
        a, b = self.vault('А'), self.vault('Б')
        reg = self.registry({'a': {'path': str(a), 'open': False, 'ts': 500}, 'duplicate': {'path': str(a)}, 'b': {'path': str(b), 'open': True, 'ts': 1}, 'empty': {'path': ''}, 'relative': {'path': '.'}, 'root': {'path': a.anchor}, 'absent': {'path': str(self.base/'absent')}, 'notdict': 12})
        got = installer.discover_vaults(reg)
        self.assertEqual([v['path'] for v in got], [b, a])

    def test_corrupt_registry_fails_without_writes(self):
        reg = self.base / 'broken.json'
        reg.write_text('{no')
        with self.assertRaises(installer.InstallError):
            installer.discover_vaults(reg)
        self.assertEqual(list(self.base.iterdir()), [reg])

    def test_multiple_vaults_requires_explicit_choice_even_when_one_is_open(self):
        a, b = self.vault('A'), self.vault('B')
        got = installer.choose_vault([{'path': a, 'open': True}, {'path': b, 'open': False}], read=lambda _: '2', write=lambda _: None)
        self.assertEqual(got, b)
        for invalid in ('', '0', '-1', '3', 'abc'):
            with self.subTest(invalid=invalid), self.assertRaises(installer.InstallError):
                installer.choose_vault([{'path': a}, {'path': b}], read=lambda _: invalid, write=lambda _: None)

    def test_fresh_install_preserves_notes_other_plugins_and_activation(self):
        vault = self.vault()
        note = vault / 'Заметка.md'
        note.write_text('- [ ] Оставить как есть\n')
        activation = vault / '.obsidian/community-plugins.json'
        activation.write_text('["other-plugin"]')
        other = vault / '.obsidian/plugins/other-plugin/data.json'
        other.parent.mkdir(parents=True)
        other.write_text('{"unchanged":true}')
        target, backup = installer.install_payload(self.payload, vault)
        self.assertIsNone(backup)
        for name in installer.ASSETS:
            self.assertEqual((target/name).read_bytes(), self.payload[name])
        self.assertEqual(note.read_text(), '- [ ] Оставить как есть\n')
        self.assertEqual(activation.read_text(), '["other-plugin"]')
        self.assertEqual(other.read_text(), '{"unchanged":true}')

    def test_reinstall_creates_recoverable_backup_and_keeps_plugin_settings(self):
        vault = self.vault()
        target, _ = installer.install_payload(self.payload, vault)
        data = target / 'data.json'
        data.write_text('{"days":30}')
        upgraded = dict(self.payload, **{'main.js': b'new plugin\n'})
        _, backup = installer.install_payload(upgraded, vault)
        self.assertIsNotNone(backup)
        self.assertEqual((backup/'main.js').read_bytes(), self.payload['main.js'])
        self.assertEqual((target/'main.js').read_bytes(), b'new plugin\n')
        self.assertEqual(data.read_text(), '{"days":30}')
        _, later = installer.install_payload(upgraded, vault)
        self.assertNotEqual(backup, later)
        self.assertTrue((backup/'main.js').exists())

    def test_partial_write_failure_rolls_back_old_files(self):
        vault = self.vault()
        target, _ = installer.install_payload(self.payload, vault)
        updated = {key: value+b'\n' for key, value in self.payload.items()}
        calls = []
        def fail_second(path, data):
            calls.append(path)
            if len(calls) == 2:
                raise OSError('simulated locked file')
            installer.atomic_write(path, data)
        with self.assertRaises(installer.InstallError):
            installer.install_payload(updated, vault, writer=fail_second)
        for name in installer.ASSETS:
            self.assertEqual((target/name).read_bytes(), self.payload[name])

    def test_absent_standard_config_does_not_create_new_configuration(self):
        vault = self.base / 'custom vault'
        (vault / '.my-config').mkdir(parents=True)
        with self.assertRaises(installer.InstallError):
            installer.install_payload(self.payload, vault)
        self.assertFalse((vault/'.obsidian').exists())

    def test_symlinked_destination_is_not_followed(self):
        vault = self.vault()
        outside = self.base / 'outside'
        outside.mkdir()
        (vault/'.obsidian/plugins').symlink_to(outside, target_is_directory=True)
        with self.assertRaises(installer.InstallError):
            installer.install_payload(self.payload, vault)
        self.assertEqual(list(outside.iterdir()), [])

    def test_explicit_vault_cli_handles_spaces_and_cyrillic(self):
        root, _ = self.source()
        vault = self.vault()
        result = subprocess.run([sys.executable, str(ROOT/'scripts/install_plugin.py'), '--source-root', str(root), '--vault', str(vault)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((vault/'.obsidian/plugins/assistant-flow/main.js').read_bytes(), self.payload['main.js'])

    def test_check_only_does_not_create_plugin_directory(self):
        root, _ = self.source()
        vault = self.vault()
        result = subprocess.run([sys.executable, str(ROOT/'scripts/install_plugin.py'), '--source-root', str(root), '--vault', str(vault), '--check'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((vault/'.obsidian/plugins').exists())

    def test_macos_launcher_keeps_stdin_for_selection(self):
        root, _ = self.source()
        first, second = self.vault('Первое'), self.vault('Второе')
        reg = self.registry({'a': {'path': str(first), 'open': True}, 'b': {'path': str(second), 'open': False}})
        result = subprocess.run(['bash', str(ROOT/'install-macos.command'), '--source-root', str(root), '--registry', str(reg)], input='2\n\n', capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout+result.stderr)
        self.assertFalse((first/'.obsidian/plugins').exists())
        self.assertEqual((second/'.obsidian/plugins/assistant-flow/main.js').read_bytes(), self.payload['main.js'])


if __name__ == '__main__':
    unittest.main()
