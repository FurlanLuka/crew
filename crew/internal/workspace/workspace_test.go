package workspace

import (
	"encoding/json"
	"fmt"
	"os"
	osexec "os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/trash"
)

func setupTestConfig(t *testing.T) string {
	t.Helper()
	tmp := t.TempDir()
	config.ConfigDir = tmp
	config.WorkspacesDir = filepath.Join(tmp, "workspaces")
	config.TrashDir = filepath.Join(tmp, "trash")
	config.ProjectsDir = filepath.Join(tmp, "projects")
	config.ClaudeConfigDir = filepath.Join(tmp, "claude")
	os.MkdirAll(config.WorkspacesDir, 0o755)
	os.MkdirAll(config.ClaudeConfigDir, 0o755)
	// Trashed checkouts stay put so tests can look at them.
	trash.DisableSweepForTest(t)
	// Smoke starts and removals StopProxyIfIdle on the shared tmux server; a
	// name of our own keeps that away from a live proxy and from other
	// packages' tests.
	prev := dev.ProxySessionName
	dev.ProxySessionName = fmt.Sprintf("crew-test-proxy-%d", os.Getpid())
	t.Cleanup(func() {
		exec.KillTmuxSession(dev.ProxySessionName)
		dev.ProxySessionName = prev
	})
	inlineRunners(t)
	// The runner's pid is this process, which never exits: the wait for
	// it would always run to its limit.
	prevExit := RunnerExitWait
	RunnerExitWait = 50 * time.Millisecond
	t.Cleanup(func() { RunnerExitWait = prevExit })
	return tmp
}

// inlineRunners makes StartSetup run each job here, one after another,
// before returning: under go test the crew binary is the test binary, and
// a test that creates a worktree wants it made when the call returns. A
// test about the background itself calls backgroundRunners.
func inlineRunners(t *testing.T) {
	t.Helper()
	prev := SpawnRunner
	SpawnRunner = func(ref Ref, job ProjectJob) error { return RunProjectSetup(ref, job) }
	t.Cleanup(func() { SpawnRunner = prev })
}

// backgroundRunners runs each job in a goroutine of this process — the
// real shape, minus tmux. Every runner is awaited at cleanup so none
// outlives the temp dir.
func backgroundRunners(t *testing.T) {
	t.Helper()
	prev := SpawnRunner
	var wg sync.WaitGroup
	SpawnRunner = func(ref Ref, job ProjectJob) error {
		wg.Add(1)
		go func() {
			defer wg.Done()
			RunProjectSetup(ref, job)
		}()
		return nil
	}
	t.Cleanup(func() {
		wg.Wait()
		SpawnRunner = prev
	})
}

// recorded is the worktree's health as it stands on disk.
func recorded(t *testing.T, ref Ref) *Health {
	t.Helper()
	res, err := Resolve(ref)
	if err != nil {
		t.Fatalf("Resolve %s: %v", ref, err)
	}
	return res.Health
}

// stepsOf is "project:step" for every step a runner ran on a worktree, in
// order, skipped ones left out — what the progress callback used to say.
func stepsOf(t *testing.T, ref Ref) []string {
	t.Helper()
	st, err := SetupStatus(ref)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, p := range st.Projects {
		for _, s := range p.Steps {
			if s.Status != StepSkipped {
				out = append(out, p.Project+":"+s.Name)
			}
		}
	}
	return out
}

func TestCreateLoadSave(t *testing.T) {
	setupTestConfig(t)

	if err := Create("test-ws"); err != nil {
		t.Fatalf("Create: %v", err)
	}

	ws, err := Load("test-ws")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if ws.Name != "test-ws" {
		t.Errorf("Name = %q, want %q", ws.Name, "test-ws")
	}
	if len(ws.AllMembers()) != 0 {
		t.Errorf("Projects = %d, want 0", len(ws.AllMembers()))
	}

	ws.Worktrees[0].Projects = append(ws.Worktrees[0].Projects, WorkspaceProject{Name: "api"})
	if err := Save(ws); err != nil {
		t.Fatalf("Save: %v", err)
	}

	ws2, err := Load("test-ws")
	if err != nil {
		t.Fatalf("Load after save: %v", err)
	}
	if len(ws2.AllMembers()) != 1 {
		t.Errorf("Projects after save = %d, want 1", len(ws2.AllMembers()))
	}
	if ws2.AllMembers()[0].Name != "api" {
		t.Errorf("Project name = %q, want %q", ws2.AllMembers()[0].Name, "api")
	}
}

func TestExists(t *testing.T) {
	setupTestConfig(t)

	if Exists("nope") {
		t.Error("Exists should be false for non-existent workspace")
	}

	if err := Create("exists-test"); err != nil {
		t.Fatalf("Create: %v", err)
	}
	if !Exists("exists-test") {
		t.Error("Exists should be true after Create")
	}
}

func TestCreateDuplicate(t *testing.T) {
	setupTestConfig(t)

	if err := Create("dup-test"); err != nil {
		t.Fatalf("Create: %v", err)
	}

	err := Create("dup-test")
	if err == nil {
		t.Error("Create should fail for duplicate workspace")
	}
}

func TestRemoveWorkspace(t *testing.T) {
	setupTestConfig(t)

	if err := Create("rm-test"); err != nil {
		t.Fatalf("Create: %v", err)
	}
	if !Exists("rm-test") {
		t.Fatal("workspace should exist after create")
	}

	if err := Remove("rm-test"); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if Exists("rm-test") {
		t.Error("workspace should not exist after remove")
	}
}

func TestList(t *testing.T) {
	setupTestConfig(t)

	if err := Create("alpha"); err != nil {
		t.Fatalf("Create alpha: %v", err)
	}
	if err := Create("beta"); err != nil {
		t.Fatalf("Create beta: %v", err)
	}

	names, err := List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(names) != 2 {
		t.Fatalf("List returned %d names, want 2", len(names))
	}
}

func TestListSummaries(t *testing.T) {
	setupTestConfig(t)

	if err := Create("sum-ws"); err != nil {
		t.Fatalf("Create: %v", err)
	}
	ws, _ := Load("sum-ws")
	ws.Worktrees[0].Projects = append(ws.Worktrees[0].Projects,
		WorkspaceProject{Name: "p1"},
		WorkspaceProject{Name: "p2"},
	)
	Save(ws)

	summaries, err := ListSummaries()
	if err != nil {
		t.Fatalf("ListSummaries: %v", err)
	}
	if len(summaries) != 1 {
		t.Fatalf("ListSummaries returned %d, want 1", len(summaries))
	}

	// One row per worktree: a fresh workspace has exactly its default one.
	s := summaries[0]
	if s.Name != "sum-ws/"+DefaultWorktree {
		t.Errorf("Name = %q, want %q", s.Name, "sum-ws/"+DefaultWorktree)
	}
	if s.Workspace != "sum-ws" || s.Worktree != DefaultWorktree {
		t.Errorf("split = (%q, %q), want (sum-ws, %s)", s.Workspace, s.Worktree, DefaultWorktree)
	}
	if s.ProjectCount != 2 {
		t.Errorf("ProjectCount = %d, want 2", s.ProjectCount)
	}
	if want := WorktreeDir(Ref{Workspace: "sum-ws", Worktree: DefaultWorktree}); s.Path != want {
		t.Errorf("Path = %q, want %q", s.Path, want)
	}
}

func TestListSummaries_OneRowPerWorktree(t *testing.T) {
	setupTestConfig(t)
	Save(&Workspace{Name: "multi", Worktrees: []Worktree{{Name: "wrk1"}, {Name: "wrk2"}}})

	summaries, err := ListSummaries()
	if err != nil {
		t.Fatalf("ListSummaries: %v", err)
	}
	if len(summaries) != 2 {
		t.Fatalf("got %d rows, want one per worktree", len(summaries))
	}
	if summaries[0].Name != "multi/wrk1" || summaries[1].Name != "multi/wrk2" {
		t.Errorf("rows = %q, %q", summaries[0].Name, summaries[1].Name)
	}
}

// TestSummaryJSONKeys locks the snake_case wire format used by `crew ls workspaces --json`.
func TestSummaryJSONKeys(t *testing.T) {
	data, err := json.Marshal(Summary{
		Name:         "ws/wt",
		Workspace:    "ws",
		Worktree:     "wt",
		Path:         "/p",
		ProjectCount: 3,
		DevRunning:   true,
	})
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	want := `{"name":"ws/wt","workspace":"ws","worktree":"wt","path":"/p","project_count":3,"dev_running":true,"installing":false}`
	if string(data) != want {
		t.Errorf("Summary JSON = %s, want %s", data, want)
	}
}

func TestWorktreePath(t *testing.T) {
	tmp := t.TempDir()
	config.WorkspacesDir = filepath.Join(tmp, "workspaces")

	got := WorktreePath(Ref{Workspace: "wrk1"}, "api")
	want := filepath.Join(config.WorkspacesDir, "wrk1", "api")
	if got != want {
		t.Errorf("WorktreePath = %q, want %q", got, want)
	}
}

func TestResolvePathsPerMode(t *testing.T) {
	setupTestConfig(t)

	project.Add(project.Project{Name: "api", Path: "/canonical/api"})
	project.Add(project.Project{Name: "web", Path: "/canonical/web"})
	Save(&Workspace{Name: "ws", LegacyProjects: []WorkspaceProject{
		{Name: "api"},
		{Name: "web", Mode: ModeDirect},
	}})

	res, err := Resolve(Ref{Workspace: "ws"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}

	if want := WorktreePath(Ref{Workspace: "ws"}, "api"); res.Projects[0].Path != want {
		t.Errorf("worktree path = %q, want %q", res.Projects[0].Path, want)
	}
	if res.Projects[1].Path != "/canonical/web" {
		t.Errorf("direct path = %q, want %q", res.Projects[1].Path, "/canonical/web")
	}
}

func TestIsDirect(t *testing.T) {
	cases := []struct {
		mode string
		want bool
	}{
		{"", false},
		{"worktree", false},
		{"direct", true},
		{"weird", false},
	}
	for _, c := range cases {
		got := IsDirect(WorkspaceProject{Mode: c.mode})
		if got != c.want {
			t.Errorf("IsDirect(%q) = %v, want %v", c.mode, got, c.want)
		}
	}
}

func TestWorkspaceProjectJSON_RoundTrip(t *testing.T) {
	// Empty mode round-trips through "" (omitempty keeps JSON tidy).
	worktree := WorkspaceProject{Name: "api"}
	data, err := json.Marshal(worktree)
	if err != nil {
		t.Fatalf("marshal worktree: %v", err)
	}
	if strings.Contains(string(data), "\"mode\"") {
		t.Errorf("worktree JSON should omit mode field, got %s", data)
	}
	var decoded WorkspaceProject
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if IsDirect(decoded) {
		t.Error("decoded worktree should not be direct")
	}

	// Direct mode round-trips faithfully.
	direct := WorkspaceProject{Name: "api", Mode: ModeDirect}
	data, err = json.Marshal(direct)
	if err != nil {
		t.Fatalf("marshal direct: %v", err)
	}
	if !strings.Contains(string(data), "\"mode\":\"direct\"") {
		t.Errorf("direct JSON missing mode field, got %s", data)
	}
	var decoded2 WorkspaceProject
	if err := json.Unmarshal(data, &decoded2); err != nil {
		t.Fatalf("unmarshal direct: %v", err)
	}
	if !IsDirect(decoded2) {
		t.Error("decoded direct should be direct")
	}

	// Old JSONs without mode decode as worktree; their role key is ignored
	// and not written back.
	var legacy WorkspaceProject
	if err := json.Unmarshal([]byte(`{"name":"api","role":"r"}`), &legacy); err != nil {
		t.Fatalf("unmarshal legacy: %v", err)
	}
	if IsDirect(legacy) || legacy.Name != "api" {
		t.Errorf("legacy entry = %+v", legacy)
	}
	if out, _ := json.Marshal(legacy); string(out) != `{"name":"api"}` {
		t.Errorf("re-marshalled legacy entry = %s, want the role gone", out)
	}
}

// A workspace file written before 4.0 carries a role per member: it loads,
// resolves, and the next save drops the key.
func TestLoad_LegacyRoleIgnoredAndDropped(t *testing.T) {
	setupTestConfig(t)
	raw := `{"name":"ws","projects":[{"name":"api","role":"backend"}],"worktrees":[{"name":"main"}]}`
	if err := os.WriteFile(config.WorkspaceFile("ws"), []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	ws, err := Load("ws")
	if err != nil || len(ws.AllMembers()) != 1 || ws.AllMembers()[0].Name != "api" {
		t.Fatalf("Load = %+v, %v", ws, err)
	}
	if _, err := Resolve(Ref{Workspace: "ws"}); err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	// A pre-8.0 file holds writes until the migration has run.
	if err := Update("ws", func(*Workspace) error { return nil }); err != ErrMigrationPending {
		t.Fatalf("a write before the migration: %v", err)
	}
	if err := Migrate8(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(config.WorkspaceFile("ws"))
	if strings.Contains(string(data), "role") {
		t.Errorf("role key survived the save:\n%s", data)
	}
}

func TestWorkspaceDir(t *testing.T) {
	tmp := t.TempDir()
	config.WorkspacesDir = filepath.Join(tmp, "workspaces")

	got := WorkspaceDir("wrk1")
	want := filepath.Join(config.WorkspacesDir, "wrk1")
	if got != want {
		t.Errorf("WorkspaceDir = %q, want %q", got, want)
	}
}

func TestGeneratePrompt(t *testing.T) {
	setupTestConfig(t)

	res := newTestWorkspace(t, "prompt-test", []WorkspaceProject{
		{Name: "api"},
		{Name: "web"},
	})

	text, err := GeneratePrompt(res)
	if err != nil {
		t.Fatalf("GeneratePrompt: %v", err)
	}

	if !containsAll(text, "**api** [worktree]", "**web** [worktree]") {
		t.Error("prompt should list each project with its mode")
	}
	if !containsAll(text, "worktree") {
		t.Error("prompt should mention worktree (all workspace projects are worktrees now)")
	}
	if strings.Contains(text, "agent team") {
		t.Errorf("prompt must not instruct agent-team creation, got:\n%s", text)
	}
}

func TestGeneratePrompt_WritesFile(t *testing.T) {
	setupTestConfig(t)

	res := newTestWorkspace(t, "file-test", []WorkspaceProject{{Name: "p"}})

	GeneratePrompt(res)

	path := PromptFilePath(Ref{Workspace: "file-test"})
	if _, err := os.Stat(path); err != nil {
		t.Errorf("prompt file not created at %s", path)
	}
}

func TestBuildDevProjects(t *testing.T) {
	setupTestConfig(t)

	project.Add(project.Project{
		Name: "api",
		Path: "/base/api",
		DevServers: []project.DevServer{
			{Name: "server", Port: 3000, Command: "npm start"},
		},
	})
	project.Add(project.Project{
		Name: "web",
		Path: "/base/web",
	})

	Save(&Workspace{Name: "test-ws", LegacyProjects: []WorkspaceProject{
		{Name: "api"},
		{Name: "web"},
	}})

	res, err := Resolve(Ref{Workspace: "test-ws"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}

	result := res.DevProjects()
	if len(result) != 1 {
		t.Fatalf("DevProjects returned %d projects, want 1 (web has no dev servers)", len(result))
	}
	expectedPath := WorktreePath(Ref{Workspace: "test-ws"}, "api")
	if result[0].Path != expectedPath {
		t.Errorf("Path = %q, want %q", result[0].Path, expectedPath)
	}
	if len(result[0].DevServers) != 1 {
		t.Errorf("DevServers = %d, want 1", len(result[0].DevServers))
	}
}

func TestPromptFilePath(t *testing.T) {
	tmp := t.TempDir()
	config.ConfigDir = tmp

	got := PromptFilePath(Ref{Workspace: "myws"})
	want := filepath.Join(tmp, "prompt-myws.md")
	if got != want {
		t.Errorf("PromptFilePath = %q, want %q", got, want)
	}
}

func TestCodeWorkspaceFilePath(t *testing.T) {
	tmp := t.TempDir()
	config.ConfigDir = tmp

	got := CodeWorkspaceFilePath(Ref{Workspace: "myws"})
	want := filepath.Join(tmp, "myws.code-workspace")
	if got != want {
		t.Errorf("CodeWorkspaceFilePath = %q, want %q", got, want)
	}
}

func TestRemove_CleansUpDirectory(t *testing.T) {
	setupTestConfig(t)

	if err := Create("cleanup-test"); err != nil {
		t.Fatalf("Create: %v", err)
	}

	dir := WorkspaceDir("cleanup-test")
	if _, err := os.Stat(dir); err != nil {
		t.Fatal("workspace directory should exist after create")
	}

	if err := Remove("cleanup-test"); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Error("workspace directory should not exist after remove")
	}
	if Exists("cleanup-test") {
		t.Error("workspace JSON should not exist after remove")
	}
}

func TestDevProjects_MissingProject(t *testing.T) {
	setupTestConfig(t)

	Save(&Workspace{Name: "ws", LegacyProjects: []WorkspaceProject{{Name: "ghost"}}})
	res, err := Resolve(Ref{Workspace: "ws"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if result := res.DevProjects(); len(result) != 0 {
		t.Errorf("DevProjects returned %d projects, want 0 for missing pool project", len(result))
	}
}

func TestDetectDefaultBranch_Fallback(t *testing.T) {
	dir := t.TempDir()
	branch := DefaultBranch(dir)
	if branch != "HEAD" {
		t.Errorf("DefaultBranch for non-git dir = %q, want %q", branch, "HEAD")
	}
}

func TestCreateCreatesDirectory(t *testing.T) {
	setupTestConfig(t)

	if err := Create("dir-test"); err != nil {
		t.Fatalf("Create: %v", err)
	}

	dir := WorkspaceDir("dir-test")
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatalf("workspace directory not created: %v", err)
	}
	if !info.IsDir() {
		t.Error("workspace path should be a directory")
	}
}

// ── Direct mode ──

// initRepo turns dir into a tiny git repo with an initial commit, so it can be
// used as a project pool entry for direct-mode tests.
// addProject is AddProjects with one spec — the tests' one-liner.
func addProject(wsName, projName, mode string, opts CheckoutOptions) error {
	_, err := AddProjects(wsName, []ProjectSpec{{Name: projName, Mode: mode}}, opts)
	return err
}

func initRepo(t *testing.T, dir string) {
	t.Helper()
	for _, args := range [][]string{
		{"init", "--initial-branch=main"},
		{"-c", "user.email=a@b", "-c", "user.name=test", "commit", "--allow-empty", "-m", "init"},
	} {
		cmd := osexec.Command("git", append([]string{"-C", dir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
}

func TestAddProject_DirectMode_NoWorktreeCreated(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	initRepo(t, repo)
	project.Add(project.Project{Name: "api", Path: repo})

	if err := Create("ws"); err != nil {
		t.Fatalf("Create: %v", err)
	}
	if err := addProject("ws", "api", ModeDirect, CheckoutOptions{}); err != nil {
		t.Fatalf("AddProject direct: %v", err)
	}

	// No worktree should have been created under the workspaces tree.
	wt := WorktreePath(Ref{Workspace: "ws"}, "api")
	if _, err := os.Stat(wt); !os.IsNotExist(err) {
		t.Errorf("worktree dir %s should not exist for direct mode", wt)
	}

	ws, err := Load("ws")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(ws.AllMembers()) != 1 || !IsDirect(ws.AllMembers()[0]) {
		t.Fatalf("expected 1 direct project, got %+v", ws.AllMembers())
	}
}

// Removing one project trashes its checkout in every worktree and leaves the
// siblings alone.
func TestRemoveProject_WorktreeMode_TrashesOnlyThatProject(t *testing.T) {
	newRepoWorkspace(t, "ws", "api", "web")
	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatalf("AddWorktree: %v", err)
	}

	if err := RemoveProject("ws", "api"); err != nil {
		t.Fatalf("RemoveProject: %v", err)
	}

	for _, wt := range []string{DefaultWorktree, "wrk2"} {
		ref := Ref{Workspace: "ws", Worktree: wt}
		if _, err := os.Stat(WorktreePath(ref, "api")); !os.IsNotExist(err) {
			t.Errorf("%s: api checkout should be gone", wt)
		}
		if _, err := os.Stat(WorktreePath(ref, "web")); err != nil {
			t.Errorf("%s: web checkout should survive: %v", wt, err)
		}
	}
	if list, _ := exec.RunGitCommand(project.Get("api").Path, "worktree", "list"); strings.Contains(list, "ws/") {
		t.Errorf("api still has crew checkouts registered:\n%s", list)
	}
	if !trashHolds(t, "api") {
		t.Error("api checkouts should be in the trash")
	}
	// Its runner files go with it: a status row for a project that is
	// no longer a member would mislead.
	for _, wt := range []string{DefaultWorktree, "wrk2"} {
		ref := Ref{Workspace: "ws", Worktree: wt}
		if st, _ := SetupStatus(ref); len(st.Projects) != 1 || st.Projects[0].Project != "web" {
			t.Errorf("%s status after removal = %+v", wt, st.Projects)
		}
		if _, err := os.Stat(RunnerLogFile(ref, "api")); !os.IsNotExist(err) {
			t.Errorf("%s: api's runner log should be gone", wt)
		}
	}
}

func TestRemoveProject_DirectMode_LeavesRepoIntact(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	os.MkdirAll(repo, 0o755)
	initRepo(t, repo)

	sentinel := filepath.Join(repo, "SENTINEL")
	if err := os.WriteFile(sentinel, []byte("keep me"), 0o644); err != nil {
		t.Fatal(err)
	}

	project.Add(project.Project{Name: "api", Path: repo})

	if err := Create("ws"); err != nil {
		t.Fatal(err)
	}
	if err := addProject("ws", "api", ModeDirect, CheckoutOptions{}); err != nil {
		t.Fatalf("AddProject direct: %v", err)
	}

	if err := RemoveProject("ws", "api"); err != nil {
		t.Fatalf("RemoveProject: %v", err)
	}

	if _, err := os.Stat(sentinel); err != nil {
		t.Fatalf("canonical repo sentinel was destroyed by RemoveProject: %v", err)
	}
	if _, err := os.Stat(repo); err != nil {
		t.Fatalf("canonical repo dir was destroyed by RemoveProject: %v", err)
	}
}

func TestRemove_DirectMode_LeavesRepoIntact(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	os.MkdirAll(repo, 0o755)
	initRepo(t, repo)

	sentinel := filepath.Join(repo, "SENTINEL")
	os.WriteFile(sentinel, []byte("keep me"), 0o644)

	project.Add(project.Project{Name: "api", Path: repo})

	if err := Create("ws"); err != nil {
		t.Fatal(err)
	}
	if err := addProject("ws", "api", ModeDirect, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}

	if err := Remove("ws"); err != nil {
		t.Fatalf("Remove: %v", err)
	}

	if _, err := os.Stat(sentinel); err != nil {
		t.Fatalf("canonical repo sentinel was destroyed by Remove: %v", err)
	}
	if _, err := os.Stat(repo); err != nil {
		t.Fatalf("canonical repo dir was destroyed by Remove: %v", err)
	}
}

func TestAddProject_DirectMode_CollisionRefused(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	os.MkdirAll(repo, 0o755)
	initRepo(t, repo)
	project.Add(project.Project{Name: "api", Path: repo})

	if err := Create("ws-a"); err != nil {
		t.Fatal(err)
	}
	if err := Create("ws-b"); err != nil {
		t.Fatal(err)
	}
	if err := addProject("ws-a", "api", ModeDirect, CheckoutOptions{}); err != nil {
		t.Fatalf("first direct add: %v", err)
	}
	err := addProject("ws-b", "api", ModeDirect, CheckoutOptions{})
	if err == nil {
		t.Fatal("second direct add should have been refused")
	}
	if !strings.Contains(err.Error(), "ws-a") {
		t.Errorf("error should mention conflicting workspace 'ws-a', got: %v", err)
	}
}

func TestDuplicateWorktree_RefusesDirectCollision(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	os.MkdirAll(repo, 0o755)
	initRepo(t, repo)
	project.Add(project.Project{Name: "api", Path: repo})

	if err := Create("ws-src"); err != nil {
		t.Fatal(err)
	}
	if err := addProject("ws-src", "api", ModeDirect, CheckoutOptions{}); err != nil {
		t.Fatalf("AddProject direct: %v", err)
	}

	// A duplicate is a second worktree, and a direct project pins the workspace
	// to one — the same invariant, reached through DuplicateWorktree.
	err := DuplicateWorktree(Ref{Workspace: "ws-src", Worktree: DefaultWorktree}, "wrk2", CheckoutOptions{})
	if err == nil {
		t.Fatal("duplicating a worktree alongside a direct project should refuse")
	}
}

func TestGeneratePrompt_DirectModeFraming(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	os.MkdirAll(repo, 0o755)
	initRepo(t, repo)
	project.Add(project.Project{Name: "api", Path: repo})

	Save(&Workspace{Name: "ws", LegacyProjects: []WorkspaceProject{
		{Name: "api", Mode: ModeDirect},
	}})
	res, err := Resolve(Ref{Workspace: "ws"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	text, err := GeneratePrompt(res)
	if err != nil {
		t.Fatalf("GeneratePrompt: %v", err)
	}
	if !containsAll(text, "[direct]", "CAUTION", "NOT isolated") {
		t.Errorf("direct-mode prompt missing direct framing:\n%s", text)
	}
	if strings.Contains(text, "IMPORTANT: `[worktree]`") {
		t.Errorf("direct-only workspace should not include worktree framing:\n%s", text)
	}
}

func TestGeneratePrompt_MixedModes(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	os.MkdirAll(repo, 0o755)
	initRepo(t, repo)
	project.Add(project.Project{Name: "api", Path: repo})
	project.Add(project.Project{Name: "web", Path: filepath.Join(tmp, "web")})

	Save(&Workspace{Name: "ws", LegacyProjects: []WorkspaceProject{
		{Name: "api", Mode: ModeDirect},
		{Name: "web"},
	}})
	res, err := Resolve(Ref{Workspace: "ws"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	text, err := GeneratePrompt(res)
	if err != nil {
		t.Fatalf("GeneratePrompt: %v", err)
	}
	if !containsAll(text, "[direct]", "[worktree]", "CAUTION", "IMPORTANT") {
		t.Errorf("mixed-mode prompt missing both framings:\n%s", text)
	}
}

func TestRemove_DeletesPromptFiles(t *testing.T) {
	setupTestConfig(t)

	if err := Create("two-prompts"); err != nil {
		t.Fatalf("Create: %v", err)
	}
	ws, _ := Load("two-prompts")
	ws.Worktrees[0].Projects = []WorkspaceProject{{Name: "p"}}
	Save(ws)

	res, err := Resolve(Ref{Workspace: "two-prompts"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	GeneratePrompt(res)
	// Stand in for a file left behind by a version that still wrote the
	// separate no-teams prompt; Remove must still clean it up.
	legacy := legacyNoTeamsPromptFilePath("two-prompts")
	os.WriteFile(legacy, []byte("stale"), 0o644)

	// The prompt is keyed by the worktree's slug, so ask the resolved ref
	// rather than assuming the flat pre-worktree filename.
	for _, path := range []string{PromptFilePath(res.Ref), legacy} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("expected %s to exist before Remove", path)
		}
	}

	if err := Remove("two-prompts"); err != nil {
		t.Fatalf("Remove: %v", err)
	}

	for _, path := range []string{PromptFilePath(res.Ref), legacy} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Errorf("Remove should delete %s", path)
		}
	}
}

func TestAssertNoOtherDirect_IgnoresWorktreeEntries(t *testing.T) {
	tmp := setupTestConfig(t)

	repo := filepath.Join(tmp, "repo")
	os.MkdirAll(repo, 0o755)
	initRepo(t, repo)
	project.Add(project.Project{Name: "api", Path: repo})

	if err := Create("ws-other"); err != nil {
		t.Fatal(err)
	}
	// Pre-seed ws-other with a worktree entry for "api" by hand (avoid worktree creation).
	ws, _ := Load("ws-other")
	ws.Worktrees[0].Projects = append(ws.Worktrees[0].Projects, WorkspaceProject{Name: "api"})
	if err := Save(ws); err != nil {
		t.Fatal(err)
	}

	// A direct add elsewhere should NOT be blocked by a worktree entry.
	if err := assertNoOtherDirect("api", Ref{Workspace: "ws-new", Worktree: DefaultWorktree}); err != nil {
		t.Errorf("worktree entries must not block direct adds: %v", err)
	}
}

// helper
func containsAll(s string, substrs ...string) bool {
	for _, sub := range substrs {
		if !strings.Contains(s, sub) {
			return false
		}
	}
	return true
}
