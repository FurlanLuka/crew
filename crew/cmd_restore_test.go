package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/backup"
	"github.com/FurlanLuka/crew/crew/internal/config"
	crewexec "github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/release"
	"github.com/FurlanLuka/crew/crew/internal/voice"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// stateSnapshot is every state file a backup keeps, with its bytes.
func stateSnapshot(t *testing.T) map[string]string {
	t.Helper()
	files, err := backup.CurrentState()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, f := range files {
		data, _ := os.ReadFile(filepath.Join(config.ConfigDir, filepath.FromSlash(f)))
		out[f] = string(data)
	}
	return out
}

// restoreTestSeams stubs every outside effect of a restore and records each
// install as <backed-up name> → <target>.
func restoreTestSeams(t *testing.T) (installed *[]string) {
	t.Helper()
	var got []string
	prevInstall, prevRemote, prevStop := installFile, restoreRemote, stopServers
	installFile = func(src, target string) error { got = append(got, filepath.Base(src)+" → "+target); return nil }
	restoreRemote = func(host string, args []string) (string, error) { return "Restored.", nil }
	stopServers = func() {}
	// No test reaches GitHub: a backup with no binaries would download its release.
	prevDownload := downloadRelease
	downloadRelease = func(name, version, target string) error {
		got = append(got, name+"@"+version+" → "+target)
		return nil
	}
	t.Cleanup(func() {
		installFile, restoreRemote, stopServers, downloadRelease = prevInstall, prevRemote, prevStop, prevDownload
	})
	return &got
}

// The path the developer takes: 7.0.6's binaries kept by the update, the
// migration's backup of them, 8.0 used (a new workstream with a checkout, a
// tool) → restore leaves crew's state byte-equal to before, trashes only
// what was made since, keeps the checkout and chat from before, and puts
// 7.0.6's crew and the server back where they run from.
func TestRestore_RoundTripLeavesTheTreeAsItWas(t *testing.T) {
	tmp := cliConfig(t)
	installed := restoreTestSeams(t)
	prevSpawn := workspace.SpawnRunner
	workspace.SpawnRunner = func(ref workspace.Ref, job workspace.ProjectJob) error { return workspace.RunProjectSetup(ref, job) }
	t.Cleanup(func() { workspace.SpawnRunner = prevSpawn })
	repo := filepath.Join(t.TempDir(), "api")
	os.MkdirAll(repo, 0o755)
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "init")
	project.Add(project.Project{Name: "api", Path: repo})
	writePre8(t, "ws")
	old := workspace.WorktreePath(workspace.Ref{Workspace: "ws", Worktree: "main"}, "api")
	os.MkdirAll(filepath.Dir(old), 0o755)
	git(t, repo, "worktree", "add", "-q", "-b", "crew/ws/main/api", old)
	chatDir := t.TempDir()
	os.WriteFile(filepath.Join(tmp, "chats.json"), []byte(`[{"id":"ab12cd","dir":"`+chatDir+`","name":"Research"}]`), 0o644)
	os.MkdirAll(filepath.Join(tmp, "voiceos"), 0o755)
	os.WriteFile(filepath.Join(tmp, "voiceos", "active.json"), []byte(`["ws/main"]`), 0o644)
	kept := t.TempDir()
	os.WriteFile(filepath.Join(kept, "crew"), []byte("crew 7.0.6"), 0o755)
	os.WriteFile(filepath.Join(kept, "voiceos"), []byte("voiceos 7.0.6"), 0o755)
	release.StashPrevious("7.0.6", filepath.Join(kept, "crew"), filepath.Join(kept, "voiceos"))
	before := stateSnapshot(t)

	m, err := migrateNow()
	if err != nil {
		t.Fatal(err)
	}
	ref := workspace.Ref{Workspace: "ws", Worktree: "search"}
	if err := workspace.AddWorkstream(ref, workspace.WorkstreamSpec{Repos: []workspace.ProjectSpec{{Name: "api"}}}, workspace.CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	checkout := workspace.WorktreePath(ref, "api")
	if _, err := os.Stat(checkout); err != nil {
		t.Fatalf("the 8.0 checkout was not made: %v", err)
	}
	tk, err := workspace.AddTask(ref, workspace.NewTask{Title: "a task in a scratch copy"})
	if err != nil {
		t.Fatal(err)
	}
	scratch, err := workspace.TaskWorkdir(workspace.TaskRef{Ref: ref, N: tk.N})
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(tmp, "tools.json"), []byte(`[]`), 0o644)
	// A note the server wrote after the backup is the developer's: it stays.
	os.MkdirAll(filepath.Join(tmp, "voiceos", "notes"), 0o755)
	os.WriteFile(filepath.Join(tmp, "voiceos", "notes", "ws.md"), []byte("keep me"), 0o644)

	plan, err := planRestore(m, "")
	if err != nil {
		t.Fatal(err)
	}
	if plan.Version != "7.0.6" || len(plan.Checkouts) != 1 || plan.Checkouts[0].Repo != "api" || len(plan.Workstreams) != 1 || plan.Workstreams[0] != "ws/search" {
		t.Fatalf("plan = %+v", plan)
	}
	if plan.Scratch != 1 {
		t.Errorf("plan counts %d scratch copies", plan.Scratch)
	}
	if !containsAll(plan.Files.Delete, "schema.json", "tools.json", "tasks/ws--search.json") {
		t.Errorf("8.0-only files not removed: %v", plan.Files.Delete)
	}

	st := runRestore(m.ID, plan.Version)
	if st.Error != "" || !st.Done {
		t.Fatalf("restore: %+v", st)
	}
	after := stateSnapshot(t)
	if after["voiceos/notes/ws.md"] != "keep me" {
		t.Error("a note written after the backup was lost")
	}
	delete(after, "voiceos/notes/ws.md")
	if len(after) != len(before) {
		t.Errorf("files: before %v, after %v", keys(before), keys(after))
	}
	for f, body := range before {
		if after[f] != body {
			t.Errorf("%s differs after the restore:\n%s\nwant\n%s", f, after[f], body)
		}
	}
	if _, err := os.Stat(checkout); !os.IsNotExist(err) {
		t.Errorf("the checkout made since is still there: %v", err)
	}
	if out, _ := crewexec.RunGitCommand(repo, "branch", "--list", "crew/ws/search/api"); strings.TrimSpace(out) != "" {
		t.Errorf("its branch survived: %q", out)
	}
	if _, err := os.Stat(scratch); !os.IsNotExist(err) {
		t.Errorf("the task's scratch copy is still there: %v", err)
	}
	if out, _ := crewexec.RunGitCommand(repo, "worktree", "list"); strings.Contains(out, tk.ID) {
		t.Errorf("git still lists the scratch copy:\n%s", out)
	}
	if _, err := os.Stat(filepath.Join(old, ".git")); err != nil {
		t.Errorf("the checkout from before the backup was touched: %v", err)
	}
	if out, _ := crewexec.RunGitCommand(repo, "branch", "--list", "crew/ws/main/api"); strings.TrimSpace(out) == "" {
		t.Error("the branch from before the backup was deleted")
	}
	if _, err := os.Stat(chatDir); err != nil {
		t.Errorf("the chat's folder was touched: %v", err)
	}
	want := []string{"crew → " + binaryTarget("crew"), "voiceos → " + voice.Binary()}
	if strings.Join(*installed, "\n") != strings.Join(want, "\n") {
		t.Errorf("installed = %v, want %v", *installed, want)
	}
	if stamp, _ := os.ReadFile(voice.Binary() + ".version"); strings.TrimSpace(string(stamp)) != "7.0.6" {
		t.Errorf("crew's server stamp = %q", stamp)
	}
	if !workspace.MigrationPending() {
		t.Error("after a restore to 7.x the records are pre-8.0 again")
	}
}

func TestParseRestoreArgs(t *testing.T) {
	a, err := parseRestoreArgs([]string{"--version=7.0.6", "--yes", "--wait"})
	if err != nil || a.version != "7.0.6" || !a.yes || !a.wait {
		t.Errorf("args = %+v (%v)", a, err)
	}
	if a, err := parseRestoreArgs([]string{"abc", "--version=7.0.6"}); err != nil || a.id != "abc" {
		t.Errorf("a backup and the release to reinstall: %+v (%v)", a, err)
	}
	if _, err := parseRestoreArgs([]string{"--force"}); err == nil {
		t.Error("an unknown flag was accepted")
	}
}

// A remote that cannot be reached is listed with the command to run there;
// the main is restored anyway.
func TestRestore_UnreachableRemoteIsListed(t *testing.T) {
	tmp := cliConfig(t)
	restoreTestSeams(t)
	writePre8(t, "ws")
	os.MkdirAll(filepath.Join(tmp, "voiceos"), 0o755)
	os.WriteFile(filepath.Join(tmp, "voiceos", "machines.json"), []byte(`[{"id":"vm1","host":"dev@vm1","name":"vm1"}]`), 0o644)
	m, _ := backup.Take("7.0.6", nil)
	restoreRemote = func(string, []string) (string, error) { return "", os.ErrDeadlineExceeded }
	st := runRestore(m.ID, "7.0.6")
	if st.Error != "" || len(st.Remotes) != 1 || !strings.Contains(st.Remotes[0], "crew restore --version=7.0.6") {
		t.Errorf("status = %+v", st)
	}
}

func containsAll(list []string, want ...string) bool {
	have := map[string]bool{}
	for _, s := range list {
		have[s] = true
	}
	for _, w := range want {
		if !have[w] {
			return false
		}
	}
	return true
}

func keys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// A backup that kept no binaries downloads the release it is of, or the one
// named; with neither it is refused before anything changes.
func TestRestoreVersion(t *testing.T) {
	for _, tt := range []struct {
		name  string
		m     backup.Manifest
		asked string
		want  string
	}{
		{"kept binaries: its own, even a dev build", backup.Manifest{Version: "dev-abc", Binaries: []string{"crew"}}, "7.0.6", "dev-abc"},
		{"a release with nothing kept", backup.Manifest{Version: "7.0.6"}, "", "7.0.6"},
		{"unknown, named", backup.Manifest{Version: backup.UnknownVersion}, "7.0.5", "7.0.5"},
		{"unknown, not named", backup.Manifest{ID: "b1", Version: backup.UnknownVersion}, "", ""},
		{"unknown, a dev build named", backup.Manifest{ID: "b1", Version: backup.UnknownVersion}, "dev", ""},
	} {
		got, err := restoreVersion(tt.m, tt.asked)
		if got != tt.want || (err == nil) != (tt.want != "") {
			t.Errorf("%s: %q, %v", tt.name, got, err)
		}
	}
}

func TestReinstallBinaries_DownloadsWhenNoneKept(t *testing.T) {
	cliConfig(t)
	restoreTestSeams(t)
	var downloaded []string
	prev := downloadRelease
	downloadRelease = func(name, version, target string) error {
		downloaded = append(downloaded, name+"@"+version)
		return nil
	}
	t.Cleanup(func() { downloadRelease = prev })

	os.MkdirAll(filepath.Dir(voice.Binary()), 0o755)
	installed, err := reinstallBinaries("x", backup.Manifest{Version: backup.UnknownVersion}, "7.0.6")
	if err != nil || len(installed) != 2 {
		t.Fatalf("%v %v", installed, err)
	}
	if strings.Join(downloaded, " ") != "crew@7.0.6 voiceos@7.0.6" {
		t.Errorf("downloaded %v", downloaded)
	}
	if stamp, _ := os.ReadFile(voice.Binary() + ".version"); strings.TrimSpace(string(stamp)) != "7.0.6" {
		t.Errorf("crew's server stamp = %q", stamp)
	}
}

// --version picks that version's newest backup, else the one whose crew is
// unknown (an update by 7.x kept nothing); no argument is the newest.
func TestPickBackup(t *testing.T) {
	cliConfig(t)
	writePre8(t, "ws")
	unknown, _ := backup.Take(backup.UnknownVersion, nil)
	time.Sleep(1100 * time.Millisecond)
	dev, _ := backup.Take("dev-abc", nil)
	for _, tt := range []struct {
		a    restoreArgs
		want string
	}{
		{restoreArgs{}, dev.ID},
		{restoreArgs{version: "dev-abc"}, dev.ID},
		{restoreArgs{version: "7.0.6"}, unknown.ID},
		{restoreArgs{id: unknown.ID}, unknown.ID},
	} {
		if m, err := pickBackup(tt.a); err != nil || m.ID != tt.want {
			t.Errorf("%+v: %s (%v), want %s", tt.a, m.ID, err, tt.want)
		}
	}
}

func TestRestoreVerdict(t *testing.T) {
	if _, over := restoreVerdict(restoreStatus{Phase: "starting"}, true); over {
		t.Error("over while the session runs")
	}
	if st, over := restoreVerdict(restoreStatus{Phase: "starting"}, false); !over || st.Error == "" {
		t.Errorf("a runner that died before writing anything: %+v %v", st, over)
	}
	if st, over := restoreVerdict(restoreStatus{Done: true}, false); !over || st.Error != "" {
		t.Errorf("done: %+v %v", st, over)
	}
}

// A backup holding pre-2.0 flat workspaces is refused before anything
// changes: the migration moved their checkouts.
func TestPlanRestore_RefusesFlat(t *testing.T) {
	cliConfig(t)
	os.WriteFile(config.WorkspaceFile("old"), []byte(`{"name":"old","projects":[{"name":"api"}]}`), 0o644)
	m, _ := backup.Take("7.0.6", nil)
	if _, err := planRestore(m, ""); err == nil || !strings.Contains(err.Error(), "old") {
		t.Errorf("err = %v", err)
	}
}

// A backup an older crew took with no binaries plans "binaries": [] — the
// page reads restore --dry-run --json.
func TestPlanRestore_NoBinariesIsEmptyList(t *testing.T) {
	cliConfig(t)
	m, _ := backup.Take("7.0.6", nil)
	m.Binaries = nil
	plan, err := planRestore(m, "")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(plan)
	if !strings.Contains(string(data), `"binaries":[]`) {
		t.Errorf("plan %s", data)
	}
}
