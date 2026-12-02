package workspace

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/project"
)

// twoStreams is one project whose two workstreams hold different repos, on
// real git: ws/main = [api], ws/wrk2 = [web]. A reader still on the shared
// list would see both repos in both.
func twoStreams(t *testing.T) (main, wrk2 Ref) {
	t.Helper()
	tmp := setupTestConfig(t)
	for _, name := range []string{"api", "web"} {
		repo := filepath.Join(tmp, "repos", name)
		os.MkdirAll(repo, 0o755)
		initRepo(t, repo)
		project.Add(project.Project{Name: name, Path: repo, DevServers: []project.DevServer{{Name: name, Port: 3000, Command: "sleep 30"}}})
	}
	main, wrk2 = Ref{Workspace: "ws", Worktree: DefaultWorktree}, Ref{Workspace: "ws", Worktree: "wrk2"}
	if err := AddWorkstream(main, WorkstreamSpec{Repos: []ProjectSpec{{Name: "api"}}}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := AddWorkstream(wrk2, WorkstreamSpec{Repos: []ProjectSpec{{Name: "web"}}}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	return main, wrk2
}

func names(projects []ResolvedProject) string {
	out := make([]string, 0, len(projects))
	for _, p := range projects {
		out = append(out, p.Name)
	}
	return strings.Join(out, ",")
}

func TestTwoStreams_EachSeesOnlyItsOwnRepos(t *testing.T) {
	main, wrk2 := twoStreams(t)

	for ref, want := range map[Ref]string{main: "api", wrk2: "web"} {
		res, err := Resolve(ref)
		if err != nil || names(res.Projects) != want {
			t.Errorf("Resolve(%s) = %s (%v), want %s", ref, names(res.Projects), err, want)
		}
		if _, err := os.Stat(WorktreePath(ref, want)); err != nil {
			t.Errorf("%s has no checkout of %s: %v", ref, want, err)
		}
	}
	if _, err := os.Stat(WorktreePath(wrk2, "api")); !os.IsNotExist(err) {
		t.Errorf("wrk2 should have no api checkout: %v", err)
	}

	// The status orders and counts only its own runners.
	st, _ := SetupStatus(wrk2)
	if len(st.Projects) != 1 || st.Projects[0].Project != "web" {
		t.Errorf("wrk2 status = %+v", st.Projects)
	}
	// Setup and verify of one name only its own repos.
	if err := Setup(wrk2, CheckoutOptions{}, []string{"api"}); err == nil || !strings.Contains(err.Error(), "not in ws/wrk2") {
		t.Errorf("setup of a repo another workstream holds: %v", err)
	}

	// Health recorded on one stays off the other.
	recordMerged(main, []string{"api"}, []Issue{{Stage: StageInstall, Project: "api", Detail: "boom"}})
	if h := recorded(t, wrk2); h != nil {
		t.Errorf("wrk2 picked up main's issue: %+v", h)
	}

	// Removal cost counts only that workstream's checkouts.
	cost, err := WorktreeRemovalCost(wrk2)
	if err != nil || len(cost.Checkouts) != 1 || cost.Checkouts[0].Project != "web" {
		t.Errorf("removal cost = %+v (%v)", cost, err)
	}

	// The project-wide list has each repo once.
	ws, _ := Load("ws")
	if all := ws.AllMembers(); len(all) != 2 || all[0].Name != "api" || all[1].Name != "web" {
		t.Errorf("AllMembers = %+v", all)
	}
}

func TestTwoStreams_RemovingARepoTouchesOneWorkstream(t *testing.T) {
	main, wrk2 := twoStreams(t)
	if err := AddRepos(wrk2, []ProjectSpec{{Name: "api"}}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := RemoveRepo(wrk2, "api"); err != nil {
		t.Fatal(err)
	}
	if res, _ := Resolve(main); names(res.Projects) != "api" {
		t.Errorf("main lost its api: %s", names(res.Projects))
	}
	if _, err := os.Stat(WorktreePath(main, "api")); err != nil {
		t.Errorf("main's checkout went with wrk2's: %v", err)
	}
	if err := RemoveRepo(wrk2, "api"); err == nil || !strings.Contains(err.Error(), "not in ws/wrk2") {
		t.Errorf("removing it twice: %v", err)
	}
}

// A direct repo has one owner: add repo is refused naming it, and works once
// the owner lets go.
func TestDirectRepo_AddRepoRespectsTheOwner(t *testing.T) {
	main, wrk2 := twoStreams(t)
	if err := RemoveRepo(main, "api"); err != nil {
		t.Fatal(err)
	}
	if err := AddRepos(main, []ProjectSpec{{Name: "api", Mode: ModeDirect}}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := AddRepos(wrk2, []ProjectSpec{{Name: "api", Mode: ModeDirect}}, CheckoutOptions{}); err == nil || !strings.Contains(err.Error(), "already used directly by ws/main") {
		t.Errorf("a second direct owner: %v", err)
	}
	if err := RemoveRepo(main, "api"); err != nil {
		t.Fatal(err)
	}
	if err := AddRepos(wrk2, []ProjectSpec{{Name: "api", Mode: ModeDirect}}, CheckoutOptions{}); err != nil {
		t.Errorf("after the owner let go: %v", err)
	}
}

func TestCopyRefusal(t *testing.T) {
	if err := copyRefusal("ws/main", []WorkspaceProject{{Name: "api"}}); err != nil {
		t.Errorf("no direct repo: %v", err)
	}
	if err := copyRefusal("ws/main", []WorkspaceProject{{Name: "api"}, {Name: "web", Mode: ModeDirect}}); err == nil || !strings.Contains(err.Error(), "'web' directly") {
		t.Errorf("a direct repo: %v", err)
	}
}

// --like copies the source's repos and overrides, and leaves no file behind
// when it is refused; a folder that is not there leaves none either.
func TestAddWorkstream_LikeAndRefusalsLeaveNothing(t *testing.T) {
	main, _ := twoStreams(t)
	SetOverride(main, "API_URL", "https://dev")
	copy := Ref{Workspace: "ws", Worktree: "copy"}
	if err := AddWorkstream(copy, WorkstreamSpec{Like: &main}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	res, _ := Resolve(copy)
	if names(res.Projects) != "api" || res.Overrides["API_URL"] != "https://dev" {
		t.Errorf("copy = %s, overrides %v", names(res.Projects), res.Overrides)
	}

	t.Setenv("HOME", t.TempDir())
	if err := AddWorkstream(Ref{Workspace: "notes", Worktree: "main"}, WorkstreamSpec{Dir: "/nowhere/at/all"}, CheckoutOptions{}); err == nil {
		t.Fatal("a missing folder should be refused")
	}
	if _, err := os.Stat(config.WorkspaceFile("notes")); !os.IsNotExist(err) {
		t.Errorf("a refused folder workstream left its project file: %v", err)
	}
	if err := AddWorkstream(Ref{Workspace: "other", Worktree: "main"}, WorkstreamSpec{Repos: []ProjectSpec{{Name: "ghost"}}}, CheckoutOptions{}); err == nil {
		t.Fatal("an unknown repo should be refused")
	}
	if _, err := os.Stat(config.WorkspaceFile("other")); !os.IsNotExist(err) {
		t.Errorf("a refused workstream left its project file: %v", err)
	}
}

// writePre8 writes a project file exactly as a 7.x crew did: one shared repo
// list, worktrees without their own, and no schema record.
func writePre8(t *testing.T, name string, projects []WorkspaceProject, worktrees ...Worktree) {
	t.Helper()
	data, _ := json.Marshal(map[string]any{"name": name, "projects": projects, "worktrees": worktrees})
	os.MkdirAll(config.WorkspacesDir, 0o755)
	if err := os.WriteFile(config.WorkspaceFile(name), data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestLoad_PreEightCopiesMembersOntoEveryWorktree(t *testing.T) {
	setupTestConfig(t)
	writePre8(t, "ws", []WorkspaceProject{{Name: "api"}}, Worktree{Name: "main"}, Worktree{Name: "wrk1"}, Worktree{Name: "notes", Dir: "/tmp"})
	ws, err := Load("ws")
	if err != nil {
		t.Fatal(err)
	}
	if len(ws.Worktrees[0].Projects) != 1 || len(ws.Worktrees[1].Projects) != 1 || ws.Worktrees[2].Projects != nil {
		t.Fatalf("worktrees = %+v", ws.Worktrees)
	}
	ws.Worktrees[0].Projects[0].Name = "changed"
	if ws.Worktrees[1].Projects[0].Name != "api" {
		t.Error("the copies share one slice")
	}
	if ws.LegacyProjects != nil {
		t.Error("the shared list should be gone once copied")
	}
}

// Before the migration 8.0 reads everything and refuses every change, so an
// old Voice OS still running never sees half-written records.
func TestPendingMigration_ReadsServeWritesRefuse(t *testing.T) {
	setupTestConfig(t)
	t.Setenv("HOME", t.TempDir())
	writePre8(t, "ws", []WorkspaceProject{{Name: "api"}}, Worktree{Name: "main"})
	ref := Ref{Workspace: "ws", Worktree: "main"}
	if !MigrationPending() {
		t.Fatal("a pre-8.0 file is pending")
	}
	if _, err := Resolve(ref); err != nil {
		t.Errorf("Resolve: %v", err)
	}
	if names, err := List(); err != nil || len(names) != 1 {
		t.Errorf("List: %v %v", names, err)
	}
	if _, err := ListChats(); err != nil {
		t.Errorf("ListChats: %v", err)
	}
	for name, err := range map[string]error{
		"Save":          Save(&Workspace{Name: "x"}),
		"AddWorkstream": AddWorkstream(Ref{Workspace: "ws", Worktree: "new"}, WorkstreamSpec{}, CheckoutOptions{}),
		"AddRepos":      AddRepos(ref, []ProjectSpec{{Name: "api"}}, CheckoutOptions{}),
		"RemoveRepo":    RemoveRepo(ref, "api"),
		"SetOverride":   SetOverride(ref, "A", "b"),
		"AddChat":       func() error { _, err := AddChat("", ""); return err }(),
	} {
		if !errors.Is(err, ErrMigrationPending) {
			t.Errorf("%s: %v, want ErrMigrationPending", name, err)
		}
	}
	if _, _, err := RenameWorktree(ref, "renamed"); !errors.Is(err, ErrMigrationPending) {
		t.Errorf("RenameWorktree: %v", err)
	}
	if err := RemoveWorktree("ws", "main"); !errors.Is(err, ErrMigrationPending) {
		t.Errorf("RemoveWorktree: %v", err)
	}
	if _, err := os.Stat(config.WorkspaceFile("x")); !os.IsNotExist(err) {
		t.Error("a refused save wrote its file")
	}
}

// A crash after the project files were rewritten but before the schema
// record leaves the migration pending; a rerun ends where one clean run does.
func TestMigrate8_CrashBeforeSchemaConverges(t *testing.T) {
	setupTestConfig(t)
	writePre8(t, "ws", []WorkspaceProject{{Name: "api"}}, Worktree{Name: "main"}, Worktree{Name: "wrk1"})
	if err := Migrate8(); err != nil {
		t.Fatal(err)
	}
	clean, _ := os.ReadFile(config.WorkspaceFile("ws"))

	os.Remove(schemaFile())
	if !MigrationPending() {
		t.Fatal("no schema record: still pending")
	}
	if err := Migrate8(); err != nil {
		t.Fatal(err)
	}
	again, _ := os.ReadFile(config.WorkspaceFile("ws"))
	if string(again) != string(clean) || MigrationPending() {
		t.Errorf("rerun differs:\n%s\nvs\n%s", again, clean)
	}
}

// The pre-2.0 flat layout folds into worktrees that each keep their own repos.
func TestMigrate8_FlatFoldKeepsOwnMembers(t *testing.T) {
	setupTestConfig(t)
	legacyWorkspaceWithCheckout(t, "ws-wrk1", "api")
	web := filepath.Join(config.ConfigDir, "repos", "web")
	os.MkdirAll(web, 0o755)
	initRepo(t, web)
	project.Add(project.Project{Name: "web", Path: web})
	saveLegacy(t, "ws-wrk2", WorkspaceProject{Name: "api"}, WorkspaceProject{Name: "web", Mode: ModeDirect})
	os.Remove(schemaFile()) // the fixtures were written as 7.x would have

	if err := Migrate8(); err != nil {
		t.Fatal(err)
	}
	ws, err := Load("ws")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string][]WorkspaceProject{}
	for _, wt := range ws.Worktrees {
		got[wt.Name] = wt.Projects
	}
	if len(got["wrk1"]) != 1 || got["wrk1"][0].Name != "api" || len(got["wrk2"]) != 2 || !IsDirect(got["wrk2"][1]) {
		t.Errorf("worktrees = %+v", got)
	}
}

func TestMigrate8_LeavesChecksAlone(t *testing.T) {
	setupTestConfig(t)
	writePre8(t, "ws", []WorkspaceProject{{Name: "api"}}, Worktree{Name: "main"})
	os.MkdirAll(ChecksDir(), 0o755)
	check := []byte(`{"project":"api","at":"2026-11-01T10:00:00Z","worktree":{"name":"api"}}`)
	os.WriteFile(checkFile("api"), check, 0o644)
	if err := Migrate8(); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(checkFile("api")); string(got) != string(check) {
		t.Errorf("check record changed: %s", got)
	}
}

// Only the pre-2.0 flat step moves checkouts, so only it waits for that
// workspace's dev servers; it names them.
func TestFlatMovesBlocked_NamesLiveDevServers(t *testing.T) {
	setupTestConfig(t)
	saveLegacy(t, "ws-wrk1", WorkspaceProject{Name: "api"})
	live, err := flatMovesBlocked(func(s dev.Slug) bool { return s == "ws-wrk1" })
	if err != nil || len(live) != 1 || !strings.Contains(live[0], "crew dev stop ws-wrk1") {
		t.Errorf("live = %v (%v)", live, err)
	}
	if live, _ := flatMovesBlocked(func(dev.Slug) bool { return false }); len(live) != 0 {
		t.Errorf("nothing running: %v", live)
	}
}
