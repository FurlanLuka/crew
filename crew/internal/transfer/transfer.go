// Package transfer moves projects and workspace membership between machines
// as one file. Everything local — worktrees, ports, overrides — stays behind.
package transfer

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"sort"
	"strings"

	crewexec "github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// Version is the bundle format; Read refuses anything newer. 2 dropped the
// path: a v1 crew handed a path-less bundle would guess a parent directory
// as the checkout, so it must refuse instead. 3 carries each workstream's
// own repos, which a 2.x–7.x crew would flatten into one list. v1 and v2
// bundles still read.
const Version = 3

// Bundle is the file.
type Bundle struct {
	Version    int          `json:"version"`
	Projects   []Exported   `json:"projects"`
	Workspaces []Membership `json:"workspaces"`
}

// Exported is a pool entry by its identity: the remote it can be cloned
// from, with its config. The path stays behind — it is this machine's.
// A v1 bundle's path is read into Project.Path and shown as a hint only.
type Exported struct {
	project.Project
	Remote string `json:"remote,omitempty"`
}

// Membership is what a project is made of: its workstreams and each one's
// repos. Projects is every repo once — all a v2 bundle had, so a v2 bundle
// imports as one workstream holding them. Ports, overrides and health stay
// behind; they are this machine's.
type Membership struct {
	Name        string                       `json:"name"`
	Projects    []workspace.WorkspaceProject `json:"projects"`
	Workstreams []WorkstreamMembership       `json:"workstreams,omitempty"`
}

// WorkstreamMembership is one workstream by name and its repos.
type WorkstreamMembership struct {
	Name     string                       `json:"name"`
	Projects []workspace.WorkspaceProject `json:"projects"`
}

// workstreams is the membership's workstreams — a v2 bundle's one list as
// the main one.
func (m Membership) workstreams() []WorkstreamMembership {
	if len(m.Workstreams) > 0 {
		return m.Workstreams
	}
	return []WorkstreamMembership{{Name: workspace.DefaultWorktree, Projects: m.Projects}}
}

// ── Export ──

// Collect builds a bundle from the named projects and workspaces.
func Collect(projNames, wsNames []string) (Bundle, error) {
	pool, err := project.List()
	if err != nil {
		return Bundle{}, err
	}
	want := toSet(projNames)
	b := Bundle{Version: Version, Projects: []Exported{}, Workspaces: []Membership{}}
	for _, p := range pool {
		if want[p.Name] {
			remote := project.RemoteOf(p)
			p.Path = ""
			b.Projects = append(b.Projects, Exported{Project: p, Remote: remote})
		}
	}
	for _, name := range wsNames {
		ws, err := workspace.Load(name)
		if err != nil {
			return Bundle{}, fmt.Errorf("workspace %s: %w", name, err)
		}
		m := Membership{Name: ws.Name, Projects: ws.AllMembers()}
		for _, wt := range ws.Worktrees {
			if wt.Dir != "" {
				continue // a folder is this machine's, like a path
			}
			m.Workstreams = append(m.Workstreams, WorkstreamMembership{Name: wt.Name, Projects: wt.Projects})
		}
		if m.Projects == nil {
			m.Projects = []workspace.WorkspaceProject{}
		}
		b.Workspaces = append(b.Workspaces, m)
	}
	return b, nil
}

// WithoutRemote names the bundle projects nothing can clone — worth a line
// at export time, since the bundle is still a config backup. Pure.
func WithoutRemote(b Bundle) []string {
	var out []string
	for _, e := range b.Projects {
		if e.Remote == "" {
			out = append(out, e.Name)
		}
	}
	return out
}

// Uncovered names the workspace's projects that are not chosen. Pure.
func Uncovered(ws *workspace.Workspace, chosen map[string]bool) []string {
	return unmet(ws.AllMembers(), chosen)
}

// unmet is the one shape both sides share: members whose name is not in the
// set. Pure.
func unmet(members []workspace.WorkspaceProject, ok map[string]bool) []string {
	var missing []string
	for _, wp := range members {
		if !ok[wp.Name] {
			missing = append(missing, wp.Name)
		}
	}
	return missing
}

func Write(path string, b Bundle) error {
	data, err := Encode(b)
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}

// Encode is the bundle as written: indented, one trailing newline — the
// file and `crew export -` on stdout are the same bytes.
func Encode(b Bundle) ([]byte, error) {
	data, err := json.MarshalIndent(b, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(data, '\n'), nil
}

func Read(path string) (Bundle, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Bundle{}, err
	}
	return Decode(path, data)
}

// Decode checks a bundle's bytes; name is what an error calls it (a file,
// or stdin for `crew import -`).
func Decode(name string, data []byte) (Bundle, error) {
	var b Bundle
	if err := json.Unmarshal(data, &b); err != nil {
		return Bundle{}, fmt.Errorf("%s is not a crew export: %w", name, err)
	}
	if b.Version == 0 {
		return Bundle{}, fmt.Errorf("%s is not a crew export (no version)", name)
	}
	if b.Version > Version {
		return Bundle{}, fmt.Errorf("%s is version %d; this crew reads up to %d — run crew update", name, b.Version, Version)
	}
	return b, nil
}

// ── Import: inspection ──

// ProjectStatus is what the card knows before any key is pressed: whether
// the name is here, what its checkout points at, and whether the clone
// crew would make has somewhere to land.
type ProjectStatus struct {
	Exists      bool   // name already in the pool
	LocalRemote string // RemoteOf the local entry; "" when it has none
	// CloneDirTaken: ClonePath(name) already exists, so the default clone
	// is refused — --path adopts it, or it is deleted first.
	CloneDirTaken bool
	// Workspaces the local project is a member of: a replace that clones
	// is refused while any (its worktrees hang off the checkout).
	Workspaces []string
	// Local is the pool entry; set exactly when Exists.
	Local *project.Project
	// Found: a checkout already on this machine with the bundle's remote, which --path can use
	// instead of a second clone. Only the plan looks (MarkFound): an import never scans.
	Found string
}

// SameRemote: the local checkout is this repo, by key. Two empties are not
// the same repo — nothing was compared.
func (st ProjectStatus) SameRemote(remote string) bool {
	return st.Exists && remote != "" && crewexec.RepoKey(st.LocalRemote) == crewexec.RepoKey(remote)
}

// WorkspaceStatus: an existing name is skip-only.
type WorkspaceStatus struct {
	Exists bool
}

type Plan struct {
	Projects   []ProjectStatus
	Workspaces []WorkspaceStatus
	// Known is the pool as it was when the bundle was inspected — one
	// read, then the plan reasons over the snapshot.
	Known map[string]bool // project names in the pool
}

// Inspect checks a bundle against this machine: the pool, read once, each
// local entry's remote read off its checkout, and the clone dir. Per-card
// state that depends on earlier decisions (MissingMembers) is asked for
// per workspace row.
func Inspect(b Bundle) Plan {
	pool, _ := project.List()
	plan := Plan{Known: make(map[string]bool, len(pool))}
	byName := make(map[string]project.Project, len(pool))
	for _, p := range pool {
		plan.Known[p.Name] = true
		byName[p.Name] = p
	}
	members := membership()
	for _, e := range b.Projects {
		st := ProjectStatus{CloneDirTaken: project.CloneDirTaken(e.Name)}
		if local, ok := byName[e.Name]; ok {
			st.Exists, st.LocalRemote = true, project.RemoteOf(local)
			st.Local = &local
			st.Workspaces = members[e.Name]
		}
		plan.Projects = append(plan.Projects, st)
	}
	for _, m := range b.Workspaces {
		plan.Workspaces = append(plan.Workspaces, WorkspaceStatus{Exists: workspace.Exists(m.Name)})
	}
	return plan
}

// wouldClone: the plan clones this bundle project unless something on this machine stands in.
func wouldClone(st ProjectStatus, e Exported) bool {
	return !st.Exists && !st.CloneDirTaken && e.Remote != ""
}

// NeedsScan: some bundle project would be cloned here, so a checkout already on this machine
// could stand in for it. Pure.
func NeedsScan(b Bundle, plan Plan) bool {
	for i, e := range b.Projects {
		if wouldClone(plan.Projects[i], e) {
			return true
		}
	}
	return false
}

// MarkFound returns the plan with Found set on each bundle project that would be cloned and
// whose remote is a checkout crew found on this machine (crew add project --scan's rows). A
// checkout the pool already has is not offered, the first matching checkout wins, and one
// checkout stands in for one project. Pure: the plan passed in is left as it was.
func MarkFound(plan Plan, b Bundle, checkouts []project.Checkout) Plan {
	plan.Projects = slices.Clone(plan.Projects)
	used := map[string]bool{}
	for i, e := range b.Projects {
		if !wouldClone(plan.Projects[i], e) {
			continue
		}
		key := crewexec.RepoKey(e.Remote)
		for _, c := range checkouts {
			if c.Known || used[c.Path] || c.Remote == "" || crewexec.RepoKey(c.Remote) != key {
				continue
			}
			used[c.Path] = true
			plan.Projects[i].Found = c.Path
			break
		}
	}
	return plan
}

// membership is every workspace each project is a member of — the
// workspace files read once for the whole inspection, not once per bundle
// project.
func membership() map[string][]string {
	out := map[string][]string{}
	names, _ := workspace.List()
	for _, name := range names {
		ws, err := workspace.Load(name)
		if err != nil {
			continue
		}
		for _, wp := range ws.AllMembers() {
			out[wp.Name] = append(out[wp.Name], name)
		}
	}
	return out
}

// Refusals is what stops a non-interactive import before anything is
// cloned: bundle projects that cannot go as they are — no remote, the clone
// dir already taken, or (under --replace) another remote for a project
// whose worktrees hang off the local checkout. --all never guesses. Pure.
func Refusals(b Bundle, plan Plan, o ProjectOptions) []PlanRow {
	var out []PlanRow
	rows := PlanRows(b, plan)
	for i, e := range b.Projects {
		row, st := rows[i], plan.Projects[i]
		switch {
		case row.Status == StatusMissing || row.Status == StatusBlocked:
			out = append(out, row)
		case o.Replace && row.Status == StatusOtherRemote && len(st.Workspaces) > 0:
			row.Detail = replaceUnderWorktrees(e.Name, st.Workspaces).Error()
			out = append(out, row)
		}
	}
	return out
}

// AllRows is the non-interactive import of every bundle project, in
// order: the ones here are kept (swapped under --replace), the rest go
// through ApplyProject; a failure is that project's row, not the end of
// the run. The caller has already taken Refusals to heart.
func AllRows(b Bundle, plan Plan, o ProjectOptions, outcome func(ProjectResult) string) []PlanRow {
	rows := make([]PlanRow, 0, len(b.Projects))
	for i, e := range b.Projects {
		if plan.Projects[i].Exists && !o.Replace {
			rows = append(rows, PlanRow{Kind: "project", Name: e.Name, Status: "kept local"})
			continue
		}
		res, err := ApplyProject(b, plan, e.Name, o)
		if err != nil {
			rows = append(rows, PlanRow{Kind: "project", Name: e.Name, Status: "failed", Detail: err.Error()})
			continue
		}
		rows = append(rows, PlanRow{Kind: "project", Name: e.Name, Status: outcome(res), Detail: res.Path})
	}
	return rows
}

// RefusalLines is how --all names what it will not touch. Pure.
func RefusalLines(rows []PlanRow) []string {
	lines := make([]string, 0, len(rows))
	for _, r := range rows {
		lines = append(lines, fmt.Sprintf("  %s\t%s\t%s", r.Name, r.Status, r.Detail))
	}
	return lines
}

// MissingMembers is what keeps a workspace card from offering y: members not
// present — neither accepted in this import nor in the pool snapshot. Pure.
func MissingMembers(m Membership, present map[string]bool) []string {
	return unmet(m.Projects, present)
}

// ReferencedBy names the bundle members whose bindings point at projName, so
// a rename can warn about what it leaves dangling. Pure.
func ReferencedBy(b Bundle, projName string) []string {
	var refs []string
	for _, e := range b.Projects {
		for _, bd := range e.Bindings {
			if strings.Contains(bd.Value, "{{"+projName+"}}") || strings.Contains(bd.Value, "{{"+projName+"/") || strings.Contains(bd.Value, "{{"+projName+".") {
				refs = append(refs, e.Name+"'s "+bd.Var)
			}
		}
	}
	sort.Strings(refs)
	return refs
}

// ── Import: actions ──

// ImportProject adds p to the pool. With replace, the record that matched
// the bundle's original name is swapped out — whatever the name field says
// now — so a card that was renamed and replaced does not leave the old one.
func ImportProject(original string, p project.Project, replace bool) error {
	if err := project.ValidateName(p.Name); err != nil {
		return err
	}
	if replace {
		if err := project.Remove(original); err != nil {
			return err
		}
	} else if project.Get(p.Name) != nil {
		return fmt.Errorf("project '%s' already exists", p.Name)
	}
	return project.Add(p)
}

// Members is every repo the membership's workstreams hold — what the
// base-branch helpers read before anything exists on disk.
func (m Membership) Members() []workspace.WorkspaceProject { return m.Projects }

// ImportWorkspace creates the project's workstreams the way crew add
// workstream does: every repo checked before anything happens, then one
// runner per repo, each failure recorded as it lands. Returns the first
// workstream's ref once the runners are started (false when it had no
// repos: nothing to run); the error is pre-flight only.
func ImportWorkspace(m Membership, opts workspace.CheckoutOptions) (workspace.Ref, bool, error) {
	if err := workspace.NameAvailable(m.Name); err != nil {
		return workspace.Ref{Workspace: m.Name}, false, err
	}
	var first workspace.Ref
	started := false
	for i, w := range m.workstreams() {
		ref := workspace.Ref{Workspace: m.Name, Worktree: w.Name}
		if i == 0 {
			first = ref
		}
		specs := make([]workspace.ProjectSpec, len(w.Projects))
		for j, wp := range w.Projects {
			specs[j] = workspace.ProjectSpec{Name: wp.Name, Mode: wp.Mode}
		}
		if err := workspace.AddWorkstream(ref, workspace.WorkstreamSpec{Repos: specs}, opts); err != nil {
			return first, started, err
		}
		started = started || len(specs) > 0
	}
	return first, started, nil
}

// WorkspaceRow is the import's row for a workspace and whether it counts
// as failed for the exit code: an error is `failed`; a create whose
// runners are still going is `created` with the status command; one
// waited for with issues is `created` with the fix line and still failed.
// Pure over the health the caller read (nil while not waited for).
func WorkspaceRow(name string, started bool, h *workspace.Health, waited bool, err error) (PlanRow, bool) {
	if err != nil {
		return PlanRow{Kind: "workspace", Name: name, Status: "failed", Detail: err.Error()}, true
	}
	row := PlanRow{Kind: "workspace", Name: name, Status: "created"}
	ref := workspace.Ref{Workspace: name, Worktree: workspace.DefaultWorktree}
	switch {
	case !started:
		return row, false
	case !waited:
		row.Detail = fmt.Sprintf("installing — crew setup status %s", ref)
		return row, false
	case h != nil:
		row.Detail = fmt.Sprintf("%d issue(s) recorded — crew fix %s --print / crew verify %s", len(h.Issues), ref, ref)
		return row, true
	}
	return row, false
}

// ── helpers ──

func toSet(names []string) map[string]bool {
	set := make(map[string]bool, len(names))
	for _, n := range names {
		set[n] = true
	}
	return set
}
