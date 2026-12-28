package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

const pluginID = "assistant-flow"

//go:embed plugin/main.js plugin/manifest.json plugin/styles.css
var bundled embed.FS

var assetNames = []string{"main.js", "manifest.json", "styles.css"}

type Vault struct {
	Path string `json:"path"`
	Open bool   `json:"open"`
	TS   int64  `json:"ts"`
}

type Registry struct {
	Vaults map[string]Vault `json:"vaults"`
}

type InstallResult struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	Enabled bool   `json:"enabled"`
	Backup  string `json:"backup,omitempty"`
	Warning string `json:"warning,omitempty"`
}

type savedFile struct {
	Path   string
	Data   []byte
	Mode   fs.FileMode
	Exists bool
}

type replacement struct {
	Before savedFile
	After  []byte
}

func cleanJSON(b []byte) []byte { return bytes.TrimPrefix(b, []byte{0xef, 0xbb, 0xbf}) }

func registryLocation(goos, home, appdata string) string {
	switch goos {
	case "windows":
		if appdata == "" {
			appdata = filepath.Join(home, "AppData", "Roaming")
		}
		return filepath.Join(appdata, "obsidian", "obsidian.json")
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "obsidian", "obsidian.json")
	default:
		return filepath.Join(home, ".config", "obsidian", "obsidian.json")
	}
}

func discoverVaults(path string) ([]Vault, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("не найден список хранилищ Obsidian. Сначала откройте своё хранилище в Obsidian и полностью закройте приложение: %w", err)
	}
	var reg Registry
	if err := json.Unmarshal(cleanJSON(b), &reg); err != nil {
		return nil, fmt.Errorf("не удалось прочитать список хранилищ Obsidian: %w", err)
	}
	seen := make(map[string]bool)
	var vaults []Vault
	for _, v := range reg.Vaults {
		if strings.TrimSpace(v.Path) == "" || !filepath.IsAbs(v.Path) {
			continue
		}
		p, err := filepath.EvalSymlinks(filepath.Clean(v.Path))
		if err != nil {
			continue
		}
		info, err := os.Stat(p)
		if err != nil || !info.IsDir() {
			continue
		}
		key := p
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		v.Path = p
		vaults = append(vaults, v)
	}
	sort.Slice(vaults, func(i, j int) bool {
		if vaults[i].Open != vaults[j].Open {
			return vaults[i].Open
		}
		if vaults[i].TS != vaults[j].TS {
			return vaults[i].TS > vaults[j].TS
		}
		return vaults[i].Path < vaults[j].Path
	})
	if len(vaults) == 0 {
		return nil, errors.New("доступные хранилища не найдены. Откройте или создайте хранилище в Obsidian, полностью закройте Obsidian и повторите установку")
	}
	return vaults, nil
}

func validatePayload(source fs.FS) (map[string][]byte, string, error) {
	assets := make(map[string][]byte)
	for _, name := range assetNames {
		b, err := fs.ReadFile(source, "plugin/"+name)
		if err != nil || len(bytes.TrimSpace(b)) == 0 {
			return nil, "", fmt.Errorf("файл установки %s отсутствует или пуст", name)
		}
		assets[name] = b
	}
	var m struct {
		ID      string `json:"id"`
		Version string `json:"version"`
	}
	if json.Unmarshal(assets["manifest.json"], &m) != nil || m.ID != pluginID || m.Version == "" {
		return nil, "", errors.New("неверный манифест Assistant Flow; установка отменена")
	}
	return assets, m.Version, nil
}

func realDirectory(path string, allowMissing bool) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) && allowMissing {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("ожидалась обычная папка: %s", path)
	}
	return nil
}

func snapshot(path string) (savedFile, error) {
	s := savedFile{Path: path, Mode: 0644}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if !info.Mode().IsRegular() {
		return s, fmt.Errorf("нельзя заменить специальный файл или ссылку: %s", path)
	}
	s.Exists, s.Mode = true, info.Mode().Perm()
	s.Data, err = os.ReadFile(path)
	return s, err
}

func atomicWrite(path string, data []byte, mode fs.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".assistant-flow-write-")
	if err != nil {
		return err
	}
	tempName := f.Name()
	defer os.Remove(tempName)
	if err := f.Chmod(mode); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return replaceFile(tempName, path)
}

func install(root string, source fs.FS) (InstallResult, error) {
	return installWithWriter(root, source, atomicWrite)
}

func installWithWriter(root string, source fs.FS, write func(string, []byte, fs.FileMode) error) (InstallResult, error) {
	r := InstallResult{Path: root}
	assets, version, err := validatePayload(source)
	if err != nil {
		return r, err
	}
	r.Version = version
	if !filepath.IsAbs(root) {
		return r, errors.New("путь хранилища должен быть абсолютным")
	}
	if filepath.Dir(filepath.Clean(root)) == filepath.Clean(root) {
		return r, errors.New("корень диска нельзя использовать как хранилище для установки")
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return r, err
	}
	r.Path = root
	config := filepath.Join(root, ".obsidian")
	if err := realDirectory(config, false); err != nil {
		return r, errors.New("в выбранном хранилище нет стандартной папки .obsidian. Сначала откройте его в Obsidian. При нестандартной папке настроек используйте ручную установку из папки Plugin")
	}
	plugins := filepath.Join(config, "plugins")
	dest := filepath.Join(plugins, pluginID)
	for _, dir := range []string{plugins, dest} {
		if err := realDirectory(dir, true); err != nil {
			return r, err
		}
	}
	var changes []replacement
	for _, name := range assetNames {
		s, err := snapshot(filepath.Join(dest, name))
		if err != nil {
			return r, err
		}
		if !s.Exists || !bytes.Equal(s.Data, assets[name]) {
			changes = append(changes, replacement{Before: s, After: assets[name]})
		}
	}
	list, err := snapshot(filepath.Join(config, "community-plugins.json"))
	if err != nil {
		return r, err
	}
	var enabled []string
	if list.Exists {
		if err := json.Unmarshal(cleanJSON(list.Data), &enabled); err != nil || enabled == nil {
			r.Warning = "Список включённых плагинов имеет неверный формат и сохранён без изменений. Включите Assistant Flow вручную в настройках Obsidian."
		}
	}
	if r.Warning == "" {
		for _, id := range enabled {
			if id == pluginID {
				r.Enabled = true
				break
			}
		}
		if !r.Enabled {
			enabled = append(enabled, pluginID)
			b, _ := json.MarshalIndent(enabled, "", "  ")
			changes = append(changes, replacement{Before: list, After: append(b, '\n')})
		}
	}
	if len(changes) == 0 {
		return r, nil
	}
	if err := os.MkdirAll(dest, 0755); err != nil {
		return r, err
	}
	backupRoot := filepath.Join(config, "assistant-flow-backups")
	for _, c := range changes {
		if !c.Before.Exists {
			continue
		}
		if r.Backup == "" {
			if err := realDirectory(backupRoot, true); err != nil {
				return r, err
			}
			if err := os.MkdirAll(backupRoot, 0700); err != nil {
				return r, err
			}
			r.Backup, err = os.MkdirTemp(backupRoot, time.Now().Format("20060102-150405")+"-")
			if err != nil {
				return r, err
			}
		}
		rel, _ := filepath.Rel(config, c.Before.Path)
		p := filepath.Join(r.Backup, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			return r, err
		}
		if err := atomicWrite(p, c.Before.Data, 0600); err != nil {
			return r, fmt.Errorf("резервная копия не создана; файлы плагина не изменены: %w", err)
		}
	}
	rollback := func(cause error, written int) (InstallResult, error) {
		var rollbackErrors []string
		for i := written - 1; i >= 0; i-- {
			s := changes[i].Before
			var e error
			if s.Exists {
				e = atomicWrite(s.Path, s.Data, s.Mode)
			} else {
				e = os.Remove(s.Path)
				if errors.Is(e, os.ErrNotExist) {
					e = nil
				}
			}
			if e != nil {
				rollbackErrors = append(rollbackErrors, e.Error())
			}
		}
		if len(rollbackErrors) != 0 {
			return r, fmt.Errorf("установка прервана: %v; автоматическое восстановление неполное: %s. Копии: %s", cause, strings.Join(rollbackErrors, "; "), r.Backup)
		}
		return r, fmt.Errorf("установка отменена, прежние файлы восстановлены: %w", cause)
	}
	for i, c := range changes {
		if err := write(c.Before.Path, c.After, c.Before.Mode); err != nil {
			return rollback(err, i+1)
		}
		b, err := os.ReadFile(c.Before.Path)
		if err != nil || !bytes.Equal(b, c.After) {
			return rollback(errors.New("проверка записанных файлов не прошла"), i+1)
		}
	}
	if r.Warning == "" {
		r.Enabled = true
	}
	return r, nil
}
