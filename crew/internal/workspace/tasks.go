package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/task"
)

// Tasks live beside the workstream that owns them; what needs the
// workstream's repos — the scratch copy, the branches, the report to another
// workstream — is decided here, the records and rules in internal/task.

// TaskRef names one task: its workstream and its number.
type TaskRef struct {
	Ref Ref
	N   int
}

func (t TaskRef) String() string { return fmt.Sprintf("%s#%d", t.Ref, t.N) }

// ParseTaskRef reads <project>/<workstream>#<n>; needN refuses a bare ref.
func ParseTaskRef(s string, needN bool) (TaskRef, error) {
	refPart, n, err := task.SplitRef(s)
	if err != nil {
		return TaskRef{}, err
	}
	if needN && n == 0 {
		return TaskRef{}, fmt.Errorf("say which task: %s#<n>", refPart)
	}
	ref, err := ParseRef(refPart)
	if err != nil {
		return TaskRef{}, err
	}
	if ref.Worktree == "" || IsCheck(ref) {
		return TaskRef{}, fmt.Errorf("tasks belong to a workstream: <project>/<workstream>, not '%s'", refPart)
	}
	return TaskRef{Ref: ref, N: n}, nil
}

// requireWorkstream refuses a task ref whose workstream is not here.
func requireWorkstream(ref Ref) (*Workspace, *Worktree, error) {
	ws, err := Load(ref.Workspace)
	if err != nil {
		return nil, nil, fmt.Errorf("no project '%s'", ref.Workspace)
	}
	for i := range ws.Worktrees {
		if ws.Worktrees[i].Name == ref.Worktree {
			return ws, &ws.Worktrees[i], nil
		}
	}
	return nil, nil, fmt.Errorf("'%s' has no workstream '%s'", ref.Workspace, ref.Worktree)
}

// LocalSender reports whether a task's sender (<ref> or <ref>#<n>) is a
// workstream on this machine — the ones crew can report to itself.
func LocalSender(from string) bool {
	tr, err := ParseTaskRef(from, false)
	if err != nil {
		return false
	}
	_, _, err = requireWorkstream(tr.Ref)
	return err == nil
}

// NewTask is what crew task add records. About, Summary, Facts and Done are
// a report a task on another machine owes this workstream, which Voice OS on
// the main machine delivers (crew task add … --about --done); AboutClosed
// makes that delivery safe to retry.
type NewTask struct {
	Title, Body, From string
	Budget            float64
	Rounds            int
	About, Summary    string
	Facts             []task.Fact
	Done              bool
	AboutClosed       *time.Time
}

// AddTask records a new task, Not started (or a done report), numbered
// after the last. A report of the same closing already here (About and
// AboutClosed) is returned instead of a second one: an answer lost on the
// way makes Voice OS deliver again.
func AddTask(ref Ref, nt NewTask) (task.Task, error) {
	if strings.TrimSpace(nt.Title) == "" {
		return task.Task{}, errors.New("a task needs a title")
	}
	if _, _, err := requireWorkstream(ref); err != nil {
		return task.Task{}, err
	}
	var added task.Task
	err := task.Update(ref.Slug(), func(f *task.File) error {
		if existing := task.FindReport(f.Tasks, nt.About, nt.AboutClosed); existing != nil {
			added = *existing
			return nil
		}
		now := time.Now().UTC()
		added = task.Task{
			ID:          freeTaskID(),
			N:           f.Next,
			Title:       strings.TrimSpace(nt.Title),
			Body:        nt.Body,
			Status:      task.NotStarted,
			Summary:     nt.Summary,
			Facts:       nt.Facts,
			From:        nt.From,
			About:       nt.About,
			AboutClosed: nt.AboutClosed,
			Budget:      task.Budget{Limit: nt.Budget},
			Rounds:      task.Rounds{Limit: nt.Rounds},
			Created:     now,
			Updated:     now,
		}
		if nt.Done {
			added.Status, added.Closed = task.Done, &now
		}
		f.Next++
		f.Tasks = append(f.Tasks, added)
		return nil
	})
	return added, err
}

// freeTaskID is a random id nothing has used: no task record, no scratch
// folder, no task/<id> branch in a pool repo — a closed task's kept branch
// must never become a new task's.
func freeTaskID() string {
	pool, _ := project.List()
	for {
		id := task.NewID()
		if _, err := os.Stat(task.ScratchPath(id)); !errors.Is(err, os.ErrNotExist) {
			continue
		}
		if task.UsedID(id) {
			continue
		}
		taken := false
		for _, p := range pool {
			if task.BranchExists(p.Path, task.Branch(id)) {
				taken = true
				break
			}
		}
		if !taken {
			return id
		}
	}
}

// ListTasks is a workstream's tasks, interrupted runs noticed on the way.
// A read writes only when it noticed one: Voice OS reads every few seconds.
func ListTasks(ref Ref) ([]task.Task, error) {
	f, err := task.Load(ref.Slug())
	if err != nil {
		return nil, err
	}
	if !needsReconcile(f) {
		return f.Tasks, nil
	}
	var out []task.Task
	err = task.Update(ref.Slug(), func(f *task.File) error {
		now := time.Now().UTC()
		for i := range f.Tasks {
			task.Reconcile(&f.Tasks[i], now, task.Alive)
		}
		out = f.Tasks
		return nil
	})
	return out, err
}

func needsReconcile(f *task.File) bool {
	for _, t := range f.Tasks {
		if t.Run != nil && !task.Alive(t.Run.Owner) {
			return true
		}
	}
	return false
}

// UpdateTask is a locked change of one task.
func UpdateTask(tr TaskRef, fn func(*task.Task) error) (task.Task, error) {
	var out task.Task
	err := task.Update(tr.Ref.Slug(), func(f *task.File) error {
		t, err := f.Find(tr.N)
		if err != nil {
			return fmt.Errorf("%s: %w", tr.Ref, err)
		}
		task.Reconcile(t, time.Now().UTC(), task.Alive)
		if err := fn(t); err != nil {
			return err
		}
		out = *t
		return nil
	})
	return out, err
}

// ShowTask is one task, read.
func ShowTask(tr TaskRef) (task.Task, error) {
	tasks, err := ListTasks(tr.Ref)
	if err != nil {
		return task.Task{}, err
	}
	for _, t := range tasks {
		if t.N == tr.N {
			return t, nil
		}
	}
	return task.Task{}, fmt.Errorf("%s: no task %d", tr.Ref, tr.N)
}

// taskRepos is the workstream's repos with the checkout a scratch copy is
// taken from — its own for a worktree repo, the repo for a direct one.
// The folder returned is a repo-less workstream's own (Worktree.Dir).
func taskRepos(ref Ref) ([]task.RepoCheckout, string, error) {
	_, wt, err := requireWorkstream(ref)
	if err != nil {
		return nil, "", err
	}
	res, err := Resolve(ref)
	if err != nil {
		return nil, "", err
	}
	repos := make([]task.RepoCheckout, 0, len(res.Projects))
	for _, p := range res.Projects {
		repos = append(repos, task.RepoCheckout{Name: p.Name, Checkout: p.Path})
	}
	return repos, wt.Dir, nil
}

// TaskWorkdir is where a task's session works, made when missing: its
// scratch copy, or for a workstream with no repos its folder — there is
// nothing to copy. What Claude Code's WorktreeCreate hook asks crew for.
func TaskWorkdir(tr TaskRef) (string, error) {
	repos, dir, err := taskRepos(tr.Ref)
	if err != nil {
		return "", err
	}
	var path string
	_, err = UpdateTask(tr, func(t *task.Task) error {
		if t.IsClosed() {
			return task.ErrClosed
		}
		if len(repos) == 0 {
			if dir == "" {
				return fmt.Errorf("%s has no repos and no folder to work in", tr.Ref)
			}
			path = dir
			return nil
		}
		sc, err := task.MakeScratch(t.ID, repos)
		if err != nil {
			return err
		}
		t.Scratch, path = &sc, sc.Path
		debug.Log("task", "%s scratch at %s", tr, sc.Path)
		return nil
	})
	return path, err
}

// DropTaskScratch takes a task's copy away (WorktreeRemove), its branches
// kept for close to decide. A path that is no task's copy is refused.
func DropTaskScratch(tr TaskRef, path string) error {
	repos, _, err := taskRepos(tr.Ref)
	if err != nil {
		return err
	}
	_, err = UpdateTask(tr, func(t *task.Task) error {
		if t.Scratch == nil || t.Scratch.Path == "" {
			return nil
		}
		if !samePath(path, t.Scratch.Path) {
			return fmt.Errorf("%s is not %s's scratch copy", path, tr)
		}
		if err := task.DropScratch(t.Scratch.Path, repos); err != nil {
			return err
		}
		t.Scratch.Path = ""
		return nil
	})
	return err
}

// samePath compares two paths as the filesystem does: macOS hands /var and
// /private/var for one folder.
func samePath(a, b string) bool {
	resolve := func(p string) string {
		if r, err := filepath.EvalSymlinks(p); err == nil {
			return r
		}
		return filepath.Clean(p)
	}
	return resolve(a) == resolve(b)
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", n, word)
}

// ClosedTask is what closing a task did.
type ClosedTask struct {
	Task     task.Task `json:"task"`
	Deleted  []string  `json:"deleted_branches"`
	Kept     []string  `json:"kept_branches"`
	Reported string    `json:"reported,omitempty"`
}

// CloseTask finishes a task: its copy trashed, its branches deleted unless
// handed and not yet merged, and its report delivered when the sender's
// workstream is on this machine (else left pending for Voice OS).
func CloseTask(tr TaskRef) (ClosedTask, error) {
	repos, _, err := taskRepos(tr.Ref)
	if err != nil {
		return ClosedTask{}, err
	}
	out := ClosedTask{Deleted: []string{}, Kept: []string{}}
	t, err := UpdateTask(tr, func(t *task.Task) error {
		// Its session is working in the copy this would trash.
		if t.Run != nil && task.Alive(t.Run.Owner) {
			return fmt.Errorf("%s is running — stop it first (crew task stop)", tr)
		}
		if err := task.Close(t, time.Now().UTC()); err != nil {
			return err
		}
		closeScratch(t, repos, &out)
		return nil
	})
	if err != nil {
		return out, err
	}
	out.Task = t
	if t.Report != nil && t.Report.Pending {
		if to, err := deliverReport(tr, t); err == nil {
			out.Reported = to
			delivered, err := UpdateTask(tr, func(t *task.Task) error {
				t.Report.Pending = false
				return nil
			})
			if err != nil {
				debug.Log("task", "%s report delivered, not recorded: %v", tr, err)
			} else {
				out.Task = delivered
			}
		} else {
			debug.Log("task", "%s report to %s left pending: %v", tr, t.Report.To, err)
		}
	}
	return out, nil
}

// closeScratch is the disk half of a close: the copy to the trash, then each
// repo's branch by task.BranchesToDelete.
func closeScratch(t *task.Task, repos []task.RepoCheckout, out *ClosedTask) {
	if t.Scratch == nil {
		return
	}
	if err := task.DropScratch(t.Scratch.Path, repos); err != nil {
		// Kept on record, so the sweep never takes it for an orphan, and
		// no branch goes while a copy may still be on it.
		debug.Log("task", "scratch %s: %v", t.Scratch.Path, err)
		for _, repo := range t.Scratch.Repos {
			out.Kept = append(out.Kept, repo+": "+t.Scratch.Branch+" (its copy could not be removed)")
		}
		return
	}
	t.Scratch.Path = ""
	checkout := map[string]string{}
	merged := map[string]bool{}
	ahead := map[string]int{}
	for _, r := range repos {
		checkout[r.Name] = r.Checkout
		merged[r.Name] = task.Merged(r.Checkout, t.Scratch.Branch)
		ahead[r.Name] = task.Ahead(r.Checkout, t.Scratch.Branch)
	}
	deleted := map[string]bool{}
	failed := map[string]bool{}
	for _, repo := range task.BranchesToDelete(*t, merged) {
		c, ok := checkout[repo]
		if !ok {
			continue
		}
		if err := task.DeleteBranch(c, t.Scratch.Branch); err != nil {
			failed[repo] = true
			continue
		}
		line := repo + ": " + t.Scratch.Branch
		if n := ahead[repo]; n > 0 {
			line += fmt.Sprintf(" (%s not in the main checkout, still in the reflog)", plural(n, "commit"))
		}
		out.Deleted = append(out.Deleted, line)
		deleted[repo] = true
	}
	for _, repo := range t.Scratch.Repos {
		switch {
		case failed[repo]:
			out.Kept = append(out.Kept, repo+": "+t.Scratch.Branch+" (git would not delete it — checked out somewhere?)")
		case !deleted[repo]:
			out.Kept = append(out.Kept, repo+": "+t.Scratch.Branch)
		}
	}
}

// deliverReport leaves a done task in the sender's workstream with what the
// closed one found. It starts nothing: a reply is something to read. A
// sender on another machine (machine:ref) is Voice OS's to deliver.
func deliverReport(tr TaskRef, t task.Task) (string, error) {
	to := t.Report.To
	if strings.Contains(to, ":") {
		return "", errors.New("the sender is on another machine")
	}
	sender, err := ParseTaskRef(to, false)
	if err != nil {
		return "", err
	}
	if _, _, err := requireWorkstream(sender.Ref); err != nil {
		return "", err
	}
	err = task.Update(sender.Ref.Slug(), func(f *task.File) error {
		now := time.Now().UTC()
		f.Tasks = append(f.Tasks, task.Task{
			ID:      freeTaskID(),
			N:       f.Next,
			Title:   task.ReportTitle(tr.Ref.String(), t),
			Body:    t.Body,
			Status:  task.Done,
			Summary: t.Summary,
			Facts:   t.Facts,
			About:   tr.String(),
			Created: now,
			Updated: now,
			Closed:  &now,
		})
		f.Next++
		return nil
	})
	return sender.Ref.String(), err
}

// HandTask marks a task's work handed to the main session and returns what
// the main session is told.
func HandTask(tr TaskRef) (string, task.Task, error) {
	t, err := UpdateTask(tr, func(t *task.Task) error {
		if t.IsClosed() {
			return task.ErrClosed
		}
		now := time.Now().UTC()
		t.Handed, t.Updated = &now, now
		return nil
	})
	if err != nil {
		return "", t, err
	}
	return task.HandOver(tr.Ref.String(), t), t, nil
}

// closeTasksOf closes every open task of a workstream that is being
// removed, then drops its task file — before its checkouts go, while the
// branches can still be checked against them.
// A task that will not close keeps the file, so its copy stays on record.
func closeTasksOf(ref Ref) {
	f, err := task.Load(ref.Slug())
	if err != nil {
		return
	}
	failed := false
	for _, t := range f.Tasks {
		if !t.IsClosed() {
			if _, err := CloseTask(TaskRef{Ref: ref, N: t.N}); err != nil {
				debug.Log("task", "%s#%d not closed: %v", ref, t.N, err)
				failed = true
			}
		}
	}
	if !failed {
		task.Remove(ref.Slug())
	}
}

// refuseRunningTasks is what removing workstreams checks first: a running
// task's session works in a copy the removal would trash.
func refuseRunningTasks(refs ...Ref) error {
	var running []string
	for _, ref := range refs {
		running = append(running, RunningTasks(ref)...)
	}
	if len(running) > 0 {
		return fmt.Errorf("task %s is running — stop it first (crew task stop)", strings.Join(running, ", "))
	}
	return nil
}

// RunningTasks names a workstream's tasks with a live run — what a removal
// of the workstream refuses on.
func RunningTasks(ref Ref) []string {
	f, err := task.Load(ref.Slug())
	if err != nil {
		return nil
	}
	var out []string
	for _, t := range f.Tasks {
		if t.Run != nil && task.Alive(t.Run.Owner) {
			out = append(out, fmt.Sprintf("%s#%d", ref, t.N))
		}
	}
	return out
}

// OpenTasks counts a workstream's tasks that are not closed.
func OpenTasks(ref Ref) int {
	f, err := task.Load(ref.Slug())
	if err != nil {
		return 0
	}
	n := 0
	for _, t := range f.Tasks {
		if !t.IsClosed() {
			n++
		}
	}
	return n
}

// ScratchCopiesOf names the tasks holding a scratch copy of repo — in ref's
// workstream, or anywhere when ref is zero. A repo with one cannot leave.
func ScratchCopiesOf(repo string, ref Ref) []string {
	var out []string
	for _, slug := range task.Slugs() {
		if ref.Worktree != "" && slug != ref.Slug() {
			continue
		}
		f, err := task.Load(slug)
		if err != nil {
			continue
		}
		for _, t := range f.Tasks {
			if t.Scratch == nil || t.Scratch.Path == "" {
				continue
			}
			for _, r := range t.Scratch.Repos {
				if r == repo {
					out = append(out, fmt.Sprintf("%s#%d", dev.DisplayRef(slug), t.N))
				}
			}
		}
	}
	return out
}
