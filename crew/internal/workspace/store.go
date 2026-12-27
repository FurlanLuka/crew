package workspace

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/dev"
)

func Load(name string) (*Workspace, error) {
	data, err := os.ReadFile(config.WorkspaceFile(name))
	if err != nil {
		return nil, err
	}
	var ws Workspace
	if err := json.Unmarshal(data, &ws); err != nil {
		return nil, err
	}
	upgradeMembers(&ws)
	return &ws, nil
}

// upgradeMembers is a pre-8.0 file read as 8.0: the one repo list every
// worktree shared is copied onto each worktree, so every reader sees
// per-workstream members whether or not the file was migrated yet. A
// pre-2.0 flat file has no worktree records and keeps the list where it is.
func upgradeMembers(ws *Workspace) {
	if len(ws.Worktrees) == 0 || len(ws.LegacyProjects) == 0 {
		return
	}
	for i := range ws.Worktrees {
		if ws.Worktrees[i].Projects == nil && ws.Worktrees[i].Dir == "" {
			ws.Worktrees[i].Projects = append([]WorkspaceProject(nil), ws.LegacyProjects...)
		}
	}
	ws.LegacyProjects = nil
}

// Save writes the workspace whole. Atomic — written beside the file and
// renamed over it — so a reader never sees a truncated file: the setup
// runners write health per project while the list, the page and `crew
// setup status` read the same file every couple of seconds.
func Save(ws *Workspace) error {
	if err := requireMigrated(); err != nil {
		return err
	}
	upgradeMembers(ws)
	dropReusedNames(ws)
	data, err := json.MarshalIndent(ws, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(config.WorkspaceFile(ws.Name), data)
}

// dropReusedNames forgets an old name once a workstream has it again: the name
// is that one's now, also after it is removed.
func dropReusedNames(ws *Workspace) {
	names := WorktreeNames(ws)
	for i := range ws.Worktrees {
		wt := &ws.Worktrees[i]
		wt.Was = slices.DeleteFunc(wt.Was, func(was string) bool { return slices.Contains(names, was) })
	}
}

// Update is every read-modify-write on a workspace file: load, apply fn,
// save, under an exclusive lock on <name>.json.lock. The runners of one
// worktree record their health concurrently, and a user's `crew add
// override` can land in between — without the lock, whichever saved last
// would silently drop the others' writes. fn returning an error saves
// nothing.
func Update(name string, fn func(*Workspace) error) error {
	// Refused before fn runs: fn may make directories a refused save would
	// leave behind.
	if err := requireMigrated(); err != nil {
		return err
	}
	unlock, err := lockWorkspace(name)
	if err != nil {
		return err
	}
	defer unlock()

	ws, err := Load(name)
	if err != nil {
		return err
	}
	if err := fn(ws); err != nil {
		return err
	}
	return Save(ws)
}

// lockWorkspace takes the file lock for one workspace; the returned func
// releases it.
func lockWorkspace(name string) (func(), error) {
	return lockFile(config.WorkspaceFile(name) + ".lock")
}

// lockFile takes an exclusive flock on path. flock is per open file
// description, so every caller opens its own descriptor — two goroutines
// sharing one would not exclude each other.
func lockFile(path string) (func(), error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, fmt.Errorf("lock %s: %w", filepath.Base(path), err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		f.Close()
		return nil, fmt.Errorf("lock %s: %w", filepath.Base(path), err)
	}
	return func() {
		syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		f.Close()
	}, nil
}

// loadFor is Load for a ref: the workspace file, or — for a check ref —
// the check record shaped as a workspace of one project with one
// worktree. Everything keyed by a ref reads through here, so a check is
// a worktree to the runner, the status, the health and the page; the
// name-keyed CRUD and the lists stay on Load and never see one.
func loadFor(ref Ref) (*Workspace, error) {
	if !IsCheck(ref) {
		return Load(ref.Workspace)
	}
	if ref.Worktree == "" {
		return nil, fmt.Errorf("say which check: %s/<project>", CheckWorkspace)
	}
	c, err := loadCheck(ref.Worktree)
	if err != nil {
		return nil, err
	}
	return c.asWorkspace(), nil
}

// updateFor is Update for a ref: the locked read-modify-write on the
// workspace file, or on the check record — only its worktree half is
// written back.
func updateFor(ref Ref, fn func(*Workspace) error) error {
	if !IsCheck(ref) {
		return Update(ref.Workspace, fn)
	}
	return updateCheck(ref.Worktree, func(c *Check) error {
		ws := c.asWorkspace()
		if err := fn(ws); err != nil {
			return err
		}
		c.Worktree = ws.Worktrees[0]
		return nil
	})
}

// writeAtomic writes data to a temp file in the same directory and renames
// it over path — a reader sees the old file or the new one, never a part.
func writeAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o644); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func Exists(name string) bool {
	_, err := os.Stat(config.WorkspaceFile(name))
	return err == nil
}

// List returns all workspace names.
func List() ([]string, error) {
	entries, err := os.ReadDir(config.WorkspacesDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}

	var names []string
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		name := strings.TrimSuffix(e.Name(), ".json")
		names = append(names, name)
	}
	return names, nil
}

// Summary is one worktree as the list view shows it. The list is flat — one
// row per worktree, not per workspace — because every action a row offers
// (launch, dev servers, git, editor) acts on a working copy, and a row that is
// already one leaves nothing to pick.
type Summary struct {
	Ref          Ref    `json:"-"`
	Name         string `json:"name"` // "store-front/wrk2"
	Workspace    string `json:"workspace"`
	Worktree     string `json:"worktree"`
	Path         string `json:"path"`
	ProjectCount int    `json:"project_count"`
	DevRunning   bool   `json:"dev_running"`
	// Installing: a setup runner is alive on this worktree — creation, a
	// verify or a setup still going.
	Installing bool   `json:"installing"`
	Health     string `json:"health,omitempty"` // Health.Summary(), "" when fine
}

// ListSummaries returns summaries for all workspaces.
func ListSummaries() ([]Summary, error) {
	names, err := List()
	if err != nil {
		return nil, err
	}

	var summaries []Summary
	for _, name := range names {
		ws, err := Load(name)
		if err != nil {
			continue
		}
		summaries = append(summaries, summariesOf(ws)...)
	}
	return summaries, nil
}

func summariesOf(ws *Workspace) []Summary {
	var summaries []Summary
	for _, ref := range Refs(ws) {
		sm := Summary{
			Ref:          ref,
			Name:         ref.String(),
			Workspace:    ref.Workspace,
			Worktree:     ref.Worktree,
			Path:         WorktreeDir(ref),
			ProjectCount: len(ws.membersOf(ref.Worktree)),
			DevRunning:   dev.Running(ref.Slug()),
			Installing:   SetupRunning(ref),
		}
		if wt, err := selectWorktree(ws, ref.Worktree); err == nil {
			sm.Health = wt.Health.Summary()
		}
		summaries = append(summaries, sm)
	}
	return summaries
}
