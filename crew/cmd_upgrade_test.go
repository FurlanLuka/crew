package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/backup"
	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/release"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

func TestDecideMigration(t *testing.T) {
	for _, tt := range []struct {
		name    string
		pending bool
		trigger migrationTrigger
		up      bool
		want    migrationVerdict
	}{
		{"nothing legacy", false, triggerCommand, false, migrationNone},
		{"nothing legacy, asked", false, triggerExplicit, false, migrationNone},
		{"a command with no server up migrates", true, triggerCommand, false, migrationRun},
		{"a command while an old server may read stays read-only", true, triggerCommand, true, migrationNone},
		{"asked while an old server may read is refused", true, triggerExplicit, true, migrationRefuse},
		{"asked with no server up", true, triggerExplicit, false, migrationRun},
		{"a launch: the old process is gone", true, triggerLaunch, true, migrationRun},
	} {
		if got := decideMigration(tt.pending, tt.trigger, tt.up); got != tt.want {
			t.Errorf("%s: %v, want %v", tt.name, got, tt.want)
		}
	}
}

func TestSkipsMigration(t *testing.T) {
	for args, want := range map[string]bool{
		"":           true,
		"server":     true,
		"voice":      true,
		"_setup x y": true,
		"dev _proxy": true,
		"dev start":  false,
		"ls":         false,
		"update":     true,
		"migrate":    true,
	} {
		if got := skipsMigration(strings.Fields(args)); got != want {
			t.Errorf("%q: %v, want %v", args, got, want)
		}
	}
}

// writePre8 writes a project file the way 7.x did, with no schema record.
func writePre8(t *testing.T, name string) {
	t.Helper()
	raw := `{"name":"` + name + `","projects":[{"name":"api"}],"worktrees":[{"name":"main"}]}`
	if err := os.WriteFile(config.WorkspaceFile(name), []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
}

// A failed backup changes nothing: the file is as it was, no schema record,
// still pending.
func TestMigrateNow_BackupFailureWritesNothing(t *testing.T) {
	cliConfig(t)
	writePre8(t, "ws")
	before, _ := os.ReadFile(config.WorkspaceFile("ws"))
	prev := takeBackup
	takeBackup = func(string, []string) (backup.Manifest, error) { return backup.Manifest{}, errors.New("disk full") }
	t.Cleanup(func() { takeBackup = prev })

	if _, err := migrateNow(); err == nil || !strings.Contains(err.Error(), "nothing was changed") {
		t.Fatalf("migrateNow: %v", err)
	}
	after, _ := os.ReadFile(config.WorkspaceFile("ws"))
	if string(after) != string(before) {
		t.Errorf("the file changed:\n%s", after)
	}
	if _, err := os.Stat(filepath.Join(config.ConfigDir, "schema.json")); !os.IsNotExist(err) {
		t.Error("a schema record was written")
	}
	if !workspace.MigrationPending() {
		t.Error("still pending after a failed backup")
	}
}

// With no server up the first ordinary command migrates, keeping a backup.
func TestMigrateInline_FirstCommandMigrates(t *testing.T) {
	cliConfig(t)
	writePre8(t, "ws")
	migrateInline([]string{"ls", "workstreams"})
	if workspace.MigrationPending() {
		t.Error("the first command did not migrate")
	}
	list, _ := backup.List()
	if len(list) != 1 {
		t.Fatalf("backups = %+v", list)
	}
	var old map[string]any
	data, _ := os.ReadFile(backup.StatePath(list[0].ID, "workspaces/ws.json"))
	if json.Unmarshal(data, &old) != nil || old["projects"] == nil {
		t.Errorf("the backup should hold the 7.x file: %s", data)
	}
}

// The migration's backup is of the crew that wrote the records: the 7.x
// copy an update kept, binaries included — never the 8.0 doing the work.
func TestMigrationBackup_IsOfThePreviousCrew(t *testing.T) {
	cliConfig(t)
	writePre8(t, "ws")
	src := t.TempDir()
	os.WriteFile(filepath.Join(src, "crew"), []byte("crew 7"), 0o755)
	os.WriteFile(filepath.Join(src, "voiceos"), []byte("voice 7"), 0o755)
	release.StashPrevious("7.0.6", filepath.Join(src, "crew"), filepath.Join(src, "voiceos"))

	if _, err := migrateNow(); err != nil {
		t.Fatal(err)
	}
	list, _ := backup.List()
	if len(list) != 1 || list[0].Version != "7.0.6" || len(list[0].Binaries) != 2 {
		t.Fatalf("backups = %+v", list)
	}
	if data, _ := os.ReadFile(backup.BinaryPath(list[0].ID, "crew")); string(data) != "crew 7" {
		t.Errorf("kept crew = %q", data)
	}
}

// With no copy kept the version is unknown and nothing is kept with it.
func TestMigrationBackup_NothingKept(t *testing.T) {
	cliConfig(t)
	writePre8(t, "ws")
	if _, err := migrateNow(); err != nil {
		t.Fatal(err)
	}
	list, _ := backup.List()
	if len(list) != 1 || list[0].Version != "pre-8.0" || len(list[0].Binaries) != 0 {
		t.Fatalf("backups = %+v", list)
	}
}
