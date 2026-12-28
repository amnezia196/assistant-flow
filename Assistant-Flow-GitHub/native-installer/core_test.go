package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func writeTest(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0644); err != nil {
		t.Fatal(err)
	}
}

func readTest(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func newVault(t *testing.T) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "Мои заметки 📝")
	if err := os.MkdirAll(filepath.Join(root, ".obsidian"), 0755); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestEmbeddedPayload(t *testing.T) {
	a, v, err := validatePayload(bundled)
	if err != nil || len(a) != 3 || v != "0.2.1" {
		t.Fatalf("assets=%d version=%s err=%v", len(a), v, err)
	}
}

func TestFreshInstallIncludesExactlyThePluginAndActivation(t *testing.T) {
	root := newVault(t)
	note := filepath.Join(root, "Личная заметка.md")
	writeTest(t, note, []byte("# Не менять\n- [ ] Моя задача\n"))
	r, err := install(root, bundled)
	if err != nil || !r.Enabled || r.Version != "0.2.1" {
		t.Fatalf("%+v: %v", r, err)
	}
	for _, name := range assetNames {
		want, _ := bundled.ReadFile("plugin/" + name)
		got := readTest(t, filepath.Join(root, ".obsidian", "plugins", pluginID, name))
		if !bytes.Equal(got, want) {
			t.Fatalf("wrong payload: %s", name)
		}
	}
	if string(readTest(t, note)) != "# Не менять\n- [ ] Моя задача\n" {
		t.Fatal("note modified")
	}
	var ids []string
	if err := json.Unmarshal(readTest(t, filepath.Join(root, ".obsidian", "community-plugins.json")), &ids); err != nil || len(ids) != 1 || ids[0] != pluginID {
		t.Fatalf("bad activation: %v, %v", ids, err)
	}
}

func TestUpdatePreservesSettingsOtherPluginsAndCreatesBackup(t *testing.T) {
	root := newVault(t)
	dest := filepath.Join(root, ".obsidian", "plugins", pluginID)
	writeTest(t, filepath.Join(dest, "main.js"), []byte("old main"))
	writeTest(t, filepath.Join(dest, "manifest.json"), []byte(`{"id":"assistant-flow","version":"0.2.0"}`))
	writeTest(t, filepath.Join(dest, "styles.css"), []byte("old css"))
	writeTest(t, filepath.Join(dest, "data.json"), []byte(`{"days":30,"userSetting":true}`))
	other := filepath.Join(root, ".obsidian", "plugins", "other", "data.json")
	writeTest(t, other, []byte("private settings"))
	list := filepath.Join(root, ".obsidian", "community-plugins.json")
	writeTest(t, list, []byte(`["other"]`))
	r, err := install(root, bundled)
	if err != nil || r.Backup == "" || !r.Enabled {
		t.Fatalf("%+v %v", r, err)
	}
	if string(readTest(t, filepath.Join(dest, "data.json"))) != `{"days":30,"userSetting":true}` || string(readTest(t, other)) != "private settings" {
		t.Fatal("overwrote user settings")
	}
	if string(readTest(t, filepath.Join(r.Backup, "plugins", pluginID, "main.js"))) != "old main" {
		t.Fatal("backup missing")
	}
	if string(readTest(t, filepath.Join(r.Backup, "community-plugins.json"))) != `["other"]` {
		t.Fatal("activation backup missing")
	}
	var ids []string
	json.Unmarshal(readTest(t, list), &ids)
	if len(ids) != 2 || ids[0] != "other" || ids[1] != pluginID {
		t.Fatalf("other plugin disabled: %v", ids)
	}
}

func TestSecondInstallIsIdempotent(t *testing.T) {
	root := newVault(t)
	if _, err := install(root, bundled); err != nil {
		t.Fatal(err)
	}
	list := filepath.Join(root, ".obsidian", "community-plugins.json")
	before := readTest(t, list)
	r, err := install(root, bundled)
	if err != nil || !r.Enabled || r.Backup != "" {
		t.Fatalf("%+v %v", r, err)
	}
	if !bytes.Equal(before, readTest(t, list)) {
		t.Fatal("second run rewrote activation")
	}
}

func TestInvalidActivationPreservedAndReported(t *testing.T) {
	for _, body := range []string{"broken JSON", "null", `{"wrong":true}`, `[12]`} {
		t.Run(body, func(t *testing.T) {
			root := newVault(t)
			list := filepath.Join(root, ".obsidian", "community-plugins.json")
			writeTest(t, list, []byte(body))
			r, err := install(root, bundled)
			if err != nil || r.Enabled || r.Warning == "" {
				t.Fatalf("%+v %v", r, err)
			}
			if string(readTest(t, list)) != body {
				t.Fatal("corrupt activation overwritten")
			}
			if len(readTest(t, filepath.Join(root, ".obsidian", "plugins", pluginID, "main.js"))) == 0 {
				t.Fatal("plugin not installed")
			}
		})
	}
}

func TestBOMActivation(t *testing.T) {
	root := newVault(t)
	list := filepath.Join(root, ".obsidian", "community-plugins.json")
	writeTest(t, list, append([]byte{0xef, 0xbb, 0xbf}, []byte(`[]`)...))
	r, err := install(root, bundled)
	if err != nil || !r.Enabled || r.Warning != "" {
		t.Fatalf("%+v %v", r, err)
	}
}

func TestInvalidPayloadWritesNothing(t *testing.T) {
	root := newVault(t)
	source := fstest.MapFS{
		"plugin/main.js":       &fstest.MapFile{Data: []byte("code")},
		"plugin/styles.css":    &fstest.MapFile{Data: []byte("css")},
		"plugin/manifest.json": &fstest.MapFile{Data: []byte(`{"id":"wrong","version":"1"}`)},
	}
	if _, err := install(root, source); err == nil {
		t.Fatal("invalid id accepted")
	}
	if _, err := os.Stat(filepath.Join(root, ".obsidian", "plugins")); !os.IsNotExist(err) {
		t.Fatal("invalid payload wrote files")
	}
	delete(source, "plugin/main.js")
	if _, err := install(root, source); err == nil {
		t.Fatal("missing file accepted")
	}
}

func TestPartialFailureRollsBack(t *testing.T) {
	root := newVault(t)
	dest := filepath.Join(root, ".obsidian", "plugins", pluginID)
	for _, n := range assetNames {
		writeTest(t, filepath.Join(dest, n), []byte("old-"+n))
	}
	list := filepath.Join(root, ".obsidian", "community-plugins.json")
	writeTest(t, list, []byte(`["other"]`))
	calls := 0
	_, err := installWithWriter(root, bundled, func(p string, b []byte, m fs.FileMode) error {
		calls++
		if calls == 2 {
			return errors.New("simulated full disk")
		}
		return atomicWrite(p, b, m)
	})
	if err == nil || !strings.Contains(err.Error(), "восстановлены") {
		t.Fatalf("%v", err)
	}
	for _, n := range assetNames {
		if string(readTest(t, filepath.Join(dest, n))) != "old-"+n {
			t.Fatalf("partial update remains: %s", n)
		}
	}
	if string(readTest(t, list)) != `["other"]` {
		t.Fatal("activation changed on failure")
	}
}

func TestReadbackFailureRollsBack(t *testing.T) {
	root := newVault(t)
	_, err := installWithWriter(root, bundled, func(p string, b []byte, m fs.FileMode) error { return atomicWrite(p, []byte("corrupt"), m) })
	if err == nil {
		t.Fatal("corrupt write undetected")
	}
	if _, err := os.Stat(filepath.Join(root, ".obsidian", "plugins", pluginID, "main.js")); !os.IsNotExist(err) {
		t.Fatal("partial first install remains")
	}
}

func TestNoImplicitVaultCreation(t *testing.T) {
	root := t.TempDir()
	if _, err := install(root, bundled); err == nil {
		t.Fatal("accepted folder without .obsidian")
	}
	if _, err := os.Stat(filepath.Join(root, ".obsidian")); !os.IsNotExist(err) {
		t.Fatal("created a vault")
	}
	if _, err := install(".", bundled); err == nil {
		t.Fatal("accepted relative path")
	}
}

func TestSymlinkPluginIsNotWritten(t *testing.T) {
	root := newVault(t)
	out := t.TempDir()
	plugins := filepath.Join(root, ".obsidian", "plugins")
	os.Mkdir(plugins, 0755)
	if err := os.Symlink(out, filepath.Join(plugins, pluginID)); err != nil {
		t.Skip("symlink creation unavailable:", err)
	}
	if _, err := install(root, bundled); err == nil {
		t.Fatal("followed plugin symlink")
	}
	items, _ := os.ReadDir(out)
	if len(items) != 0 {
		t.Fatal("wrote outside vault")
	}
}

func TestDiscoveryValidatesDeduplicatesAndSorts(t *testing.T) {
	a, b := newVault(t), newVault(t)
	reg := Registry{Vaults: map[string]Vault{
		"a": {Path: a, Open: false, TS: 200}, "b": {Path: b, Open: true, TS: 100},
		"duplicate": {Path: a, Open: false, TS: 200}, "relative": {Path: "."}, "empty": {Path: ""}, "missing": {Path: filepath.Join(t.TempDir(), "gone")},
	}}
	data, _ := json.Marshal(reg)
	p := filepath.Join(t.TempDir(), "obsidian.json")
	writeTest(t, p, append([]byte{0xef, 0xbb, 0xbf}, data...))
	vs, err := discoverVaults(p)
	if err != nil || len(vs) != 2 || vs[0].Path != b || vs[1].Path != a {
		t.Fatalf("%+v %v", vs, err)
	}
}

func TestRegistryErrorsAreReported(t *testing.T) {
	p := filepath.Join(t.TempDir(), "missing.json")
	if _, err := discoverVaults(p); err == nil {
		t.Fatal("accepted missing registry")
	}
	writeTest(t, p, []byte("invalid"))
	if _, err := discoverVaults(p); err == nil {
		t.Fatal("accepted corrupt registry")
	}
	writeTest(t, p, []byte(`{"vaults":{}}`))
	if _, err := discoverVaults(p); err == nil {
		t.Fatal("accepted no vaults")
	}
}

func TestAtomicReplacement(t *testing.T) {
	p := filepath.Join(t.TempDir(), "existing.txt")
	writeTest(t, p, []byte("old"))
	if err := atomicWrite(p, []byte("new"), 0644); err != nil {
		t.Fatal(err)
	}
	if string(readTest(t, p)) != "new" {
		t.Fatal("replacement failed")
	}
}
