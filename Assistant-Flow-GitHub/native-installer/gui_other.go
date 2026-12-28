//go:build !windows && !darwin

package main

import (
	"errors"
	"fmt"
	"os"
)

func chooseVault(_ []Vault, _ string) int {
	showError("Графический установщик предназначен для Windows и macOS. Для Linux используйте ручную установку из папки Plugin.")
	return -1
}

func showError(message string) {
	fmt.Fprintln(os.Stderr, message)
}

func showSuccess(message string) {
	fmt.Fprintln(os.Stdout, message)
}

func obsidianRunning() (bool, error) {
	return false, errors.New("проверка процесса Obsidian в этой ОС не поддерживается")
}

func retryAfterClose() bool { return false }
