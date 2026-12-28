//go:build windows

package main

import (
	"fmt"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var (
	uiUser32         = syscall.NewLazyDLL("user32.dll")
	uiMessageBox     = uiUser32.NewProc("MessageBoxW")
	uiKernel32       = syscall.NewLazyDLL("kernel32.dll")
	uiCreateSnapshot = uiKernel32.NewProc("CreateToolhelp32Snapshot")
	uiProcess32First = uiKernel32.NewProc("Process32FirstW")
	uiProcess32Next  = uiKernel32.NewProc("Process32NextW")
)

const (
	uiMBOK              = 0x00000000
	uiMBYesNo           = 0x00000004
	uiMBYesNoCancel     = 0x00000003
	uiMBRetryCancel     = 0x00000005
	uiMBIconError       = 0x00000010
	uiMBIconQuestion    = 0x00000020
	uiMBIconInformation = 0x00000040
	uiMBSetForeground   = 0x00010000
	uiMBTopmost         = 0x00040000
	uiIDCancel          = 2
	uiIDRetry           = 4
	uiIDYes             = 6
	uiIDNo              = 7
	uiSnapshotProcesses = 0x00000002
)

func nativeMessage(message, title string, flags uintptr) uintptr {
	// Windows filenames cannot contain NUL; also sanitize unexpected error text.
	message = strings.ReplaceAll(message, "\x00", "\uFFFD")
	title = strings.ReplaceAll(title, "\x00", "\uFFFD")
	body, err := syscall.UTF16PtrFromString(message)
	if err != nil {
		return 0
	}
	caption, err := syscall.UTF16PtrFromString(title)
	if err != nil {
		return 0
	}
	result, _, _ := uiMessageBox.Call(0, uintptr(unsafe.Pointer(body)), uintptr(unsafe.Pointer(caption)), flags|uiMBTopmost|uiMBSetForeground)
	return result
}

func chooseVault(vaults []Vault, version string) int {
	if len(vaults) == 0 {
		return -1
	}
	if len(vaults) == 1 {
		message := fmt.Sprintf("Установить Assistant Flow %s в это хранилище?\n\n%s\n%s\n\nПеред установкой полностью закройте Obsidian.\n\nДа — установить. Нет — отменить.", version, filepath.Base(vaults[0].Path), vaults[0].Path)
		if nativeMessage(message, "Assistant Flow — установка", uiMBYesNo|uiMBIconQuestion) == uiIDYes {
			return 0
		}
		return -1
	}
	for index := 0; ; index = (index + 1) % len(vaults) {
		message := fmt.Sprintf("Assistant Flow %s\n\nХранилище %d из %d:\n%s\n%s\n\nДа — установить в это хранилище.\nНет — показать следующее хранилище.\nОтмена — выйти без установки.\n\nПеред установкой полностью закройте Obsidian.", version, index+1, len(vaults), filepath.Base(vaults[index].Path), vaults[index].Path)
		switch nativeMessage(message, "Assistant Flow — выбор хранилища", uiMBYesNoCancel|uiMBIconQuestion) {
		case uiIDYes:
			return index
		case uiIDNo:
			continue
		case uiIDCancel:
			return -1
		default:
			return -1
		}
	}
}

func showError(message string) {
	nativeMessage(message, "Assistant Flow — ошибка", uiMBOK|uiMBIconError)
}

func showSuccess(message string) {
	nativeMessage(message, "Assistant Flow — готово", uiMBOK|uiMBIconInformation)
}

// PROCESSENTRY32W follows the Windows ABI; uintptr gives the right alignment
// for th32DefaultHeapID on both 32-bit and 64-bit Windows.
type uiProcessEntry struct {
	Size            uint32
	Usage           uint32
	ProcessID       uint32
	DefaultHeapID   uintptr
	ModuleID        uint32
	ThreadCount     uint32
	ParentProcessID uint32
	BasePriority    int32
	Flags           uint32
	ExeFile         [260]uint16
}

func processAPIError(operation string, err error) error {
	if err == nil || err == syscall.Errno(0) {
		return fmt.Errorf("%s: Windows не вернула сведения о процессах", operation)
	}
	return fmt.Errorf("%s: %w", operation, err)
}

func obsidianRunning() (bool, error) {
	handle, _, callErr := uiCreateSnapshot.Call(uiSnapshotProcesses, 0)
	if handle == ^uintptr(0) || handle == 0 {
		return false, processAPIError("CreateToolhelp32Snapshot", callErr)
	}
	defer syscall.CloseHandle(syscall.Handle(handle))
	entry := uiProcessEntry{}
	entry.Size = uint32(unsafe.Sizeof(entry))
	ok, _, callErr := uiProcess32First.Call(handle, uintptr(unsafe.Pointer(&entry)))
	if ok == 0 {
		if callErr == syscall.Errno(18) { // ERROR_NO_MORE_FILES
			return false, nil
		}
		return false, processAPIError("Process32FirstW", callErr)
	}
	for {
		if strings.EqualFold(syscall.UTF16ToString(entry.ExeFile[:]), "Obsidian.exe") {
			return true, nil
		}
		entry.Size = uint32(unsafe.Sizeof(entry))
		ok, _, callErr = uiProcess32Next.Call(handle, uintptr(unsafe.Pointer(&entry)))
		if ok == 0 {
			if callErr == syscall.Errno(18) {
				return false, nil
			}
			return false, processAPIError("Process32NextW", callErr)
		}
	}
}

func retryAfterClose() bool {
	message := "Obsidian сейчас запущен.\n\nПолностью закройте Obsidian через «Файл → Выход», затем нажмите «Повторить / Retry».\n\nУстановщик не закрывает приложения самостоятельно. «Отмена / Cancel» завершит установку без изменений."
	return nativeMessage(message, "Assistant Flow — закройте Obsidian", uiMBRetryCancel|uiMBIconInformation) == uiIDRetry
}
