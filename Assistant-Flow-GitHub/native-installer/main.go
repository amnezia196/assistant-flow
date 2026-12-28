package main

import (
	"encoding/json"
	"fmt"
	"os"
	"runtime"
)

func main() {
	runtime.LockOSThread()
	// Noninteractive entry is only used by test fixtures and automated packaging checks.
	if len(os.Args) == 3 && os.Args[1] == "--install-to" {
		r, err := install(os.Args[2], bundled)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		_ = json.NewEncoder(os.Stdout).Encode(r)
		return
	}
	_, version, err := validatePayload(bundled)
	if err != nil {
		showError(err.Error())
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		showError("Не удалось определить домашнюю папку.")
		return
	}
	vaults, err := discoverVaults(registryLocation(runtime.GOOS, home, os.Getenv("APPDATA")))
	if err != nil {
		showError(err.Error())
		return
	}
	i := chooseVault(vaults, version)
	if i < 0 {
		return
	}
	for {
		running, err := obsidianRunning()
		if err != nil {
			showError("Не удалось проверить, закрыт ли Obsidian. Закройте приложение полностью и запустите установщик снова.\n\n" + err.Error())
			return
		}
		if !running {
			break
		}
		if !retryAfterClose() {
			return
		}
	}
	r, err := install(vaults[i].Path, bundled)
	if err != nil {
		showError(err.Error())
		return
	}
	message := "Assistant Flow " + r.Version + " установлен.\n\nХранилище: " + r.Path + "\n\n1. Откройте Obsidian.\n2. В Настройки → Сторонние плагины разрешите сторонние плагины, если Obsidian попросит.\n3. Убедитесь, что Assistant Flow включён. Панель откроется автоматически."
	if r.Warning != "" {
		message += "\n\n" + r.Warning
	}
	showSuccess(message)
}
