package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
)

// newRepoWorkspace creates a workspace whose projects are real git repos, so
// worktree creation actually runs.
func newRepoWorkspace(t *testing.T, wsName string, projNames ...string) {
	t.Helper()
	tmp := setupTestConfig(t)

	for _, name := range projNames {
		repo := filepath.Join(tmp, "repos", name)
		os.MkdirAll(repo, 0o755)
		initRepo(t, repo)
		project.Add(project.Project{Name: name, Path: repo})
	}

	if err := Create(wsName); err != nil {
		t.Fatalf("Create: %v", err)
	}
	for _, name := range projNames {
		if err := addProject(wsName, name, "", CheckoutOptions{}); err != nil {
			t.Fatalf("AddProject %s: %v", name, err)
		}
	}
	// A checkout failure is recorded, not returned: a fixture must not be
	// half-made under every assertion that follows.
	if h := recorded(t, Ref{Workspace: wsName, Worktree: DefaultWorktree}); h != nil {
		t.Fatalf("fixture checkout failed: %+v", h)
	}
}

func TestCreate_SeedsDefaultWorktree(t *testing.T) {
	setupTestConfig(t)
	if err := Create("ws"); err != nil {
		t.Fatalf("Create: %v", err)
	}

	ws, err := Load("ws")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(ws.Worktrees) != 1 || ws.Worktrees[0].Name != DefaultWorktree {
		t.Fatalf("worktrees = %+v, want one named %q", ws.Worktrees, DefaultWorktree)
	}

	// A bare ref has to resolve for every command that takes a workspace name.
	if _, err := Resolve(Ref{Workspace: "ws"}); err != nil {
		t.Errorf("bare ref should resolve for a fresh workspace: %v", err)
	}
}

func TestAddWorktree_ChecksOutEveryProject(t *testing.T) {
	newRepoWorkspace(t, "ws", "api", "web")

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatalf("AddWorktree: %v", err)
	}

	res, err := Resolve(Ref{Workspace: "ws", Worktree: "wrk2"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if len(res.Projects) != 2 {
		t.Fatalf("resolved %d projects, want 2", len(res.Projects))
	}
	for _, p := range res.Projects {
		if _, err := os.Stat(p.Path); err != nil {
			t.Errorf("%s not checked out at %s", p.Name, p.Path)
		}
	}
	// A passing workspace status is not a check verdict: nothing under
	// ~/.crew/checks is touched.
	if st, _ := SetupStatus(res.Ref); !st.Passed() {
		t.Fatalf("%+v", st)
	}
	if _, err := os.Stat(ChecksDir()); !os.IsNotExist(err) {
		t.Error("a workspace status must never reach the checks dir")
	}
}

// The regression this whole branch-naming change exists for: without the
// worktree in the branch name, the second worktree tries to recreate a branch
// git already has checked out, and fails.
func TestAddWorktree_SecondWorktreeDoesNotCollideOnBranch(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatalf("AddWorktree wrk2: %v", err)
	}
	if err := AddWorktree("ws", "wrk3", CheckoutOptions{}); err != nil {
		t.Fatalf("AddWorktree wrk3: %v", err)
	}

	for _, wt := range []string{DefaultWorktree, "wrk2", "wrk3"} {
		ref := Ref{Workspace: "ws", Worktree: wt}
		if _, err := os.Stat(WorktreePath(ref, "api")); err != nil {
			t.Errorf("%s has no checkout: %v", ref, err)
		}
	}
}

func TestAddWorktree_RejectsDuplicateAndBadNames(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")

	if err := AddWorktree("ws", DefaultWorktree, CheckoutOptions{}); err == nil {
		t.Error("duplicate worktree name should be rejected")
	}
	if err := AddWorktree("ws", "wrk--2", CheckoutOptions{}); err == nil {
		t.Error("'--' in a worktree name should be rejected")
	}
}

func TestRemoveWorktree(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatalf("AddWorktree: %v", err)
	}

	ref := Ref{Workspace: "ws", Worktree: "wrk2"}
	if err := RemoveWorktree("ws", "wrk2"); err != nil {
		t.Fatalf("RemoveWorktree: %v", err)
	}

	if _, err := os.Stat(WorktreeDir(ref)); !os.IsNotExist(err) {
		t.Errorf("worktree directory should be gone")
	}
	ws, _ := Load("ws")
	if len(ws.Worktrees) != 1 {
		t.Errorf("worktrees = %+v, want just the default left", ws.Worktrees)
	}
	// Git forgot it — the worktree and its branch — and the checkout sits
	// in the trash for the sweep.
	if list, _ := exec.RunGitCommand(project.Get("api").Path, "worktree", "list"); strings.Contains(list, "wrk2") {
		t.Errorf("removed checkout still registered:\n%s", list)
	}
	if branches, _ := exec.RunGitCommand(project.Get("api").Path, "branch", "--list", BranchName(ref, "api")); strings.TrimSpace(branches) != "" {
		t.Errorf("the worktree's branch should be deleted: %q", branches)
	}
	if !trashHolds(t, "api") {
		t.Error("checkout should be in the trash")
	}
}

// trashHolds reports whether a trash entry named after base exists.
func trashHolds(t *testing.T, base string) bool {
	t.Helper()
	entries, _ := os.ReadDir(config.TrashDir)
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), "-"+base) {
			return true
		}
	}
	return false
}

// A project exists only while it has a workstream: removing the last one
// takes the project with it, so no empty file is left to read as pre-2.0.
func TestRemoveWorktree_LastOneRemovesTheProject(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")

	if err := RemoveWorktree("ws", DefaultWorktree); err != nil {
		t.Fatalf("RemoveWorktree: %v", err)
	}
	if _, err := os.Stat(config.WorkspaceFile("ws")); !os.IsNotExist(err) {
		t.Errorf("the project file should be gone: %v", err)
	}
	if names, _ := List(); len(names) != 0 {
		t.Errorf("no project should be listed: %v", names)
	}
	if err := AddWorkstream(Ref{Workspace: "ws", Worktree: "again"}, WorkstreamSpec{Repos: []ProjectSpec{{Name: "api"}}}, CheckoutOptions{}); err != nil {
		t.Fatalf("the name is free again: %v", err)
	}
}

// A direct repo is one canonical checkout, so only one workstream may hold
// it; other workstreams of the same project are free to hold other repos.
func TestDirectRepo_OneOwnerPerRepo(t *testing.T) {
	tmp := setupTestConfig(t)
	for _, name := range []string{"api", "web"} {
		repo := filepath.Join(tmp, name)
		os.MkdirAll(repo, 0o755)
		initRepo(t, repo)
		project.Add(project.Project{Name: name, Path: repo})
	}
	main := Ref{Workspace: "ws", Worktree: DefaultWorktree}
	if err := AddWorkstream(main, WorkstreamSpec{Repos: []ProjectSpec{{Name: "api", Mode: ModeDirect}}}, CheckoutOptions{}); err != nil {
		t.Fatalf("first direct owner: %v", err)
	}

	second := Ref{Workspace: "ws", Worktree: "wrk2"}
	err := AddWorkstream(second, WorkstreamSpec{Repos: []ProjectSpec{{Name: "api", Mode: ModeDirect}}}, CheckoutOptions{})
	if err == nil || !strings.Contains(err.Error(), "already used directly by ws/main") {
		t.Errorf("a second direct owner should be refused, naming the first: %v", err)
	}
	if err := AddWorkstream(second, WorkstreamSpec{Repos: []ProjectSpec{{Name: "web", Mode: ModeDirect}}}, CheckoutOptions{}); err != nil {
		t.Errorf("another repo may be direct in another workstream: %v", err)
	}
	if err := AddWorkstream(Ref{Workspace: "ws", Worktree: "copy"}, WorkstreamSpec{Like: &main}, CheckoutOptions{}); err == nil || !strings.Contains(err.Error(), "directly") {
		t.Errorf("--like of a workstream with a direct repo should be refused: %v", err)
	}
	if err := AddWorktree("ws", "wrk3", CheckoutOptions{}); err == nil || !strings.Contains(err.Error(), "crew add workstream") {
		t.Errorf("the old add worktree should point at add workstream: %v", err)
	}
}

func TestSetAndClearOverride(t *testing.T) {
	setupTestConfig(t)
	Create("ws")
	ref := Ref{Workspace: "ws", Worktree: DefaultWorktree}

	if err := SetOverride(ref, "STORE_API_URL", "https://dev"); err != nil {
		t.Fatalf("SetOverride: %v", err)
	}
	res, _ := Resolve(ref)
	if res.Overrides["STORE_API_URL"] != "https://dev" {
		t.Errorf("overrides = %+v, want the value set", res.Overrides)
	}

	if err := ClearOverride(ref, "STORE_API_URL"); err != nil {
		t.Fatalf("ClearOverride: %v", err)
	}
	res, _ = Resolve(ref)
	if _, ok := res.Overrides["STORE_API_URL"]; ok {
		t.Errorf("overrides = %+v, want it cleared", res.Overrides)
	}
}

func TestDuplicateWorktree_CarriesOverrides(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	src := Ref{Workspace: "ws", Worktree: DefaultWorktree}
	if err := SetOverride(src, "STORE_API_URL", "https://dev"); err != nil {
		t.Fatalf("SetOverride: %v", err)
	}

	if err := DuplicateWorktree(src, "wrk2", CheckoutOptions{}); err != nil {
		t.Fatalf("DuplicateWorktree: %v", err)
	}

	res, err := Resolve(Ref{Workspace: "ws", Worktree: "wrk2"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if res.Overrides["STORE_API_URL"] != "https://dev" {
		t.Errorf("overrides = %+v, want the source's override copied", res.Overrides)
	}
	if _, err := os.Stat(res.Projects[0].Path); err != nil {
		t.Errorf("duplicate has no checkout: %v", err)
	}
	if res.Health != nil {
		t.Errorf("clean duplicate recorded %+v", res.Health)
	}
}

// A failed install keeps the worktree and the checkouts that installed fine;
// Setup re-runs it. The runner stops at the failed step — a smoke of an
// install that did not finish would only add noise to the evidence.
func TestAddWorktree_InstallFailureKeepsWorktree(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	project.SetSetup("api", "exit 7")
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "sleep 30"})
	ref := Ref{Workspace: "ws", Worktree: "wrk2"}

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{Install: true, Smoke: true}); err != nil {
		t.Fatalf("err = %v, want none: the failure is recorded, not returned", err)
	}
	if h := recorded(t, ref); h == nil || h.Summary() != "install failed: api" {
		t.Errorf("Health = %+v", h)
	}
	if got := strings.Join(stepsOf(t, ref), ","); got != "api:checkout,api:exit 7" {
		t.Errorf("steps = %s, want the install's failure to end the run", got)
	}
	if _, err := Resolve(ref); err != nil {
		t.Errorf("worktree should exist and resolve after an install failure: %v", err)
	}

	project.SetSetup("api", "true")
	if err := Setup(ref, CheckoutOptions{Install: true}, nil); err != nil {
		t.Fatalf("Setup after fixing the command: %v", err)
	}
	if h := recorded(t, ref); h != nil {
		t.Errorf("a passing install should clear, got %+v", h)
	}
}

// The canonical repo often has no .env — it was only ever written inside a
// checkout. A new worktree takes it from a sibling rather than starting bare.
func TestAddWorktree_CopiesEnvFromSiblingWhenCanonicalHasNone(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	os.WriteFile(filepath.Join(WorktreePath(Ref{Workspace: "ws", Worktree: DefaultWorktree}, "api"), ".env"), []byte("SECRET=1\n"), 0o644)

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatalf("AddWorktree: %v", err)
	}

	data, err := os.ReadFile(filepath.Join(WorktreePath(Ref{Workspace: "ws", Worktree: "wrk2"}, "api"), ".env"))
	if err != nil {
		t.Fatalf(".env not copied from the sibling worktree: %v", err)
	}
	if string(data) != "SECRET=1\n" {
		t.Errorf(".env = %q", data)
	}
}

// tailLog reads a log the way the logs view does (CleanLogLines), then drops
// the prompt crew's command was typed at.
func TestTailLog(t *testing.T) {
	for _, tt := range []struct {
		name  string
		lines []string
		want  string
	}{
		{"prompt noise", []string{
			"\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m          \x1b]7;file://Mac/x\x07➜  checkout-api eexport STORE_API_URL='x'; PORT=1 make start",
			"export STORE_API_URL='http://localhost:1'; PORT=1 make start_uvicorn",
			"\x1b[31merror: No environment file found at: `.env`\x1b[0m",
			"make: *** [start_uvicorn] Error 2",
			"➜  checkout-api git:(crew/x)",
			"",
		}, "error: No environment file found at: `.env`\nmake: *** [start_uvicorn] Error 2"},
		{"a progress bar redrawn with \\r and a bracketed-paste prompt", []string{
			"Downloading 10%\rDownloading 50%\rDownloading 100%",
			"Error: listen EADDRINUSE",
			"\x1b[?2004hcheckout-api %",
			"",
		}, "Downloading 100%\nError: listen EADDRINUSE"},
	} {
		path := filepath.Join(t.TempDir(), "x.log")
		os.WriteFile(path, []byte(strings.Join(tt.lines, "\n")), 0o644)
		if got := tailLog(path, 4); got != tt.want {
			t.Errorf("%s: tailLog =\n%q\nwant\n%q", tt.name, got, tt.want)
		}
	}
}

// The CLI asks before it prints the base table, so every refusal must be
// readable without touching disk.
func TestWorktreeAddRefusal(t *testing.T) {
	ws := Workspace{Name: "ws", LegacyProjects: []WorkspaceProject{{Name: "api"}}, Worktrees: []Worktree{{Name: "main"}}}
	direct := Workspace{Name: "ws", LegacyProjects: []WorkspaceProject{{Name: "api", Mode: ModeDirect}}, Worktrees: []Worktree{{Name: "main"}}}
	flat := Workspace{Name: "ws", LegacyProjects: []WorkspaceProject{{Name: "api"}}}
	for _, tt := range []struct {
		name string
		ws   Workspace
		wt   string
		want string
	}{
		{"new name", ws, "wrk1", ""},
		{"existing", ws, "main", "already has a workstream 'main'"},
		{"bad name", ws, "Bad Name", "workstream"},
		{"a direct repo no longer pins the project", direct, "wrk1", ""},
		{"pre-2.0", flat, "wrk1", "crew migrate"},
	} {
		err := WorktreeAddRefusal(tt.ws, tt.wt)
		if tt.want == "" {
			if err != nil {
				t.Errorf("%s: %v", tt.name, err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%s: %v, want %q", tt.name, err, tt.want)
		}
	}
}
