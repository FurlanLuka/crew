package workspace

import (
	"errors"
	"fmt"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"os"
	osexec "os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/task"
)

// taskStream is a workstream ws/main of two real repos, api and web, checked
// out, plus ws/other with api alone — another workstream to send from.
func taskStream(t *testing.T) (main, other Ref) {
	t.Helper()
	tmp := setupTestConfig(t)
	for _, name := range []string{"api", "web"} {
		repo := filepath.Join(tmp, "repos", name)
		os.MkdirAll(repo, 0o755)
		initRepo(t, repo)
		project.Add(project.Project{Name: name, Path: repo})
	}
	main, other = Ref{Workspace: "ws", Worktree: "main"}, Ref{Workspace: "ws", Worktree: "other"}
	if err := AddWorkstream(main, WorkstreamSpec{Repos: []ProjectSpec{{Name: "api"}, {Name: "web"}}}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := AddWorkstream(other, WorkstreamSpec{Repos: []ProjectSpec{{Name: "api"}}}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	return main, other
}

func gitIn(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := osexec.Command("git", append([]string{"-C", dir, "-c", "user.email=a@b", "-c", "user.name=test"}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func branchIn(dir, branch string) bool {
	return osexec.Command("git", "-C", dir, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch).Run() == nil
}

func addTask(t *testing.T, ref Ref, title string) TaskRef {
	t.Helper()
	tk, err := AddTask(ref, NewTask{Title: title})
	if err != nil {
		t.Fatal(err)
	}
	return TaskRef{Ref: ref, N: tk.N}
}

// One folder, a worktree of every repo on task/<id> from the main checkout's
// HEAD; asked again, the same folder.
func TestTaskWorkdir_CopiesEveryRepo(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "Fix the cart")
	gitIn(t, WorktreePath(main, "api"), "commit", "--allow-empty", "-m", "main's work")

	path, err := TaskWorkdir(tr)
	if err != nil {
		t.Fatal(err)
	}
	tk, _ := ShowTask(tr)
	if path != task.ScratchPath(tk.ID) || tk.Scratch == nil || strings.Join(tk.Scratch.Repos, ",") != "api,web" {
		t.Fatalf("path %s, scratch %+v", path, tk.Scratch)
	}
	for _, repo := range []string{"api", "web"} {
		if got := gitIn(t, filepath.Join(path, repo), "rev-parse", "--abbrev-ref", "HEAD"); got != "task/"+tk.ID {
			t.Errorf("%s is on %s", repo, got)
		}
	}
	if gitIn(t, filepath.Join(path, "api"), "log", "-1", "--format=%s") != "main's work" {
		t.Error("the copy is not from the main checkout's HEAD")
	}
	for _, f := range []string{".env", "node_modules"} {
		if _, err := os.Stat(filepath.Join(path, "api", f)); err == nil {
			t.Errorf("the copy has %s — nothing but the checkout belongs there", f)
		}
	}
	again, err := TaskWorkdir(tr)
	if err != nil || again != path {
		t.Errorf("second call: %s %v", again, err)
	}
}

// A repo that cannot be copied takes back the ones already made: no folder,
// no branch.
func TestTaskWorkdir_RollsBack(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	os.RemoveAll(WorktreePath(main, "web"))

	if _, err := TaskWorkdir(tr); err == nil || !strings.Contains(err.Error(), "web") {
		t.Fatalf("err = %v", err)
	}
	tk, _ := ShowTask(tr)
	if tk.Scratch != nil {
		t.Errorf("a failed copy was recorded: %+v", tk.Scratch)
	}
	if _, err := os.Stat(task.ScratchPath(tk.ID)); !os.IsNotExist(err) {
		t.Error("the scratch folder was left")
	}
	if branchIn(WorktreePath(main, "api"), "task/"+tk.ID) {
		t.Error("api's task branch was left")
	}
}

// A workstream with no repos works in its folder: no copy, no branch.
func TestTaskWorkdir_FolderWorkstream(t *testing.T) {
	setupTestConfig(t)
	dir := t.TempDir()
	ref := Ref{Workspace: "notes", Worktree: "main"}
	if err := AddWorkstream(ref, WorkstreamSpec{Dir: dir}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	tr := addTask(t, ref, "Summarise")
	path, err := TaskWorkdir(tr)
	if err != nil || path != dir {
		t.Fatalf("%s %v", path, err)
	}
	if tk, _ := ShowTask(tr); tk.Scratch != nil {
		t.Errorf("scratch = %+v", tk.Scratch)
	}
	if entries, _ := os.ReadDir(config.ScratchDir()); len(entries) != 0 {
		t.Error("a scratch folder was made")
	}
}

// Close: the copy goes, each branch by the rule, and nothing is left on
// disk for a task with no work of its own.
func TestCloseTask_CleansUp(t *testing.T) {
	main, _ := taskStream(t)

	plain := addTask(t, main, "no work")
	path, _ := TaskWorkdir(plain)
	res, err := CloseTask(plain)
	if err != nil {
		t.Fatal(err)
	}
	tk := res.Task
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("the copy is still there")
	}
	for _, repo := range []string{"api", "web"} {
		if branchIn(WorktreePath(main, repo), "task/"+tk.ID) {
			t.Errorf("%s keeps the branch", repo)
		}
		if out := gitIn(t, WorktreePath(main, repo), "worktree", "list"); strings.Contains(out, tk.ID) {
			t.Errorf("git still lists the copy in %s:\n%s", repo, out)
		}
	}
	if !tk.IsClosed() || tk.Status != task.Done || len(res.Deleted) != 2 {
		t.Errorf("closed = %+v", res)
	}

	// Handed: api's branch is merged into main's checkout, web's is not.
	handed := addTask(t, main, "handed")
	path, _ = TaskWorkdir(handed)
	gitIn(t, filepath.Join(path, "api"), "commit", "--allow-empty", "-m", "api work")
	gitIn(t, filepath.Join(path, "web"), "commit", "--allow-empty", "-m", "web work")
	if _, _, err := HandTask(handed); err != nil {
		t.Fatal(err)
	}
	tk, _ = ShowTask(handed)
	gitIn(t, WorktreePath(main, "api"), "merge", "--ff-only", "task/"+tk.ID)
	res, err = CloseTask(handed)
	if err != nil {
		t.Fatal(err)
	}
	if branchIn(WorktreePath(main, "api"), "task/"+tk.ID) {
		t.Error("the merged branch was kept")
	}
	if !branchIn(WorktreePath(main, "web"), "task/"+tk.ID) {
		t.Error("handed, unmerged work was deleted")
	}
	if strings.Join(res.Kept, ",") != "web: task/"+tk.ID {
		t.Errorf("kept = %v", res.Kept)
	}
}

// The hook's remove takes the copy and keeps the branches for close; a
// path that is not this task's copy is refused.
func TestDropTaskScratch(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	path, _ := TaskWorkdir(tr)
	if err := DropTaskScratch(tr, WorktreePath(main, "api")); err == nil {
		t.Error("the main checkout was accepted as the task's copy")
	}
	if err := DropTaskScratch(tr, path); err != nil {
		t.Fatal(err)
	}
	tk, _ := ShowTask(tr)
	if _, err := os.Stat(path); !os.IsNotExist(err) || tk.Scratch.Path != "" {
		t.Errorf("copy left: %+v", tk.Scratch)
	}
	if !branchIn(WorktreePath(main, "api"), "task/"+tk.ID) {
		t.Error("the branch went with the copy")
	}
	// Made again after a remove: the branch is reused, work on it kept.
	if again, err := TaskWorkdir(tr); err != nil || again != path {
		t.Errorf("remade: %s %v", again, err)
	}
}

// A task opened from another workstream reports there as a done task when
// it closes, and starts nothing; its own report owes nothing further.
func TestCloseTask_ReportsToSender(t *testing.T) {
	main, other := taskStream(t)
	tk, err := AddTask(main, NewTask{Title: "Check the logs", From: other.String()})
	if err != nil {
		t.Fatal(err)
	}
	tr := TaskRef{Ref: main, N: tk.N}
	UpdateTask(tr, func(t *task.Task) error {
		t.Summary = "no errors since the deploy"
		t.Facts = []task.Fact{{Label: "Errors", Value: "0"}}
		return nil
	})
	res, err := CloseTask(tr)
	if err != nil {
		t.Fatal(err)
	}
	if res.Reported != other.String() || res.Task.Report.Pending {
		t.Errorf("report = %+v %q", res.Task.Report, res.Reported)
	}
	tasks, _ := ListTasks(other)
	if len(tasks) != 1 {
		t.Fatalf("sender has %+v", tasks)
	}
	got := tasks[0]
	if got.Status != task.Done || got.Summary != "no errors since the deploy" || got.About != tr.String() || got.From != "" || got.Run != nil || len(got.Facts) != 1 {
		t.Errorf("report task = %+v", got)
	}
	if !strings.Contains(got.Title, "Check the logs") {
		t.Errorf("title = %s", got.Title)
	}
}

// A sender on another machine is Voice OS's to reach: the report waits.
func TestCloseTask_RemoteSenderWaits(t *testing.T) {
	main, _ := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "x", From: "vm1:shop/main"})
	res, err := CloseTask(TaskRef{Ref: main, N: tk.N})
	if err != nil || res.Reported != "" || res.Task.Report == nil || !res.Task.Report.Pending {
		t.Errorf("%+v %v", res, err)
	}
}

// Numbers are per workstream and never reused; ids are random.
func TestAddTask_Numbers(t *testing.T) {
	main, other := taskStream(t)
	a := addTask(t, main, "a")
	b := addTask(t, main, "b")
	CloseTask(b)
	c := addTask(t, main, "c")
	o := addTask(t, other, "o")
	if a.N != 1 || b.N != 2 || c.N != 3 || o.N != 1 {
		t.Errorf("numbers %d %d %d %d", a.N, b.N, c.N, o.N)
	}
	if _, err := AddTask(Ref{Workspace: "ws", Worktree: "nope"}, NewTask{Title: "x"}); err == nil {
		t.Error("a task was added to a workstream that does not exist")
	}
}

// Removing a workstream closes its tasks and their copies first; renaming
// one keeps its tasks; a repo with a live copy cannot leave.
func TestTasks_FollowTheirWorkstream(t *testing.T) {
	main, other := taskStream(t)
	tr := addTask(t, other, "x")
	path, _ := TaskWorkdir(tr)

	if err := RemoveRepo(other, "api"); err == nil || !strings.Contains(err.Error(), "scratch copy") {
		t.Errorf("rm repo with a copy: %v", err)
	}
	if cost, _ := WorktreeRemovalCost(other); cost.Tasks != 1 {
		t.Errorf("cost counts %d tasks", cost.Tasks)
	}

	renamed, _, err := RenameWorktree(other, "renamed")
	if err != nil {
		t.Fatal(err)
	}
	if tasks, _ := ListTasks(renamed); len(tasks) != 1 {
		t.Errorf("tasks after rename: %+v", tasks)
	}
	if err := RemoveWorktree("ws", "renamed"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("the removed workstream's copy is still there")
	}
	if _, err := os.Stat(task.Path(renamed.Slug())); !os.IsNotExist(err) {
		t.Error("the removed workstream's task file is still there")
	}
	if out := gitIn(t, WorktreePath(main, "api"), "branch", "--list", "task/*"); out != "" {
		t.Errorf("task branches left: %s", out)
	}
}

// Remade after its copy was dropped, with a repo that fails: the rollback
// takes back only what it made — the branch holding the earlier work stays.
func TestTaskWorkdir_RollbackKeepsEarlierWork(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	path, _ := TaskWorkdir(tr)
	gitIn(t, filepath.Join(path, "api"), "commit", "--allow-empty", "-m", "earlier work")
	if err := DropTaskScratch(tr, path); err != nil {
		t.Fatal(err)
	}
	os.RemoveAll(WorktreePath(main, "web"))
	if _, err := TaskWorkdir(tr); err == nil {
		t.Fatal("the remake should fail on web")
	}
	tk, _ := ShowTask(tr)
	if got := gitIn(t, WorktreePath(main, "api"), "log", "-1", "--format=%s", "task/"+tk.ID); got != "earlier work" {
		t.Errorf("the branch's work: %q", got)
	}
}

// A copy that cannot be removed stays on record and keeps every branch.
func TestCloseTask_FailedDropKeepsEverything(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	TaskWorkdir(tr)
	elsewhere := t.TempDir()
	UpdateTask(tr, func(tk *task.Task) error { tk.Scratch.Path = elsewhere; return nil })
	res, err := CloseTask(tr)
	if err != nil {
		t.Fatal(err)
	}
	if res.Task.Scratch.Path != elsewhere || len(res.Deleted) != 0 || len(res.Kept) != 2 || !strings.Contains(res.Kept[0], "could not be removed") {
		t.Errorf("%+v", res)
	}
	if !branchIn(WorktreePath(main, "api"), "task/"+res.Task.ID) {
		t.Error("a branch went while its copy may still be on it")
	}
}

// A running task's copy is never trashed under it: close and the
// workstream's removal refuse.
func TestRunningTask_RefusesCloseAndRemoval(t *testing.T) {
	main, other := taskStream(t)
	prev := task.Alive
	task.Alive = func(pid int) bool { return pid == 4242 }
	t.Cleanup(func() { task.Alive = prev })
	tr := addTask(t, other, "x")
	UpdateTask(tr, func(tk *task.Task) error { return task.Claim(tk, 4242, "r", false, tk.Created, task.Alive) })

	if _, err := CloseTask(tr); err == nil || !strings.Contains(err.Error(), "running") {
		t.Errorf("close: %v", err)
	}
	if err := RemoveWorktree("ws", "other"); err == nil || !strings.Contains(err.Error(), "running") {
		t.Errorf("rm workstream: %v", err)
	}
	if _, err := os.Stat(WorktreePath(other, "api")); err != nil {
		t.Error("the refused removal took the checkout")
	}
	_ = main
}

// Removing a workstream keeps a task's unmerged branch.
func TestRemoveWorktree_KeepsUnmergedWork(t *testing.T) {
	main, other := taskStream(t)
	tr := addTask(t, other, "x")
	path, _ := TaskWorkdir(tr)
	gitIn(t, filepath.Join(path, "api"), "commit", "--allow-empty", "-m", "work")
	tk, _ := ShowTask(tr)
	if err := RemoveWorktree("ws", "other"); err != nil {
		t.Fatal(err)
	}
	if !branchIn(WorktreePath(main, "api"), "task/"+tk.ID) {
		t.Error("unmerged work was deleted with its workstream")
	}
}

// A branch with work that was never handed is kept on close; the one with
// no work of its own goes.
func TestCloseTask_KeepsUnhandedWork(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	path, _ := TaskWorkdir(tr)
	gitIn(t, filepath.Join(path, "api"), "commit", "--allow-empty", "-m", "one")
	res, _ := CloseTask(tr)
	if !branchIn(WorktreePath(main, "api"), "task/"+res.Task.ID) {
		t.Error("unhanded, unmerged work was deleted")
	}
	if strings.Join(res.Kept, ",") != "api: task/"+res.Task.ID || len(res.Deleted) != 1 || !strings.HasPrefix(res.Deleted[0], "web: ") {
		t.Errorf("kept = %v, deleted = %v", res.Kept, res.Deleted)
	}
}

// A branch with no work of its own goes on close even after the main
// checkout moved to a branch that doesn't hold where the task started.
func TestCloseTask_DeletesEmptyBranchAfterCheckoutMoved(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	if _, err := TaskWorkdir(tr); err != nil {
		t.Fatal(err)
	}
	api := WorktreePath(main, "api")
	gitIn(t, api, "checkout", "-q", "--orphan", "elsewhere")
	gitIn(t, api, "commit", "-q", "--allow-empty", "-m", "unrelated")
	res, err := CloseTask(tr)
	if err != nil {
		t.Fatal(err)
	}
	if branchIn(api, "task/"+res.Task.ID) || len(res.Kept) != 0 || len(res.Deleted) != 2 {
		t.Errorf("kept = %v, deleted = %v", res.Kept, res.Deleted)
	}
}

// Work on a task's branch is kept on close after the main checkout moved
// off where the task started.
func TestCloseTask_KeepsWorkAfterCheckoutMoved(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	path, err := TaskWorkdir(tr)
	if err != nil {
		t.Fatal(err)
	}
	gitIn(t, filepath.Join(path, "api"), "commit", "-q", "--allow-empty", "-m", "work")
	api := WorktreePath(main, "api")
	gitIn(t, api, "checkout", "-q", "--orphan", "elsewhere")
	gitIn(t, api, "commit", "-q", "--allow-empty", "-m", "unrelated")
	res, err := CloseTask(tr)
	if err != nil {
		t.Fatal(err)
	}
	if !branchIn(api, "task/"+res.Task.ID) || strings.Join(res.Kept, ",") != "api: task/"+res.Task.ID {
		t.Errorf("kept = %v, deleted = %v", res.Kept, res.Deleted)
	}
}

// A copy made again onto branches already there (WorktreeRemove, then
// Create) keeps the bases the first recorded: it cannot read them again.
func TestTaskWorkdir_KeepsBasesOnRerun(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "x")
	path, err := TaskWorkdir(tr)
	if err != nil {
		t.Fatal(err)
	}
	first, _ := ShowTask(tr)
	if len(first.Scratch.Bases) != 2 {
		t.Fatalf("bases = %v", first.Scratch.Bases)
	}
	if err := DropTaskScratch(tr, path); err != nil {
		t.Fatal(err)
	}
	if _, err := TaskWorkdir(tr); err != nil {
		t.Fatal(err)
	}
	again, _ := ShowTask(tr)
	if again.Scratch.Bases["api"] != first.Scratch.Bases["api"] || len(again.Scratch.Bases) != 2 {
		t.Errorf("bases = %v, want %v", again.Scratch.Bases, first.Scratch.Bases)
	}
}

// A task whose session Voice OS has open keeps its copy and its name: close,
// rm workstream, rm <project> and rename refuse in the contract's words; a
// dead attached pid counts as detached.
func TestAttachedTask_RefusesCloseRemovalAndRename(t *testing.T) {
	_, other := taskStream(t)
	prev := task.Alive
	task.Alive = func(pid int) bool { return pid == 4242 }
	t.Cleanup(func() { task.Alive = prev })
	tr := addTask(t, other, "x")
	attached := 4242
	UpdateTask(tr, func(tk *task.Task) error { return task.Apply(tk, task.Edit{Attached: &attached}, tk.Created) })

	want := tr.String() + " has a session open in Voice OS — stop it there first"
	if _, err := CloseTask(tr); err == nil || err.Error() != want {
		t.Errorf("close: %v", err)
	}
	if err := RemoveWorktree("ws", "other"); err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("rm workstream: %v", err)
	}
	if err := Remove("ws"); err == nil || !strings.Contains(err.Error(), "session open in Voice OS") {
		t.Errorf("rm project: %v", err)
	}
	if _, _, err := RenameWorktree(other, "renamed"); err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("rename: %v", err)
	}
	task.Alive = func(int) bool { return false }
	if _, err := CloseTask(tr); err != nil {
		t.Errorf("a dead attached pid still refused: %v", err)
	}
}

// A rename never lands on a task file another workstream left at the new
// name — whether or not the renamed one has tasks; a file the rename itself
// moved there (a resumed rename) is its own.
func TestRename_RefusesTaskFileAtTheNewName(t *testing.T) {
	_, other := taskStream(t)
	stale := Ref{Workspace: "ws", Worktree: "renamed"}
	task.Update(stale.Slug(), func(f *task.File) error {
		f.Tasks = append(f.Tasks, task.Task{ID: "abcdef", N: 1, Title: "left behind"})
		return nil
	})
	if _, _, err := RenameWorktree(other, "renamed"); err == nil || !strings.Contains(err.Error(), "already has tasks") {
		t.Errorf("rename with no tasks of its own: %v", err)
	}
	addTask(t, other, "mine")
	if _, _, err := RenameWorktree(other, "renamed"); err == nil || !strings.Contains(err.Error(), "already has tasks") {
		t.Errorf("rename: %v", err)
	}
	if tasks, _ := ListTasks(other); len(tasks) != 1 || tasks[0].Title != "mine" {
		t.Errorf("tasks moved: %+v", tasks)
	}
	// What a rename stopped after the move leaves: its own file, marked.
	os.Remove(task.Path(stale.Slug()))
	if err := task.Move(other.Slug(), stale.Slug()); err != nil {
		t.Fatal(err)
	}
	if err := refuseLeftoverTasks(other, stale); err != nil {
		t.Errorf("a resumed rename refused: %v", err)
	}
}

// A rename carries the reports owed to the workstream: a task elsewhere that
// it opened reports to the new name when it closes.
func TestRename_ReportsFollowTheNewName(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String() + "#1"})
	to, _, err := RenameWorktree(other, "renamed")
	if err != nil {
		t.Fatal(err)
	}
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != to.String()+"#1" {
		t.Fatalf("from = %s", shown.From)
	}
	res, err := CloseTask(TaskRef{Ref: main, N: tk.N})
	if err != nil || res.Reported != to.String() || res.Undelivered != "" {
		t.Errorf("%+v %v", res, err)
	}
}

// A report is left once however often the close's delivery runs, and one
// whose sender is gone is settled, said, never retried.
func TestDeliverReport_OnceAndGoneSender(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	tr := TaskRef{Ref: main, N: tk.N}
	res, err := CloseTask(tr)
	if err != nil || res.Reported != other.String() {
		t.Fatalf("%+v %v", res, err)
	}
	if _, err := deliverReport(tr, res.Task); err != nil {
		t.Fatal(err)
	}
	if tasks, _ := ListTasks(other); len(tasks) != 1 || tasks[0].AboutClosed == nil || !tasks[0].AboutClosed.Equal(*res.Task.Closed) {
		t.Errorf("sender has %+v", tasks)
	}

	gone, _ := AddTask(main, NewTask{Title: "For nobody", From: "ws/gone"})
	res, err = CloseTask(TaskRef{Ref: main, N: gone.N})
	if err != nil || res.Reported != "" || !strings.Contains(res.Undelivered, "ws/gone is gone") || res.Task.Report == nil || res.Task.Report.Pending {
		t.Errorf("gone sender: %+v %v", res, err)
	}
}

// One unreadable task file is an error naming it, never a hang.
func TestFreeTaskID_UnreadableFile(t *testing.T) {
	setupTestConfig(t)
	os.MkdirAll(config.TasksDir(), 0o755)
	bad := task.Path("bad--main")
	os.WriteFile(bad, []byte("{"), 0o644)
	if _, err := freeTaskID(); err == nil || !strings.Contains(err.Error(), bad) {
		t.Errorf("err = %v", err)
	}
}

// A task file that cannot be parsed refuses the rename: it would be left
// under the old name. A finished rename clears the moved mark.
func TestRename_TornTaskFileRefusedAndMarkCleared(t *testing.T) {
	_, other := taskStream(t)
	addTask(t, other, "mine")
	good, _ := os.ReadFile(task.Path(other.Slug()))
	os.WriteFile(task.Path(other.Slug()), []byte("{torn"), 0o644)
	if _, _, err := RenameWorktree(other, "renamed"); err == nil || !strings.Contains(err.Error(), "cannot be read") {
		t.Errorf("rename: %v", err)
	}
	os.WriteFile(task.Path(other.Slug()), good, 0o644)
	to, _, err := RenameWorktree(other, "renamed")
	if err != nil {
		t.Fatal(err)
	}
	if f, _ := task.Load(to.Slug()); f.MovedFrom != "" || len(f.Tasks) != 1 {
		t.Errorf("after the rename: %+v", f)
	}
}

// Other workstreams' refs change only once the record says the new name: a
// rename whose record write fails leaves them naming the old one.
func TestRename_RefsFollowOnlyTheRecord(t *testing.T) {
	main, other := taskStream(t)
	if os.Geteuid() == 0 {
		t.Skip("root writes through a read-only folder")
	}
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	os.Chmod(config.WorkspacesDir, 0o555)
	t.Cleanup(func() { os.Chmod(config.WorkspacesDir, 0o755) })
	if _, _, err := RenameWorktree(other, "renamed"); err == nil {
		t.Fatal("the record write did not fail")
	}
	os.Chmod(config.WorkspacesDir, 0o755)
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != other.String() {
		t.Errorf("from = %s before the record says so", shown.From)
	}
}

// A rename killed after its record was written is finished by housekeeping
// (FinishRenames), never by a read: the refs naming the old name follow,
// the mark goes.
func TestRename_KilledAfterTheRecordIsFinishedBySweep(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	addTask(t, other, "mine")
	to := Ref{Workspace: "ws", Worktree: "renamed"}
	// The steps the rename got through: the move and the record.
	if err := task.Move(other.Slug(), to.Slug()); err != nil {
		t.Fatal(err)
	}
	Update("ws", func(ws *Workspace) error {
		ws.Worktrees[worktreeIndex(ws, "other")].Name = "renamed"
		return nil
	})
	if f, _ := task.Load(to.Slug()); f.MovedFrom == "" {
		t.Fatal("no mark to finish")
	}
	if tasks, err := ListTasks(to); err != nil || len(tasks) != 1 {
		t.Fatalf("%v %v", tasks, err)
	}
	if f, _ := task.Load(to.Slug()); f.MovedFrom == "" {
		t.Error("a read finished the rename")
	}
	FinishRenames()
	if f, _ := task.Load(to.Slug()); f.MovedFrom != "" {
		t.Error("the mark is still there")
	}
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != to.String() {
		t.Errorf("from = %s", shown.From)
	}
}

// A task added under the old name mid-rename is named, with the way out.
func TestRename_TaskAddedMidRenameIsSaid(t *testing.T) {
	_, other := taskStream(t)
	addTask(t, other, "mine")
	to := Ref{Workspace: "ws", Worktree: "renamed"}
	task.Move(other.Slug(), to.Slug())
	addTask(t, other, "new under the old name")
	if err := refuseLeftoverTasks(other, to); err == nil || !strings.Contains(err.Error(), "a task was added under ws/other while its rename to ws/renamed was under way") {
		t.Errorf("%v", err)
	}
}

// A stale mark whose old name is a workstream again: the mark goes, that
// workstream's refs stay its own; the listing read is the file as it is now.
func TestFinishRename_OldNameTakenAgainKeepsItsRefs(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	to := Ref{Workspace: "ws", Worktree: "renamed"}
	addTask(t, other, "mine")
	task.Move(other.Slug(), to.Slug())
	// The record names both: the new name, and the old one made again.
	Update("ws", func(ws *Workspace) error {
		ws.Worktrees = append(ws.Worktrees, Worktree{Name: "renamed"})
		return nil
	})
	FinishRenames()
	if f, _ := task.Load(to.Slug()); f.MovedFrom != "" {
		t.Error("the stale mark stayed")
	}
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != other.String() {
		t.Errorf("the live workstream's ref moved: %s", shown.From)
	}
}

// A refused rename finishes nothing: the earlier rename's refs are left for
// a rename that is allowed, or the housekeeping sweep.
func TestRename_RefusedLeavesAnEarlierMarkAlone(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: "ws/gone"})
	AddTask(other, NewTask{Title: "mine"})
	// other's file was moved here by a rename from ws/gone that stopped
	// after its record.
	task.Update(other.Slug(), func(f *task.File) error { f.MovedFrom = "ws--gone"; return nil })
	if _, _, err := RenameWorktree(other, "other"); err == nil {
		t.Fatal("renaming to its own name passed")
	}
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != "ws/gone" {
		t.Errorf("a refused rename rewrote refs: %s", shown.From)
	}
}

// finishRename rewrites only for an old name that is surely gone: an
// unreadable record decides nothing, and a file not rewritten keeps it
// pending.
func TestFinishRename_OnlyOnAGoneName(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: "zz/a"})
	AddTask(other, NewTask{Title: "mine"})
	os.WriteFile(config.WorkspaceFile("zz"), []byte("{torn"), 0o644)
	task.Update(other.Slug(), func(f *task.File) error { f.MovedFrom = "zz--a"; return nil })
	f, _ := task.Load(other.Slug())
	if err := finishRename(other, f); err == nil || !strings.Contains(err.Error(), config.WorkspaceFile("zz")) {
		t.Errorf("over an unreadable record: %v", err)
	}
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != "zz/a" {
		t.Errorf("rewrote over an unreadable record: %s", shown.From)
	}
	if f, _ := task.Load(other.Slug()); f.MovedFrom != "zz--a" {
		t.Error("the mark went")
	}

	// Gone now: one file that will not take the rewrite keeps the mark for
	// the next try, which finishes it.
	os.Remove(config.WorkspaceFile("zz"))
	prev := renameRefsIn
	renameRefsIn = func(slug dev.Slug, from, to string) error {
		if slug == main.Slug() {
			return errors.New("disk full")
		}
		return prev(slug, from, to)
	}
	if err := finishRename(other, f); err == nil {
		t.Error("a rewrite that failed on a file was reported done")
	}
	if f, _ := task.Load(other.Slug()); f.MovedFrom != "zz--a" {
		t.Error("the mark went with a file not rewritten")
	}
	renameRefsIn = prev
	if err := finishRename(other, f); err != nil {
		t.Errorf("the retry: %v", err)
	}
	if f, _ := task.Load(other.Slug()); f.MovedFrom != "" {
		t.Error("the mark stayed after the retry")
	}
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != other.String() {
		t.Errorf("from = %s", shown.From)
	}
}

// A rename whose ref rewrite failed on one file keeps the moved mark, and
// the next rename of it finishes that first.
func TestRename_FailedRewriteRetriesOnTheNextRename(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	addTask(t, other, "mine")
	prev := renameRefsIn
	renameRefsIn = func(slug dev.Slug, from, to string) error {
		if slug == main.Slug() {
			return errors.New("disk full")
		}
		return prev(slug, from, to)
	}
	to, _, err := RenameWorktree(other, "renamed")
	renameRefsIn = prev
	if err != nil {
		t.Fatal(err)
	}
	if f, _ := task.Load(to.Slug()); f.MovedFrom != other.Slug() {
		t.Fatalf("mark = %q", f.MovedFrom)
	}
	third, _, err := RenameWorktree(to, "third")
	if err != nil {
		t.Fatal(err)
	}
	if shown, _ := ShowTask(TaskRef{Ref: main, N: tk.N}); shown.From != third.String() {
		t.Errorf("from = %s", shown.From)
	}
	if f, _ := task.Load(third.Slug()); f.MovedFrom != "" {
		t.Error("the mark stayed")
	}
}

// A rename refuses while an earlier one of the same workstream cannot
// finish, naming what is pending, and keeps its mark.
func TestRename_RefusedWhileAnEarlierOneIsPending(t *testing.T) {
	_, other := taskStream(t)
	AddTask(other, NewTask{Title: "mine"})
	os.WriteFile(config.WorkspaceFile("zz"), []byte("{torn"), 0o644)
	task.Update(other.Slug(), func(f *task.File) error { f.MovedFrom = "zz--a"; return nil })
	_, _, err := RenameWorktree(other, "renamed")
	if err == nil || !strings.Contains(err.Error(), "an earlier rename of zz/a to ws/other has not finished") || !strings.Contains(err.Error(), config.WorkspaceFile("zz")) {
		t.Errorf("rename: %v", err)
	}
	if f, _ := task.Load(other.Slug()); f.MovedFrom != "zz--a" {
		t.Errorf("mark = %q", f.MovedFrom)
	}
}

// killedAfterSave leaves what a rename of other to ws/renamed killed after
// its record leaves: the file moved and marked, the record written, no refs
// rewritten.
func killedAfterSave(t *testing.T, other Ref) Ref {
	t.Helper()
	to := Ref{Workspace: "ws", Worktree: "renamed"}
	if err := task.Move(other.Slug(), to.Slug()); err != nil {
		t.Fatal(err)
	}
	Update("ws", func(ws *Workspace) error {
		ws.Worktrees[worktreeIndex(ws, other.Worktree)].Name = to.Worktree
		return nil
	})
	return to
}

// A report owed to a workstream whose rename was killed after its record is
// delivered to the new name, not settled as gone, before any sweep.
func TestCloseTask_FinishesAPendingRenameOfTheSender(t *testing.T) {
	main, other := taskStream(t)
	addTask(t, other, "mine")
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	to := killedAfterSave(t, other)
	res, err := CloseTask(TaskRef{Ref: main, N: tk.N})
	if err != nil || res.Reported != to.String() || res.Undelivered != "" || res.Task.Report.Pending {
		t.Errorf("%+v %v", res, err)
	}
	if tasks, _ := ListTasks(to); len(tasks) != 2 {
		t.Errorf("the new name has %d tasks", len(tasks))
	}
}

// The sweep's finishRename waits for the workspace lock a live rename holds.
func TestFinishRenames_WaitsForTheRenameLock(t *testing.T) {
	main, other := taskStream(t)
	addTask(t, other, "mine")
	AddTask(main, NewTask{Title: "Check", From: other.String()})
	to := killedAfterSave(t, other)
	unlock, err := lockWorkspace("ws")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { FinishRenames(); close(done) }()
	select {
	case <-done:
		t.Fatal("the sweep did not wait for the lock")
	case <-time.After(200 * time.Millisecond):
	}
	if f, _ := task.Load(to.Slug()); f.MovedFrom == "" {
		t.Error("finished under a held lock")
	}
	unlock()
	<-done
	if f, _ := task.Load(to.Slug()); f.MovedFrom != "" {
		t.Error("not finished once the lock was free")
	}
}

// A pending rename's refusal names the file that would not take the rewrite;
// another workstream's unreadable task file does not hold it up.
func TestFinishRename_NamesTheFailingFileAndSkipsTornOnes(t *testing.T) {
	main, other := taskStream(t)
	addTask(t, other, "mine")
	AddTask(main, NewTask{Title: "Check", From: other.String()})
	to := killedAfterSave(t, other)
	os.WriteFile(task.Path("zz--x"), []byte("{torn"), 0o644)
	prev := renameRefsIn
	renameRefsIn = func(slug dev.Slug, from, to string) error {
		if slug == main.Slug() {
			return errors.New("disk full")
		}
		return prev(slug, from, to)
	}
	// What the next rename of it reports in its refusal.
	err := finishRenameLocked(to)
	renameRefsIn = prev
	if err == nil || !strings.Contains(err.Error(), task.Path(main.Slug())) || strings.Contains(err.Error(), "zz--x") {
		t.Errorf("refusal: %v", err)
	}
	if err := finishRenameLocked(to); err != nil {
		t.Errorf("a torn file of another workstream held it up: %v", err)
	}
	if f, _ := task.Load(to.Slug()); f.MovedFrom != "" {
		t.Error("the mark stayed")
	}
}

// A rename that finished entirely between the close's first read and its
// retry left no mark: the report still goes to the name on record now.
func TestRetryAfterRename_ARenameThatFinishedMeanwhile(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	tr := TaskRef{Ref: main, N: tk.N}
	UpdateTask(tr, func(t *task.Task) error { return task.Close(t, t.Created) })
	stale, _ := ShowTask(tr)
	to, _, err := RenameWorktree(other, "renamed")
	if err != nil {
		t.Fatal(err)
	}
	got, err := retryAfterRename(tr, stale, errSenderGone)
	if err != nil || got != to.String() {
		t.Errorf("%q %v", got, err)
	}
}

// A task reopened while its close was delivering owes nothing any more: the
// close returns quietly — no "gone" line, nothing marked — and no panic.
func TestCloseTask_ReopenedMeanwhile(t *testing.T) {
	main, _ := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: "ws/gone"})
	tr := TaskRef{Ref: main, N: tk.N}
	prev := showTask
	showTask = func(tr TaskRef) (task.Task, error) {
		got, err := prev(tr)
		got.Report, got.Closed = nil, nil
		return got, err
	}
	t.Cleanup(func() { showTask = prev })
	res, err := CloseTask(tr)
	if err != nil || res.Undelivered != "" || res.Reported != "" {
		t.Errorf("%+v %v", res, err)
	}
	if shown, _ := prev(tr); shown.Report == nil || !shown.Report.Pending {
		t.Errorf("marked reported: %+v", shown.Report)
	}
}

// A close settles only its own report: one closed again since is another's.
func TestSameClose(t *testing.T) {
	at := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	later := at.Add(time.Minute)
	if !sameClose(task.Task{Closed: &at}, at) || sameClose(task.Task{Closed: &later}, at) || sameClose(task.Task{}, at) {
		t.Error("sameClose")
	}
}

// A task reopened before its close delivers leaves nothing in the sender's
// workstream.
func TestCloseTask_ReopenedBeforeDeliveryDeliversNothing(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	tr := TaskRef{Ref: main, N: tk.N}
	prev := showTask
	showTask = func(tr TaskRef) (task.Task, error) {
		got, err := prev(tr)
		got.Closed = nil
		return got, err
	}
	t.Cleanup(func() { showTask = prev })
	res, err := CloseTask(tr)
	if err != nil || res.Reported != "" {
		t.Errorf("%+v %v", res, err)
	}
	if tasks, _ := ListTasks(other); len(tasks) != 0 {
		t.Errorf("the sender got %+v", tasks)
	}
}

// A close whose settle did not apply — the task reopened right after the
// report went — still says where the report went: it is there.
func TestCloseTask_SaysWhereTheReportWentWhateverTheSettle(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	tr := TaskRef{Ref: main, N: tk.N}
	prev := deliver
	deliver = func(tr TaskRef, t task.Task) (string, error) {
		to, err := prev(tr, t)
		UpdateTask(tr, func(t *task.Task) error { return task.Reopen(t, time.Now()) })
		return to, err
	}
	t.Cleanup(func() { deliver = prev })
	res, err := CloseTask(tr)
	if err != nil || res.Reported != other.String() || res.Undelivered != "" {
		t.Errorf("%+v %v", res, err)
	}
}

// A settle whose write fails after the report went still says where.
func TestCloseTask_SettleWriteFailsStillSaysWhere(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	tr := TaskRef{Ref: main, N: tk.N}
	prev := deliver
	deliver = func(tr TaskRef, t task.Task) (string, error) {
		to, err := prev(tr, t)
		os.WriteFile(task.Path(main.Slug()), []byte("{torn"), 0o644)
		return to, err
	}
	t.Cleanup(func() { deliver = prev })
	res, err := CloseTask(tr)
	if err != nil || res.Reported != other.String() {
		t.Errorf("%+v %v", res, err)
	}
}

// A reopen after the close's own check, before the report is written, is
// seen under the sender's lock: no report is left.
func TestCloseTask_ReopenAfterThePreCheckLeavesNoReport(t *testing.T) {
	main, other := taskStream(t)
	tk, _ := AddTask(main, NewTask{Title: "Check", From: other.String()})
	tr := TaskRef{Ref: main, N: tk.N}
	prev := deliver
	deliver = func(tr TaskRef, t task.Task) (string, error) {
		UpdateTask(tr, func(t *task.Task) error { return task.Reopen(t, time.Now()) })
		return prev(tr, t)
	}
	t.Cleanup(func() { deliver = prev })
	res, err := CloseTask(tr)
	if err != nil || res.Reported != "" {
		t.Errorf("%+v %v", res, err)
	}
	if tasks, _ := ListTasks(other); len(tasks) != 0 {
		t.Errorf("a report was left: %+v", tasks)
	}
}

// Only the renamed workstream's own file, or a write to one that names it,
// keeps a rename pending; another workstream's file not read is skipped.
func TestRenameTaskRefsFailed_WhatKeepsItPending(t *testing.T) {
	main, other := taskStream(t)
	addTask(t, main, "a")
	addTask(t, other, "b")
	to := Ref{Workspace: "ws", Worktree: "renamed"}
	prev := renameRefsIn
	t.Cleanup(func() { renameRefsIn = prev })
	fail := map[dev.Slug]error{}
	renameRefsIn = func(slug dev.Slug, from, to string) error { return fail[slug] }
	notRead := fmt.Errorf("%w: permission denied", task.ErrNotRead)
	for _, tt := range []struct {
		name string
		fail map[dev.Slug]error
		want int
	}{
		{"another's file not read", map[dev.Slug]error{main.Slug(): notRead}, 0},
		{"its own file not read", map[dev.Slug]error{other.Slug(): notRead}, 1},
		{"a write to another's file fails", map[dev.Slug]error{main.Slug(): errors.New("disk full")}, 1},
		{"another's file will not parse", map[dev.Slug]error{main.Slug(): task.ErrUnreadable}, 0},
	} {
		fail = tt.fail
		if got := renameTaskRefsFailed(other, to); len(got) != tt.want {
			t.Errorf("%s: %v", tt.name, got)
		}
	}
}

// A task added to start from the main session's conversation keeps that on its record.
func TestAddTask_KeepsForkMain(t *testing.T) {
	main, _ := taskStream(t)
	tr, err := AddTask(main, NewTask{Title: "forked", ForkMain: true})
	if err != nil {
		t.Fatal(err)
	}
	f, _ := task.Load(main.Slug())
	got, _ := f.Find(tr.N)
	if !got.ForkMain {
		t.Error("fork_main not kept on the record")
	}
}
