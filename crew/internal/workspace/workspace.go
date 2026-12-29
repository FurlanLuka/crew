package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/trash"
)

var validWSName = regexp.MustCompile(`^[a-z0-9-]+$`)

// Mode constants for WorkspaceProject.Mode.
const (
	ModeWorktree = "worktree"
	ModeDirect   = "direct"
)

// WorkspaceProject is one member of a workspace: a pool project by name.
//
// Mode controls path resolution:
//   - "" or "worktree" — workspace gets its own git worktree (default).
//   - "direct" — workspace points at the project's canonical checkout. No worktree
//     is created, and removing the project does NOT touch the underlying repo.
//
// A "role" key in a file written before 4.0 is ignored on read and gone
// on the next save.
type WorkspaceProject struct {
	Name string `json:"name"`
	Mode string `json:"mode,omitempty"`
}

// IsDirect reports whether a workspace project uses direct mode (no worktree).
func IsDirect(wp WorkspaceProject) bool {
	return wp.Mode == ModeDirect
}

// ModeLabel is the word for a member's mode wherever one is printed: the
// empty (default) mode reads as worktree.
func ModeLabel(mode string) string {
	if mode == ModeDirect {
		return ModeDirect
	}
	return ModeWorktree
}

// Worktree is one workstream: its own repos, one checkout of them, ports
// and overrides. Overrides pin a variable for this workstream only, beating
// whatever binding would otherwise resolve it; keys are "VAR" or
// "project.VAR", and the qualified form wins.
type Worktree struct {
	Name string `json:"name"`
	// Was is the names it had before: asked for by one, crew says what it is
	// called now, so its sessions follow it.
	Was []string `json:"was,omitempty"`
	// Projects are this workstream's repos. Since 8.0 each workstream owns
	// its list: two workstreams of one project can hold different repos.
	Projects []WorkspaceProject `json:"projects,omitempty"`
	// Dir is the folder of a workstream with no repos (a migrated chat): its
	// sessions run there instead of in a checkout.
	Dir string `json:"dir,omitempty"`
	// Title is a repo-less workstream's given name, said where its ref
	// would read as an id.
	Title string `json:"title,omitempty"`
	// Created is when it was made (missing on one from before 8.4, but for a
	// folder's), and Named when a rename gave it each name it took that way: what
	// happened in a folder of that name before then was another workstream's.
	Created   string            `json:"created,omitempty"`
	Named     map[string]string `json:"named,omitempty"`
	Overrides map[string]string `json:"overrides,omitempty"`
	// Ports remembers the port each dev server was bound to, keyed
	// "project/server", so a worktree keeps its ports across restarts.
	Ports map[string]int `json:"ports,omitempty"`
	// Health is the last failure a check found — absent when the last check
	// passed. Only an explicit verify or setup clears it.
	Health *Health `json:"health,omitempty"`
}

// Workspace is a project: the name workstreams are grouped under, and the
// file that holds them. Before 8.0 it also held the one repo list every
// worktree shared — LegacyProjects reads that key from an old file, and
// Load copies it onto each worktree, so nothing else reads it.
type Workspace struct {
	Name           string             `json:"name"`
	LegacyProjects []WorkspaceProject `json:"projects,omitempty"`
	Worktrees      []Worktree         `json:"worktrees,omitempty"`
}

// membersOf is the repos of one workstream of ws, by name. A pre-2.0 flat
// workspace has no worktree records: its one unnamed checkout holds the
// legacy list.
func (ws *Workspace) membersOf(worktree string) []WorkspaceProject {
	if len(ws.Worktrees) == 0 {
		return ws.LegacyProjects
	}
	wt, err := selectWorktree(ws, worktree)
	if err != nil {
		return nil
	}
	return ws.ownMembers(wt)
}

// ownMembers is a workstream's repos, the pre-8.0 shared list standing in
// for one never given its own (a file Load has not upgraded, such as a
// workspace built in memory).
func (ws *Workspace) ownMembers(wt Worktree) []WorkspaceProject {
	if wt.Projects == nil && wt.Dir == "" {
		return ws.LegacyProjects
	}
	return wt.Projects
}

// AllMembers is every repo any workstream of ws holds, each once, in first-seen
// order — what a project-wide list (ls workspaces, the bases table) shows.
func (ws *Workspace) AllMembers() []WorkspaceProject {
	if len(ws.Worktrees) == 0 {
		return ws.LegacyProjects
	}
	seen := map[string]bool{}
	var all []WorkspaceProject
	for _, wt := range ws.Worktrees {
		for _, wp := range ws.ownMembers(wt) {
			if !seen[wp.Name] {
				seen[wp.Name] = true
				all = append(all, wp)
			}
		}
	}
	return all
}

// WorktreeOf is selectWorktree for callers that already hold the workspace.
func WorktreeOf(ws *Workspace, ref Ref) (Worktree, error) { return selectWorktree(ws, ref.Worktree) }

// selectWorktree picks the named worktree, or the only one when unnamed.
//
// A workspace with no worktrees at all predates the nested layout. It resolves
// to a single unnamed worktree so its paths and slug stay flat, which is what
// keeps crew working against un-migrated state.
func selectWorktree(ws *Workspace, name string) (Worktree, error) {
	if len(ws.Worktrees) == 0 {
		return Worktree{}, nil
	}
	if name == "" {
		if len(ws.Worktrees) == 1 {
			return ws.Worktrees[0], nil
		}
		return Worktree{}, fmt.Errorf("project '%s' has %d workstreams (%s) — say which: %s/<workstream>",
			ws.Name, len(ws.Worktrees), strings.Join(WorktreeNames(ws), ", "), ws.Name)
	}
	for _, wt := range ws.Worktrees {
		if wt.Name == name {
			return wt, nil
		}
	}
	// Chat reads these lines as removed or renamed, and ends or moves the
	// workstream's sessions (voiceos/src/shared/crew-lines.ts): the wording is
	// a contract.
	for _, wt := range ws.Worktrees {
		if slices.Contains(wt.Was, name) {
			return Worktree{}, fmt.Errorf("project '%s' has no workstream '%s': it is '%s' now (have: %s)",
				ws.Name, name, wt.Name, strings.Join(WorktreeNames(ws), ", "))
		}
	}
	return Worktree{}, fmt.Errorf("project '%s' has no workstream '%s' (have: %s)",
		ws.Name, name, strings.Join(WorktreeNames(ws), ", "))
}

// WorktreeNames lists a workspace's worktree names in declaration order.
func WorktreeNames(ws *Workspace) []string {
	names := make([]string, 0, len(ws.Worktrees))
	for _, wt := range ws.Worktrees {
		names = append(names, wt.Name)
	}
	return names
}

// DefaultWorktree is the worktree a new workspace starts with, and what
// migration names the single worktree of a workspace that had no naming
// convention to read.
const DefaultWorktree = "main"

// NameAvailable is every reason a workspace cannot be made under name:
// the shape, the reserved check name, one that exists. Create asks it
// first.
func NameAvailable(name string) error {
	if err := ValidateName("workspace", name); err != nil {
		return err
	}
	if name == ChatProject {
		return fmt.Errorf("project name '%s' is reserved — it holds the plain sessions (crew chat add)", name)
	}
	if name == CheckWorkspace {
		// Reserved here, not in ValidateName: check/<project> must still
		// parse as a ref.
		return fmt.Errorf("workspace name '%s' is reserved — it is where crew check project runs", name)
	}
	if _, err := os.Stat(config.WorkspaceFile(name)); err == nil {
		return fmt.Errorf("workspace '%s' already exists", name)
	}
	return nil
}

// Create creates a new empty workspace with one worktree.
func Create(name string) error {
	if err := NameAvailable(name); err != nil {
		return err
	}

	ref := Ref{Workspace: name, Worktree: DefaultWorktree}
	if err := os.MkdirAll(WorktreeDir(ref), 0o755); err != nil {
		return err
	}
	ws := &Workspace{
		Name:      name,
		Worktrees: []Worktree{{Name: DefaultWorktree, Created: time.Now().UTC().Format(time.RFC3339)}},
	}
	return Save(ws)
}

// DefaultBranch is the best base branch for a project repo — what a
// checkout branches from and a check's scratch branch is measured against:
// develop, main, then whatever origin/HEAD points at (a clone of a
// `master` repo, say) — a local name, so the base table and --pull can
// fetch it — and HEAD only when there is no origin.
func DefaultBranch(projectPath string) string {
	for _, branch := range []string{"develop", "main"} {
		out, err := exec.RunGitCommand(projectPath, "rev-parse", "--verify", branch)
		if err == nil && strings.TrimSpace(out) != "" {
			return branch
		}
	}
	if head := exec.RemoteHeadBranch(projectPath); head != "" {
		if out, err := exec.RunGitCommand(projectPath, "rev-parse", "--verify", head); err == nil && strings.TrimSpace(out) != "" {
			return head
		}
	}
	return "HEAD"
}

// ProjectSpec is one project to add: name, and worktree or direct.
type ProjectSpec struct {
	Name string
	Mode string
}

// CreateWith is a workspace made with its members in one go — what crew
// add workspace <ws> <p>… and an import do: Create,
// then AddProjects. A pre-flight failure (a bad spec, nothing recorded)
// takes the empty workspace back so the name is free to try again; a
// failure after the members are recorded keeps the workspace and returns
// the error with the ref, so crew setup status still reaches it. started
// is false when there was nothing to run — an empty member list.
func CreateWith(name string, specs []ProjectSpec, opts CheckoutOptions) (Ref, bool, error) {
	ref := Ref{Workspace: name, Worktree: DefaultWorktree}
	if err := Create(name); err != nil {
		return ref, false, err
	}
	if len(specs) == 0 {
		return ref, false, nil
	}
	if _, err := AddProjects(name, specs, opts); err != nil {
		if ws, loadErr := Load(name); loadErr == nil && len(ws.AllMembers()) == 0 {
			if rmErr := Remove(name); rmErr != nil {
				debug.Log("setup", "%s: could not remove the empty workspace after a failed pre-flight: %v", name, rmErr)
			}
		}
		return ref, false, err
	}
	return ref, true, nil
}

// AddProjects adds several repos to every workstream of a project — what
// the pre-8.0 `crew add workspace <ws> <p>…` did, kept for that alias.
// AddRepos is the 8.0 form, one workstream.
func AddProjects(wsName string, specs []ProjectSpec, opts CheckoutOptions) ([]Ref, error) {
	ws, err := Load(wsName)
	if err != nil {
		return nil, err
	}
	return addMembers(wsName, WorktreeNames(ws), specs, opts)
}

// AddRepos adds repos to one workstream and starts their runners.
func AddRepos(ref Ref, specs []ProjectSpec, opts CheckoutOptions) error {
	if ref.Worktree == "" {
		ws, err := Load(ref.Workspace)
		if err != nil {
			return err
		}
		wt, err := selectWorktree(ws, "")
		if err != nil {
			return err
		}
		ref.Worktree = wt.Name
	}
	_, err := addMembers(ref.Workspace, []string{ref.Worktree}, specs, opts)
	return err
}

// addMembers is every validated spec recorded on each named workstream in
// one locked pass — a bad spec fails the whole call with nothing done —
// then, per workstream, one runner per new repo: checkout, install, smoke
// of its own servers, its issues recorded there. A workstream whose servers
// are running skips the smoke: it would restart them. Returns the
// workstreams the runners were started on.
func addMembers(wsName string, worktrees []string, specs []ProjectSpec, opts CheckoutOptions) ([]Ref, error) {
	names := make([]string, 0, len(specs))
	for _, spec := range specs {
		names = append(names, spec.Name)
	}
	err := Update(wsName, func(loaded *Workspace) error {
		for _, name := range worktrees {
			i := worktreeIndex(loaded, name)
			if i < 0 {
				return fmt.Errorf("project '%s' has no workstream '%s'", wsName, name)
			}
			ref := Ref{Workspace: wsName, Worktree: name}
			if err := validateSpecs(ref, loaded.Worktrees[i].Projects, specs); err != nil {
				return err
			}
			for _, spec := range specs {
				loaded.Worktrees[i].Projects = append(loaded.Worktrees[i].Projects, WorkspaceProject{Name: spec.Name, Mode: persistedMode(spec.Mode)})
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	var started []Ref
	for _, name := range worktrees {
		ref := Ref{Workspace: wsName, Worktree: name}
		jobs := jobsFor(names, opts)
		if opts.Smoke && dev.Running(ref.Slug()) {
			debug.Log("setup", "%s: servers running — the new repos are not smoked", ref)
			for i := range jobs {
				jobs[i].Smoke = false
			}
		}
		if err := StartSetup(ref, jobs); err != nil {
			return started, err
		}
		started = append(started, ref)
	}
	return started, nil
}

// validateSpecs is every pre-flight check for adding specs to the workstream
// ref, before a single side effect: pool membership, duplicates (in the
// workstream and within the call), direct-mode rules.
func validateSpecs(ref Ref, existing []WorkspaceProject, specs []ProjectSpec) error {
	if len(specs) == 0 {
		return errors.New("no repos given")
	}
	pool, err := project.List()
	if err != nil {
		return err
	}
	byName := make(map[string]project.Project, len(pool))
	for _, p := range pool {
		byName[p.Name] = p
	}
	seen := map[string]bool{}
	for _, wp := range existing {
		seen[wp.Name] = true
	}
	// The workspace files are swept once, and only if a spec asks for it.
	var owners map[string]string
	for _, spec := range specs {
		mode := spec.Mode
		if mode == "" {
			mode = ModeWorktree
		}
		if mode != ModeWorktree && mode != ModeDirect {
			return fmt.Errorf("invalid mode '%s' (expected 'worktree' or 'direct')", mode)
		}
		p, ok := byName[spec.Name]
		if !ok {
			return fmt.Errorf("repo '%s' not found in pool", spec.Name)
		}
		if seen[spec.Name] {
			return fmt.Errorf("repo '%s' is already in %s", spec.Name, ref)
		}
		seen[spec.Name] = true
		if mode == ModeDirect {
			if owners == nil {
				owners = directOwners()
			}
			if reason := directRefusal(p.Name, ref.String(), owners, assertGitRepo(p.Path)); reason != "" {
				return errors.New(reason)
			}
		}
	}
	return nil
}

// persistedMode keeps JSON tidy: empty means the default, worktree.
func persistedMode(mode string) string {
	if mode == ModeWorktree {
		return ""
	}
	return mode
}

// recordMerged writes fresh issues for the named projects onto a worktree,
// keeping whatever was recorded about its other projects; nothing left
// clears the record. One locked read-modify-write — the runners of one
// worktree call this concurrently.
func recordMerged(ref Ref, projects []string, fresh []Issue) error {
	mine := map[string]bool{}
	for _, p := range projects {
		mine[p] = true
	}
	return updateWorktree(ref, func(wt *Worktree) {
		var kept []Issue
		if wt.Health != nil {
			for _, i := range wt.Health.Issues {
				if !mine[i.Project] {
					kept = append(kept, i)
				}
			}
		}
		wt.Health = healthOf(append(kept, fresh...))
	})
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

// RemoveProject removes a repo from every workstream of a project that has
// it — the pre-8.0 `crew rm workspace <ws> <p>` meaning, kept for that
// alias. RemoveRepo is the one-workstream form.
func RemoveProject(wsName, projName string) error {
	ws, err := Load(wsName)
	if err != nil {
		return err
	}
	var refs []Ref
	for _, ref := range Refs(ws) {
		if _, ok := memberOf(ws.membersOf(ref.Worktree), projName); ok {
			refs = append(refs, ref)
		}
	}
	return removeMember(wsName, refs, projName)
}

// RemoveRepo removes a repo from one workstream. For a worktree-mode repo
// the checkout is trashed; for a direct one only the record goes — the
// canonical repo is left untouched.
func RemoveRepo(ref Ref, projName string) error {
	ws, err := Load(ref.Workspace)
	if err != nil {
		return err
	}
	wt, err := selectWorktree(ws, ref.Worktree)
	if err != nil {
		return err
	}
	ref.Worktree = wt.Name
	if _, ok := memberOf(wt.Projects, projName); !ok {
		return fmt.Errorf("repo '%s' is not in %s", projName, ref)
	}
	return removeMember(ref.Workspace, []Ref{ref}, projName)
}

func removeMember(wsName string, refs []Ref, projName string) error {
	// Refused before any checkout goes to the trash.
	if err := requireMigrated(); err != nil {
		return err
	}
	ws, err := Load(wsName)
	if err != nil {
		return err
	}
	for _, ref := range refs {
		// A runner still installing it would record on a member that is gone.
		if ref.Worktree != "" && SetupRunning(ref) {
			return SetupRunningError(ref)
		}
		// A task's copy of it is taken from this checkout and would be orphaned.
		if held := ScratchCopiesOf(projName, ref); len(held) > 0 {
			return fmt.Errorf("task %s still has a scratch copy of '%s' — crew task close it first", strings.Join(held, ", "), projName)
		}
	}
	for _, ref := range refs {
		if wp, ok := memberOf(ws.membersOf(ref.Worktree), projName); ok {
			cleanupWorktree(ref, wp)
		}
		os.Remove(resultFile(ref.Slug(), projName))
		os.Remove(RunnerLogFile(ref, projName))
	}
	targets := map[string]bool{}
	for _, ref := range refs {
		targets[ref.Worktree] = true
	}
	return Update(wsName, func(ws *Workspace) error {
		for i := range ws.Worktrees {
			if !targets[ws.Worktrees[i].Name] {
				continue
			}
			var kept []WorkspaceProject
			for _, wp := range ws.Worktrees[i].Projects {
				if wp.Name != projName {
					kept = append(kept, wp)
				}
			}
			ws.Worktrees[i].Projects = kept
			// What was recorded about it goes with it: a fix prompt must not
			// describe a repo that is no longer here.
			ws.Worktrees[i].Health = ws.Worktrees[i].Health.without(projName)
		}
		return nil
	})
}

// Remove fully removes a workspace: stops dev servers, removes git worktrees
// for worktree-mode entries (direct-mode entries are left alone), deletes the
// workspace directory and JSON.
func Remove(name string) error {
	if err := requireMigrated(); err != nil {
		return err
	}
	os.Remove(legacyNoTeamsPromptFilePath(name))

	ws, err := Load(name)
	if err == nil {
		if err := refuseRunningTasks(Refs(ws)...); err != nil {
			return err
		}
	}
	if err == nil {
		// Every worktree has its own dev session, route file, log directory,
		// prompt and .code-workspace — tearing down only the workspace name
		// would leave each of those orphaned per worktree.
		for _, ref := range Refs(ws) {
			if ref.Worktree != "" {
				closeTasksOf(ref)
			}
			removeWorktreeArtifacts(ref)
			for _, wp := range ws.membersOf(ref.Worktree) {
				cleanupWorktree(ref, wp)
			}
		}
	} else {
		removeWorktreeArtifacts(Ref{Workspace: name})
	}
	dev.StopProxyIfIdle()

	// Direct-mode projects' canonical paths live elsewhere, so trashing the
	// workspace dir cannot reach them — it clears the worktree shells and
	// whatever loose files were left in them.
	if _, err := trash.Put(WorkspaceDir(name)); err != nil {
		debug.Log("trash", "%s: %v", WorkspaceDir(name), err)
	}
	trash.Sweep()
	os.Remove(config.WorkspaceFile(name))
	if ws != nil {
		archiveChangelogs(Refs(ws)...)
	}
	// And those its record did not name: a restore had dropped the workstream,
	// or the file could not be read.
	archiveLeftChangelogs(func(_ string, ref Ref) bool { return ref.Workspace == name })
	return nil
}

// cleanupWorktree is the single place destructive worktree teardown happens.
// No-ops for direct-mode entries. The checkout is moved to the trash rather
// than deleted — a full build inside can be 100+ GB — and git is told to
// forget it, branch included: crew/<ws>/<wt>/<project> is crew's namespace,
// and a branch left behind per removed worktree is what `git branch` fills
// up with. Commits not on the base stay in the canonical repo's reflog;
// the count is logged so the log says what went. trash.Put refuses
// anything outside the workspaces tree.
func cleanupWorktree(ref Ref, wp WorkspaceProject) {
	if IsDirect(wp) {
		return
	}
	wtDir := WorktreePath(ref, wp.Name)

	// Never the canonical project repo itself, however the pool is set up.
	p := project.Get(wp.Name)
	if p != nil {
		pAbs, _ := filepath.Abs(p.Path)
		abs, _ := filepath.Abs(wtDir)
		if pAbs == abs {
			return
		}
	}
	if _, err := trash.Put(wtDir); err != nil {
		debug.Log("trash", "%s: %v", wtDir, err)
		return
	}
	if p != nil {
		exec.PruneWorktrees(p.Path)
		branch := BranchName(ref, wp.Name)
		if n := commitsNotOnBase(p.Path, ref, wp.Name); n > 0 {
			debug.Log("git", "%s: %d commits not on the base go with the branch — git reflog in %s has them", branch, n, p.Path)
		}
		exec.DeleteBranch(p.Path, branch)
	}
}
