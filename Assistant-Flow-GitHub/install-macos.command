#!/bin/bash
# Assistant Flow: installs into a vault discovered from Obsidian configuration.
# No need to enter the vault path. Notes and plugin settings are not modified.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
if ! command -v python3 >/dev/null 2>&1; then
  echo 'Не найден Python 3. Установите плагин вручную по README.md.'
  exit 1
fi
python3 - "$HERE" <<'PY'
import json
import pathlib
import shutil
import sys

root = pathlib.Path(sys.argv[1])
config_file = pathlib.Path.home() / 'Library' / 'Application Support' / 'obsidian' / 'obsidian.json'
if not config_file.is_file():
    print(f'Не найден список хранилищ Obsidian: {config_file}')
    sys.exit(1)
try:
    config = json.loads(config_file.read_text(encoding='utf-8'))
except (OSError, json.JSONDecodeError) as exc:
    print(f'Ошибка чтения конфигурации Obsidian: {exc}')
    sys.exit(1)
vaults = [v for v in config.get('vaults', {}).values() if isinstance(v, dict) and pathlib.Path(v.get('path', '/nonexistent')).is_dir()]
if not vaults:
    print('Нет доступных хранилищ. Используйте ручную установку по README.md.')
    sys.exit(1)
active = [v for v in vaults if v.get('open')]
if len(vaults) == 1:
    vault = vaults[0]
elif len(active) == 1:
    vault = active[0]
else:
    print('Найдено несколько хранилищ. Укажите номер (путь вводить не нужно):')
    for i, v in enumerate(vaults, 1):
        print(f'{i}. {v["path"]}')
    try:
        index = int(input('Номер хранилища: '))
        vault = vaults[index - 1] if 1 <= index <= len(vaults) else None
    except (ValueError, EOFError):
        vault = None
    if vault is None:
        print('Некорректный номер.')
        sys.exit(1)
target = pathlib.Path(vault['path']) / '.obsidian' / 'plugins' / 'assistant-flow'
target.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'manifest.json', 'styles.css'):
    shutil.copy2(root / 'assistant-flow' / name, target / name)
print(f'\nAssistant Flow установлен: {target}')
print('Перезапустите Obsidian и включите Assistant Flow в Настройки → Сторонние плагины.')
PY
