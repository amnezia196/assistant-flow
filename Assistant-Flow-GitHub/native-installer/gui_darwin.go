//go:build darwin

package main

import (
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

func runAppleDialog(script string, arguments ...string) (string, error) {
	// User-visible strings are argv values, never interpolated into AppleScript.
	args := append([]string{"-e", script, "--"}, arguments...)
	output, err := exec.Command("/usr/bin/osascript", args...).CombinedOutput()
	text := strings.TrimSpace(string(output))
	if err != nil {
		return "", fmt.Errorf("не удалось открыть системный диалог: %w; %s", err, text)
	}
	return text, nil
}

func chooseVault(vaults []Vault, version string) int {
	if len(vaults) == 0 {
		return -1
	}
	if len(vaults) == 1 {
		const script = `on run argv
activate
try
set messageText to "Установить Assistant Flow " & item 1 of argv & " в это хранилище?" & return & return & item 2 of argv & return & return & "Перед установкой полностью закройте Obsidian (Command + Q)."
display dialog messageText with title "Assistant Flow — установка" buttons {"Отмена", "Установить"} default button "Установить" cancel button "Отмена" with icon note
return "INSTALL"
on error number -128
return "CANCEL"
end try
end run`
		choice, err := runAppleDialog(script, version, vaults[0].Path)
		if err != nil {
			showError(err.Error())
			return -1
		}
		if choice == "INSTALL" {
			return 0
		}
		return -1
	}
	const script = `on run argv
activate
try
set installerVersion to item 1 of argv
set vaultChoices to items 2 thru -1 of argv
set selectedVault to choose from list vaultChoices with title "Assistant Flow — выбор хранилища" with prompt ("Assistant Flow " & installerVersion & return & "Выберите хранилище. Перед установкой закройте Obsidian (Command + Q).") default items {item 1 of vaultChoices} OK button name "Установить" cancel button name "Отмена" without multiple selections allowed
if selectedVault is false then return "CANCEL"
set selectedText to item 1 of selectedVault
repeat with itemIndex from 1 to count of vaultChoices
if item itemIndex of vaultChoices is equal to selectedText then return itemIndex as text
end repeat
return "CANCEL"
on error number -128
return "CANCEL"
end try
end run`
	args := []string{version}
	for index, vault := range vaults {
		args = append(args, fmt.Sprintf("%d. %s", index+1, vault.Path))
	}
	choice, err := runAppleDialog(script, args...)
	if err != nil {
		showError(err.Error())
		return -1
	}
	if choice == "CANCEL" {
		return -1
	}
	index, err := strconv.Atoi(choice)
	if err != nil || index < 1 || index > len(vaults) {
		showError("Не удалось определить выбранное хранилище. Установка отменена.")
		return -1
	}
	return index - 1
}

func showError(message string) {
	const script = `on run argv
activate
try
display dialog (item 1 of argv) with title "Assistant Flow — ошибка" buttons {"OK"} default button "OK" with icon stop
on error number -128
return "CANCEL"
end try
end run`
	_, _ = runAppleDialog(script, message)
}

func showSuccess(message string) {
	const script = `on run argv
activate
try
display dialog (item 1 of argv) with title "Assistant Flow — готово" buttons {"OK"} default button "OK" with icon note
on error number -128
return "CANCEL"
end try
end run`
	_, _ = runAppleDialog(script, message)
}

func obsidianRunning() (bool, error) {
	_, err := exec.Command("/usr/bin/pgrep", "-x", "Obsidian").Output()
	if err == nil {
		return true, nil
	}
	var exitError *exec.ExitError
	if errors.As(err, &exitError) && exitError.ExitCode() == 1 {
		return false, nil
	}
	return false, fmt.Errorf("не удалось проверить процесс Obsidian: %w", err)
}

func retryAfterClose() bool {
	const script = `on run argv
activate
try
display dialog (item 1 of argv) with title "Assistant Flow — закройте Obsidian" buttons {"Отмена", "Проверить снова"} default button "Проверить снова" cancel button "Отмена" with icon note
return "RETRY"
on error number -128
return "CANCEL"
end try
end run`
	message := "Obsidian сейчас запущен.\n\nПолностью закройте его сочетанием Command + Q, затем нажмите «Проверить снова».\n\nУстановщик не закрывает приложения самостоятельно."
	choice, err := runAppleDialog(script, message)
	if err != nil {
		showError(err.Error())
		return false
	}
	return choice == "RETRY"
}
