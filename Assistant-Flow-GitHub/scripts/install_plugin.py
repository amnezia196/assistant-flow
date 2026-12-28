#!/usr/bin/env python3
"""Optional script installer: Python 3.8+, no packages.

Only three plugin assets are replaced. Activation stays in Obsidian's UI.
"""
import argparse
import json
import os
import re
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

PLUGIN_ID = "assistant-flow"
ASSETS = ("main.js", "manifest.json", "styles.css")


class InstallError(Exception):
    pass


def load_payload(source_root):
    root = Path(source_root).resolve()
    candidates = (root / PLUGIN_ID, root / "dist" / PLUGIN_ID)
    source = next((p for p in candidates if p.is_dir()), None)
    if source is None:
        raise InstallError("Не найдены готовые файлы плагина. Полностью распакуйте архив.")
    payload = {}
    for name in ASSETS:
        path = source / name
        if path.is_symlink() or not path.is_file():
            raise InstallError("В архиве отсутствует обычный файл: " + name)
        payload[name] = path.read_bytes()
        if not payload[name]:
            raise InstallError("В архиве пустой файл: " + name)
    try:
        manifest = json.loads(payload["manifest.json"].decode("utf-8-sig"))
    except (UnicodeError, ValueError) as exc:
        raise InstallError("Повреждён manifest.json; скачайте архив заново.") from exc
    if not isinstance(manifest, dict) or manifest.get("id") != PLUGIN_ID:
        raise InstallError("Этот архив содержит другой плагин.")
    version = manifest.get("version")
    if not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][\w.-]+)?", version):
        raise InstallError("В manifest.json отсутствует корректная версия.")
    return payload, version


def registry_location(platform=None, user_home=None):
    platform = platform or sys.platform
    user_home = Path(user_home) if user_home is not None else Path.home()
    if platform == "win32":
        roaming = Path(os.environ.get("APPDATA") or user_home / "AppData" / "Roaming")
        return roaming / "obsidian" / "obsidian.json"
    if platform == "darwin":
        return user_home / "Library" / "Application Support" / "obsidian" / "obsidian.json"
    return user_home / ".config" / "obsidian" / "obsidian.json"


def _absolute_existing_directory(value):
    if not isinstance(value, str) or not value.strip():
        return None
    candidate = Path(value)
    if not candidate.is_absolute() or not candidate.is_dir():
        return None
    resolved = candidate.resolve()
    if resolved == Path(resolved.anchor):
        return None
    return resolved


def discover_vaults(registry_path):
    try:
        data = json.loads(Path(registry_path).read_text(encoding="utf-8-sig"))
    except FileNotFoundError as exc:
        raise InstallError("Откройте хранилище в Obsidian хотя бы один раз, затем закройте приложение и повторите установку.") from exc
    except (OSError, ValueError) as exc:
        raise InstallError("Не удалось прочитать список хранилищ Obsidian.") from exc
    items = data.get("vaults") if isinstance(data, dict) else None
    if not isinstance(items, dict):
        raise InstallError("Некорректный список хранилищ Obsidian.")
    vaults, seen = [], set()
    for item in items.values():
        if not isinstance(item, dict):
            continue
        path = _absolute_existing_directory(item.get("path"))
        if path is None:
            continue
        key = os.path.normcase(str(path))
        if key in seen:
            continue
        seen.add(key)
        timestamp = item.get("ts", 0)
        if not isinstance(timestamp, (int, float)):
            timestamp = 0
        vaults.append({"path": path, "open": item.get("open") is True, "ts": timestamp})
    vaults.sort(key=lambda v: (not v["open"], -v["ts"], str(v["path"])))
    if not vaults:
        raise InstallError("Не найдено доступное хранилище. Сначала откройте нужное хранилище в Obsidian.")
    return vaults


def choose_vault(vaults, read=input, write=print):
    if len(vaults) == 1:
        return vaults[0]["path"]
    write("Найдено несколько хранилищ. Выберите номер:")
    for index, vault in enumerate(vaults, 1):
        write("{}. {}".format(index, vault["path"]))
    try:
        index = int(read("Номер хранилища (пусто — отмена): ").strip())
    except (ValueError, EOFError) as exc:
        raise InstallError("Установка отменена: хранилище не выбрано.") from exc
    if index < 1 or index > len(vaults):
        raise InstallError("Неверный номер хранилища. Ничего не установлено.")
    return vaults[index - 1]["path"]


def validate_destination(vault_path):
    vault = _absolute_existing_directory(str(vault_path))
    if vault is None:
        raise InstallError("Хранилище должно быть существующей папкой с абсолютным путём.")
    config = vault / ".obsidian"
    if not config.is_dir():
        raise InstallError("В хранилище нет стандартной папки .obsidian. Откройте его в Obsidian; при своей папке настроек используйте ручную установку.")
    plugins = config / "plugins"
    target = plugins / PLUGIN_ID
    for path in (config, plugins, target, target / ".backups"):
        if path.is_symlink() or (path.exists() and not path.is_dir()):
            raise InstallError("Папка назначения содержит ссылку или имеет неверный тип: " + str(path))
    for name in ASSETS:
        path = target / name
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise InstallError("Нельзя безопасно заменить файл: " + str(path))
    return target


def atomic_write(path, data):
    descriptor, temporary = tempfile.mkstemp(prefix=".assistant-flow-", dir=str(path.parent))
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def install_payload(payload, vault_path, writer=atomic_write):
    if set(payload) != set(ASSETS) or any(not isinstance(payload[n], bytes) or not payload[n] for n in ASSETS):
        raise InstallError("Неполный комплект файлов. Ничего не установлено.")
    target = validate_destination(vault_path)
    previous = {name: (target / name).read_bytes() if (target / name).exists() else None for name in ASSETS}
    target.mkdir(parents=True, exist_ok=True)
    backup = None
    if any(value is not None for value in previous.values()):
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid4().hex[:8]
        backup = target / ".backups" / stamp
        backup.mkdir(parents=True, exist_ok=False)
        for name, old in previous.items():
            if old is not None:
                atomic_write(backup / name, old)
    written = []
    try:
        for name in ASSETS:
            writer(target / name, payload[name])
            written.append(name)
    except OSError as exc:
        rollback_errors = []
        for name in reversed(written):
            try:
                if previous[name] is None:
                    (target / name).unlink()
                else:
                    atomic_write(target / name, previous[name])
            except OSError:
                rollback_errors.append(name)
        if rollback_errors:
            raise InstallError("Запись прервана; резервная копия находится в {}. Не удалось восстановить: {}".format(backup, ", ".join(rollback_errors))) from exc
        raise InstallError("Не удалось записать файлы. Предыдущая версия сохранена; закройте Obsidian и повторите установку.") from exc
    return target, backup


def main(argv=None):
    parser = argparse.ArgumentParser(description="Установка Assistant Flow в существующее хранилище Obsidian")
    parser.add_argument("--source-root", type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument("--registry", type=Path, default=None)
    parser.add_argument("--vault", type=Path, default=None, help="Явно выбранное хранилище, без интерактивного выбора")
    parser.add_argument("--check", action="store_true", help="Только проверка файлов и папки; ничего не записывать")
    args = parser.parse_args(argv)
    try:
        payload, version = load_payload(args.source_root)
        vault = args.vault or choose_vault(discover_vaults(args.registry or registry_location()))
        validate_destination(vault)
        print("Assistant Flow {}\nХранилище: {}".format(version, vault))
        if args.check:
            print("Проверка пройдена. Файлы не изменены.")
            return 0
        if args.vault is None:
            try:
                answer = input("Закройте Obsidian. Нажмите Enter для установки или введите q для отмены: ").strip()
            except EOFError:
                answer = "q"
            if answer:
                print("Установка отменена.")
                return 1
        target, backup = install_payload(payload, vault)
        print("\nУстановлено: {}".format(target))
        if backup:
            print("Предыдущие файлы сохранены: {}".format(backup))
        print("Откройте Obsidian → Настройки → Сторонние плагины и включите Assistant Flow.")
        return 0
    except (InstallError, OSError) as exc:
        print("Ошибка установки: {}".format(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
