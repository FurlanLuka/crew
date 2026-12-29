package workspace

import (
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/trash"
)

// BranchName is the branch a project's checkout gets in one worktree.
//
// The worktree is part of the name because git refuses to check the same branch
// out twice: without it, adding a second worktree to a workspace would try to
// recreate a branch that already exists, and both `git worktree add -b` and the
// reuse fallback fail on that.
func BranchName(ref Ref, projName string) string {
	if ref.Worktree == "" {
		return "crew/" + ref.Workspace + "/" + projName
	}
	return "crew/" + ref.Workspace + "/" + ref.Worktree + "/" + projName
}

// Refs lists every worktree of a workspace as a Ref. A workspace with no
// worktrees yields the single flat pre-nesting ref.
func Refs(ws *Workspace) []Ref {
	if len(ws.Worktrees) == 0 {
		return []Ref{{Workspace: ws.Name}}
	}
	refs := make([]Ref, 0, len(ws.Worktrees))
	for _, wt := range ws.Worktrees {
		refs = append(refs, Ref{Workspace: ws.Name, Worktree: wt.Name})
	}
	return refs
}

// CheckoutOptions controls what happens after a project is checked out.
type CheckoutOptions struct {
	// Install runs the project's setup steps (mise, the lockfile's package
	// manager, or the explicit setup command). Off skips them entirely.
	Install bool
	// Smoke starts the servers afterwards, watches each until it listens,
	// dies or the ceiling passes, and stops them: the check that finds a
	// missing var before you do.
	Smoke bool
}

// createProjectWorktree checks a project out into one worktree: a git
// worktree on its own branch with .env files copied in (gitignored, so git
// would not bring them). Installing is a separate step — see setupProject —
// so a failed install never leaves a half-made worktree.
func createProjectWorktree(ref Ref, p project.Project) error {
	wtDir := WorktreePath(ref, p.Name)
	baseBranch := DefaultBranch(p.Path)

	if err := exec.CreateGitWorktree(p.Path, wtDir, BranchName(ref, p.Name), baseBranch); err != nil {
		// Leave nothing behind: a directory here would make the next attempt
		// read git's "already exists" as a branch to reuse.
		cleanupWorktree(ref, WorkspaceProject{Name: p.Name})
		return err
	}
	exec.CopyEnvFiles(envSource(ref, p), wtDir)
	// The checkout is fine either way; the install step trusts again and
	// says so if it cannot.
	exec.TrustMise(wtDir)
	return nil
}

// envSource is where a new checkout's .env files come from: the canonical
// repo when it has any, otherwise a sibling worktree of the same workspace.
// The canonical repo often has none — the real .env was only ever written
// inside a checkout — and a worktree without one cannot start.
func envSource(ref Ref, p project.Project) string {
	if exec.HasEnvFiles(p.Path) {
		return p.Path
	}
	ws, err := Load(ref.Workspace)
	if err != nil {
		return p.Path
	}
	for _, sibling := range Refs(ws) {
		if sibling.Worktree == ref.Worktree {
			continue
		}
		if dir := WorktreePath(sibling, p.Name); exec.HasEnvFiles(dir) {
			return dir
		}
	}
	return p.Path
}

// setupProject runs one checkout's install steps in this process — the
// pre-2.0 flat path; a worktree's installs run in their runner.
func setupProject(ref Ref, p project.Project) error {
	wtDir := WorktreePath(ref, p.Name)
	if err := exec.RunSetup(wtDir, exec.SetupSteps(wtDir, p.Setup, p.EnvCmd), nil, nil); err != nil {
		return &ProjectSetupError{Project: p.Name, Err: err}
	}
	return nil
}

// ProjectSetupError names the project whose install failed, so the failure
// can be recorded against it.
type ProjectSetupError struct {
	Project string
	Err     error
}

func (e *ProjectSetupError) Error() string { return e.Project + ": " + e.Err.Error() }
func (e *ProjectSetupError) Unwrap() error { return e.Err }

// installDetail is the step's output tail when there is one — the terminal
// gets the last few lines, the record keeps enough to read.
func installDetail(err error) string {
	var se *exec.StepError
	if errors.As(err, &se) && se.Output != "" {
		return se.Step + ":\n" + se.Output
	}
	var pe *ProjectSetupError
	if errors.As(err, &pe) {
		return pe.Err.Error()
	}
	return err.Error()
}

func memberOf(members []WorkspaceProject, name string) (WorkspaceProject, bool) {
	for _, wp := range members {
		if wp.Name == name {
			return wp, true
		}
	}
	return WorkspaceProject{}, false
}

func memberNames(members []WorkspaceProject) []string {
	names := make([]string, 0, len(members))
	for _, wp := range members {
		names = append(names, wp.Name)
	}
	return names
}

// Setup re-runs every project's installs (or the named ones'), each in
// its own runner, with the smoke when asked — the same check creation
// runs, installs forced. Returns once the runners are started.
func Setup(ref Ref, opts CheckoutOptions, only []string) error {
	ws, err := loadFor(ref)
	if err != nil {
		return err
	}
	if opts.Smoke && dev.Running(ref.Slug()) {
		return ErrServersRunning
	}
	names, err := chosenMembers(ref, ws.membersOf(ref.Worktree), only)
	if err != nil {
		return err
	}
	return StartSetup(ref, jobsFor(names, CheckoutOptions{Install: true, Smoke: opts.Smoke}))
}

// chosenMembers is the members a filter names — every one of them, or all
// of them with no filter. A name that is not a member is an error, not a
// silent no-op.
func chosenMembers(ref Ref, members []WorkspaceProject, only []string) ([]string, error) {
	if len(only) == 0 {
		return memberNames(members), nil
	}
	for _, n := range only {
		if _, ok := memberOf(members, n); !ok {
			return nil, fmt.Errorf("repo '%s' is not in %s", n, ref)
		}
	}
	return only, nil
}

func missingCheckouts(ref Ref, members []WorkspaceProject) map[string]bool {
	missing := map[string]bool{}
	for _, wp := range members {
		if !IsDirect(wp) && !dirExists(WorktreePath(ref, wp.Name)) {
			missing[wp.Name] = true
		}
	}
	return missing
}

// SetupStepsFor previews what a checkout of p would run, for output that
// shows the plan before doing it.
func SetupStepsFor(p project.Project) []exec.SetupStep {
	return exec.SetupSteps(p.Path, p.Setup, p.EnvCmd)
}

// removeWorktreeArtifacts deletes everything crew keys by one worktree's slug:
// its setup runners and their files, its dev session and routes, logs,
// prompt and editor workspace file. The runners go first — one still
// installing into a checkout about to be trashed would record health on
// a worktree that no longer exists.
func removeWorktreeArtifacts(ref Ref) {
	removeSetupArtifacts(ref)
	removeDevArtifacts(ref)
}

// removeDevArtifacts is the half a passed check also takes: the dev
// session, its logs, the prompt and the .code-workspace — not the setup
// dir, which a check keeps for the ✓ table.
func removeDevArtifacts(ref Ref) {
	dev.StopAll(ref.Slug())
	os.RemoveAll(dev.LogDir(ref.Slug()))
	os.Remove(PromptFilePath(ref))
	os.Remove(CodeWorkspaceFilePath(ref))
}

// AddWorktree is the pre-8.0 `crew add worktree <ws>/<name>`: a new
// workstream holding every repo the project's workstreams hold. A direct
// repo cannot be in two workstreams, so a project with one refuses and
// names `crew add workstream`, which takes the repos to use.
func AddWorktree(wsName, name string, opts CheckoutOptions) error {
	ws, err := Load(wsName)
	if err != nil {
		return err
	}
	members := ws.AllMembers()
	if err := copyRefusal(wsName, members); err != nil {
		return fmt.Errorf("%w — make the new one with crew add workstream %s/%s and the repos it needs", err, wsName, name)
	}
	ref, err := addWorktreeRecord(wsName, name, members, nil)
	if err != nil {
		return err
	}
	return StartSetup(ref, jobsFor(memberNames(members), opts))
}

// copyRefusal is why the repos of what (a workstream or a project) cannot
// be copied into another workstream, nil when they can: a direct repo is
// one canonical checkout, which only one workstream may hold. Pure.
func copyRefusal(what string, members []WorkspaceProject) error {
	for _, wp := range members {
		if IsDirect(wp) {
			return fmt.Errorf("%s holds '%s' directly, which only one workstream can do: %w", what, wp.Name, ErrDirectRepo)
		}
	}
	return nil
}

// ErrDirectRepo is a copy refused because the source holds a repo directly.
var ErrDirectRepo = errors.New("a direct repo cannot be copied")

// copySource is a workstream's repos and overrides, ready to copy into a new
// one: --like and crew duplicate. Refused while the source is still being
// made — its .env, which the copy takes, may not be there — and when it
// holds a repo directly.
func copySource(ref Ref) ([]WorkspaceProject, map[string]string, error) {
	ws, err := Load(ref.Workspace)
	if err != nil {
		return nil, nil, err
	}
	src, err := selectWorktree(ws, ref.Worktree)
	if err != nil {
		return nil, nil, err
	}
	ref.Worktree = src.Name
	if SetupRunning(ref) {
		return nil, nil, SetupRunningError(ref)
	}
	members := ws.ownMembers(src)
	if err := copyRefusal(ref.String(), members); err != nil {
		return nil, nil, err
	}
	overrides := map[string]string{}
	for k, v := range src.Overrides {
		overrides[k] = v
	}
	return append([]WorkspaceProject(nil), members...), overrides, nil
}

// WorkstreamSpec is a new workstream: its repos, or a source to copy them
// (and its overrides) from, or a folder for a workstream with no repos.
type WorkstreamSpec struct {
	Repos []ProjectSpec
	Like  *Ref
	Dir   string
	Title string
}

// AddWorkstream records a new workstream — making its project when it is
// the first — and starts one runner per repo: checkout, install, smoke,
// each failure recorded as it happens. Every check runs before anything is
// written, so a refused workstream leaves no file behind. Returns once the
// runners are spawned; the error is only for the pre-flight. Ends on `crew
// setup status <ref>`.
func AddWorkstream(ref Ref, spec WorkstreamSpec, opts CheckoutOptions) error {
	if err := requireMigrated(); err != nil {
		return err
	}
	if err := ValidateName("workstream", ref.Worktree); err != nil {
		return err
	}
	if ref.Workspace == CheckWorkspace {
		return fmt.Errorf("project name '%s' is reserved — it is where crew check project runs", CheckWorkspace)
	}
	if ref.Workspace == ChatProject && spec.Dir == "" {
		return fmt.Errorf("project '%s' holds the plain sessions — crew chat add makes one", ChatProject)
	}
	if _, err := os.Stat(config.WorkspaceFile(ref.Workspace)); os.IsNotExist(err) {
		if err := ValidateName("project", ref.Workspace); err != nil {
			return err
		}
	}
	if spec.Dir != "" {
		if len(spec.Repos) > 0 || spec.Like != nil {
			return errors.New("a workstream with --dir has no repos — leave out the repos and --like")
		}
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		dir, err := ResolveFolder(spec.Dir, home)
		if err != nil {
			return err
		}
		clearChangelogName(ref)
		return addFolderRecord(ref.Workspace, Worktree{Name: ref.Worktree, Dir: dir, Title: spec.Title, Created: time.Now().UTC().Format(time.RFC3339)})
	}
	members, overrides, err := workstreamMembers(ref, spec)
	if err != nil {
		return err
	}
	if err := ensureProjectFile(ref.Workspace); err != nil {
		return err
	}
	if _, err := addWorktreeRecord(ref.Workspace, ref.Worktree, members, overrides); err != nil {
		if ws, loadErr := Load(ref.Workspace); loadErr == nil && len(ws.Worktrees) == 0 {
			os.Remove(config.WorkspaceFile(ref.Workspace))
		}
		return err
	}
	if len(members) == 0 {
		return nil
	}
	return StartSetup(ref, jobsFor(memberNames(members), opts))
}

// workstreamMembers is the pre-flight of a new workstream's repos: the
// given specs validated, or the source's repos and overrides.
func workstreamMembers(ref Ref, spec WorkstreamSpec) ([]WorkspaceProject, map[string]string, error) {
	if spec.Like != nil {
		if len(spec.Repos) > 0 {
			return nil, nil, errors.New("--like copies the source's repos — leave out the repo names")
		}
		members, overrides, err := copySource(*spec.Like)
		if errors.Is(err, ErrDirectRepo) {
			return nil, nil, fmt.Errorf("%w — name the repos instead of --like", err)
		}
		if err != nil {
			return nil, nil, err
		}
		return members, overrides, nil
	}
	if len(spec.Repos) > 0 {
		if err := validateSpecs(ref, nil, spec.Repos); err != nil {
			return nil, nil, err
		}
	}
	members := make([]WorkspaceProject, 0, len(spec.Repos))
	for _, r := range spec.Repos {
		members = append(members, WorkspaceProject{Name: r.Name, Mode: persistedMode(r.Mode)})
	}
	return members, nil, nil
}

// jobsFor is one job per name with the same options.
func jobsFor(names []string, opts CheckoutOptions) []ProjectJob {
	jobs := make([]ProjectJob, 0, len(names))
	for _, n := range names {
		jobs = append(jobs, ProjectJob{Project: n, Install: opts.Install, Smoke: opts.Smoke})
	}
	return jobs
}

// addWorktreeRecord is the pre-flight and the record: the worktree is on
// the workspace, with its overrides, before any runner starts — from then
// on every directory made belongs to a worktree the list knows, and a
// runner's smoke already sees the overrides.
func addWorktreeRecord(wsName, name string, members []WorkspaceProject, overrides map[string]string) (Ref, error) {
	ref := Ref{Workspace: wsName, Worktree: name}
	clearChangelogName(ref)
	err := Update(wsName, func(ws *Workspace) error {
		if err := WorktreeAddRefusal(*ws, name); err != nil {
			return err
		}
		if err := os.MkdirAll(WorktreeDir(ref), 0o755); err != nil {
			return err
		}
		ws.Worktrees = append(ws.Worktrees, Worktree{Name: name, Projects: members, Overrides: overrides, Created: time.Now().UTC().Format(time.RFC3339)})
		return nil
	})
	return ref, err
}

// WorktreeAddRefusal is why name cannot be a new worktree of ws, nil when
// it can. Pure — the CLI asks it before printing anything, and the record
// asks it again under the workspace's lock.
func WorktreeAddRefusal(ws Workspace, name string) error {
	if err := ValidateName("workstream", name); err != nil {
		return err
	}
	if len(ws.Worktrees) == 0 && len(ws.LegacyProjects) > 0 {
		return fmt.Errorf("'%s' predates worktrees — run `crew migrate` first", ws.Name)
	}
	for _, wt := range ws.Worktrees {
		if wt.Name == name {
			return fmt.Errorf("'%s' already has a workstream '%s'", ws.Name, name)
		}
	}
	return nil
}

// TrashNotice is the one line to show wherever disk is about to be used:
// removed checkouts are cleared in the background, so the space they took
// may not be back yet.
func TrashNotice() string {
	n := trash.Entries()
	switch n {
	case 0:
		return ""
	case 1:
		return "trash: 1 removed checkout still clearing in background"
	}
	return fmt.Sprintf("trash: %d removed checkouts still clearing in background", n)
}

// RemoveWorktree destroys a worktree's checkouts and forgets it. On the
// check workspace it is the kept check that goes.
func RemoveWorktree(wsName, name string) error {
	if wsName == CheckWorkspace {
		return RemoveCheck(name)
	}
	// Refused before any checkout goes to the trash.
	if err := requireMigrated(); err != nil {
		return err
	}
	ws, err := Load(wsName)
	if err != nil {
		return err
	}

	found := false
	remaining := make([]Worktree, 0, len(ws.Worktrees))
	for _, wt := range ws.Worktrees {
		if wt.Name == name {
			found = true
			continue
		}
		remaining = append(remaining, wt)
	}
	if !found {
		return fmt.Errorf("'%s' has no workstream '%s'", wsName, name)
	}
	// A project exists only while it has a workstream: removing the last one
	// removes the project, so no empty file is left to read as pre-2.0.
	if len(remaining) == 0 {
		return Remove(wsName)
	}

	ref := Ref{Workspace: wsName, Worktree: name}
	if err := refuseRunningTasks(ref); err != nil {
		return err
	}
	closeTasksOf(ref)
	removeWorktreeArtifacts(ref)
	for _, wp := range ws.membersOf(name) {
		cleanupWorktree(ref, wp)
	}
	// Whatever else accumulated in the worktree dir goes the same way.
	if _, err := trash.Put(WorktreeDir(ref)); err != nil {
		debug.Log("trash", "%s: %v", WorktreeDir(ref), err)
	}
	trash.Sweep()

	// The disk work above can take a minute on a large checkout, and another
	// removal may have saved the workspace meanwhile. Drop this entry from
	// the file as it is now, not from the snapshot taken before.
	if err := dropWorktreeRecord(wsName, name); err != nil {
		return err
	}
	archiveChangelogs(ref)
	return nil
}

func dropWorktreeRecord(wsName, name string) error {
	return Update(wsName, func(ws *Workspace) error {
		remaining := ws.Worktrees[:0:0]
		for _, wt := range ws.Worktrees {
			if wt.Name != name {
				remaining = append(remaining, wt)
			}
		}
		ws.Worktrees = remaining
		return nil
	})
}

// DuplicateWorktree creates a new worktree in the same workspace, carrying the
// source worktree's overrides across before its runners start. Ports are
// deliberately not copied: two worktrees on the same ports is the
// collision this whole model exists to prevent. Refuses while the source
// is still being made — its .env, which the copy takes, may not be there.
func DuplicateWorktree(ref Ref, newName string, opts CheckoutOptions) error {
	members, overrides, err := copySource(ref)
	if err != nil {
		return err
	}
	dst, err := addWorktreeRecord(ref.Workspace, newName, members, overrides)
	if err != nil {
		return err
	}
	return StartSetup(dst, jobsFor(memberNames(members), opts))
}

// SetOverride pins a variable for one worktree.
func SetOverride(ref Ref, key, value string) error {
	return updateWorktree(ref, func(wt *Worktree) {
		if wt.Overrides == nil {
			wt.Overrides = map[string]string{}
		}
		wt.Overrides[key] = value
	})
}

// ClearOverride removes a worktree override.
func ClearOverride(ref Ref, key string) error {
	return updateWorktree(ref, func(wt *Worktree) { delete(wt.Overrides, key) })
}

// SavePorts records the ports a worktree's servers were bound to, so the
// next start reuses them — merged, not replaced: the runners of one
// worktree each refresh their own project's ports. A pre-worktree
// workspace has nowhere to keep them and is left alone.
func SavePorts(ref Ref, ports map[string]int) error {
	if ref.Worktree == "" || len(ports) == 0 {
		return nil
	}
	return updateWorktree(ref, func(wt *Worktree) {
		if wt.Ports == nil {
			wt.Ports = map[string]int{}
		}
		for k, v := range ports {
			wt.Ports[k] = v
		}
	})
}

// updateWorktree is Update narrowed to one worktree of the workspace,
// resolved the way a Ref is (the only one when unnamed).
func updateWorktree(ref Ref, fn func(*Worktree)) error {
	return updateFor(ref, func(ws *Workspace) error {
		wt, err := selectWorktree(ws, ref.Worktree)
		if err != nil {
			return err
		}
		if i := worktreeIndex(ws, wt.Name); i >= 0 {
			fn(&ws.Worktrees[i])
			return nil
		}
		return fmt.Errorf("project '%s' has no workstream '%s'", ref.Workspace, wt.Name)
	})
}
