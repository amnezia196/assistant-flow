#!/bin/bash
# Optional script installer. The native macOS app does not require Python.
set -u
AF_HERE="$(cd "$(dirname "$0")" && pwd)"
AF_RESULT=0
if ! command -v python3 >/dev/null 2>&1; then
  printf '%s\n' 'Для этого резервного скрипта нужен Python 3.' 'Используйте готовое приложение установщика для Mac или ручную установку из README.'
  AF_RESULT=1
elif [ ! -f "$AF_HERE/scripts/install_plugin.py" ]; then
  printf '%s\n' 'Не найден scripts/install_plugin.py. Полностью распакуйте архив перед установкой.'
  AF_RESULT=1
else
  python3 "$AF_HERE/scripts/install_plugin.py" --source-root "$AF_HERE" "$@" || AF_RESULT=$?
fi
if [ -t 0 ]; then
  printf '\n%s' 'Нажмите Enter, чтобы закрыть окно… '
  IFS= read -r AF_UNUSED || true
fi
exit "$AF_RESULT"
