package backup

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
)

func TestKeeps(t *testing.T) {
	for rel, want := range map[string]bool{
		"projects.json":                      true,
		"workspaces/speak.json":              true,
		"workspaces/speak":                   false,
		"workspaces/speak/main/speak-api/x":  false,
		"voiceos/active.json":                true,
		"voiceos/remote/sessions.json":       true,
		"voiceos/logs/voiceos.log":           false,
		"voiceos/remote/media/a.png":         false,
		"voiceos/secrets/store/x":            false,
		"tasks/speak--main.json":             true,
		"changelog":                          false,
		"tasks/scratch/a3f91c/api/README.md": false,
		"projects/speak-api/README.md":       false,
		"trash/1-x":                          false,
		"bin/voiceos":                        false,
		"backups/old/manifest.json":          false,
		"dev-push/dev-abc/crew":              false,
		"workspaces/speak.json.lock":         false,
		"debug.log":                          false,
		"setup/speak--main/speak-api.json":   true,
		"chats.json":                         true,
		"tasks/.speak--main.json.123456":     false,
		"voiceos/.active.json.abc":           false,
		"voiceos/view.json.tmp":              false,
	} {
		isDir := filepath.Ext(rel) == "" && rel != "trash/1-x" && rel != "bin/voiceos"
		if got := Keeps(rel, isDir); got != want {
			t.Errorf("%s (dir %v): %v, want %v", rel, isDir, got, want)
		}
	}
}

func TestTake_CopiesStateAndBinariesOnly(t *testing.T) {
	config.ConfigDir = t.TempDir()
	write := func(rel, body string) {
		p := filepath.Join(config.ConfigDir, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, []byte(body), 0o644)
	}
	write("projects.json", "[]")
	write("workspaces/speak.json", `{"name":"speak"}`)
	write("workspaces/speak/main/api/file.go", "package x")
	write("voiceos/active.json", "[]")
	write("voiceos/logs/voiceos.log", "noise")
	write("trash/1-api/x", "gone")
	// A unix socket, as the server's remote daemon leaves one in its folder.
	sock := filepath.Join(config.ConfigDir, "voiceos", "q.sock")
	if l, err := net.Listen("unix", sock); err == nil {
		defer l.Close()
	}
	bin := filepath.Join(t.TempDir(), "crew")
	os.WriteFile(bin, []byte("binary"), 0o755)

	m, err := Take("7.0.6", []string{bin, "/nowhere/voiceos"})
	if err != nil {
		t.Fatalf("Take: %v", err)
	}
	want := []string{"projects.json", "voiceos/active.json", "workspaces/speak.json"}
	if len(m.Files) != len(want) {
		t.Fatalf("files = %v, want %v", m.Files, want)
	}
	for i := range want {
		if m.Files[i] != want[i] {
			t.Errorf("files[%d] = %s, want %s", i, m.Files[i], want[i])
		}
	}
	if len(m.Binaries) != 1 || m.Binaries[0] != "crew" {
		t.Errorf("binaries = %v", m.Binaries)
	}
	if data, _ := os.ReadFile(StatePath(m.ID, "workspaces/speak.json")); string(data) != `{"name":"speak"}` {
		t.Errorf("copied %q", data)
	}
	listed, _ := List()
	if len(listed) != 1 || listed[0].ID != m.ID || listed[0].Version != "7.0.6" {
		t.Errorf("list = %+v", listed)
	}
	if _, err := Read("../x"); err == nil {
		t.Error("a path in the id should be refused")
	}
}

// Two backups in one second get their own folders, and a failed second one
// leaves the first alone.
func TestTake_SameSecondGetsItsOwnFolder(t *testing.T) {
	config.ConfigDir = t.TempDir()
	os.WriteFile(filepath.Join(config.ConfigDir, "projects.json"), []byte("[]"), 0o644)
	first, err := Take("8.0.0", nil)
	if err != nil {
		t.Fatal(err)
	}
	if os.Geteuid() == 0 {
		t.Skip("root reads through an unreadable folder")
	}
	// The second walks into an unreadable folder and fails.
	bad := filepath.Join(config.ConfigDir, "voiceos")
	os.MkdirAll(filepath.Join(bad, "x"), 0o755)
	os.Chmod(bad, 0o000)
	t.Cleanup(func() { os.Chmod(bad, 0o755) })
	if _, err := Take("8.0.0", nil); err == nil {
		t.Fatal("a walk that cannot read a folder should fail")
	}
	os.Chmod(bad, 0o755)
	if _, err := Read(first.ID); err != nil {
		t.Fatalf("the first backup is gone: %v", err)
	}
	second, err := Take("8.0.0", nil)
	if err != nil {
		t.Fatal(err)
	}
	if second.ID == first.ID {
		t.Errorf("both backups are %s", first.ID)
	}
	a, _ := claimID("20260101-000000-8.0.0")
	b, _ := claimID("20260101-000000-8.0.0")
	if a != "20260101-000000-8.0.0" || b != "20260101-000000-8.0.0-2" {
		t.Errorf("claimed %s then %s", a, b)
	}
}

// A backup with no binaries says [] — restore --dry-run --json prints it.
func TestTake_EmptyListsAreEmptyNotNull(t *testing.T) {
	config.ConfigDir = t.TempDir()
	m, err := Take("8.0.0", nil)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(m)
	if strings.Contains(string(data), "null") {
		t.Errorf("manifest %s", data)
	}
	os.WriteFile(filepath.Join(Dir(), m.ID, manifestName), []byte(`{"id":"`+m.ID+`","binaries":null,"files":null}`), 0o600)
	read, _ := Read(m.ID)
	if read.Binaries == nil || read.Files == nil {
		t.Errorf("read %+v", read)
	}
}

// Every id up to base-100 is tried, the last one too.
func TestClaimID_TriesTheLastSuffix(t *testing.T) {
	config.ConfigDir = t.TempDir()
	base := "20260101-000000-8.0.0"
	os.MkdirAll(filepath.Join(Dir(), base), 0o700)
	for i := 2; i < maxSameSecond; i++ {
		os.Mkdir(filepath.Join(Dir(), fmt.Sprintf("%s-%d", base, i)), 0o700)
	}
	if id, err := claimID(base); err != nil || id != base+"-100" {
		t.Errorf("%s %v", id, err)
	}
	if _, err := claimID(base); err == nil {
		t.Error("a full second claimed an id")
	}
}
