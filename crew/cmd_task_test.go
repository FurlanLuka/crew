package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// taskFixture is the hook contract both sides read.
type taskFixture struct {
	Env         string              `json:"env"`
	Commands    map[string][]string `json:"commands"`
	CreateInput map[string]any      `json:"create_input"`
	RemoveInput map[string]any      `json:"remove_input"`
}

func readTaskFixture(t *testing.T) taskFixture {
	t.Helper()
	data, err := os.ReadFile("../voiceos/test/fixtures/shared/task-hook.json")
	if err != nil {
		t.Fatal(err)
	}
	var f taskFixture
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

// withStdin feeds v as JSON on stdin for the length of the test.
func withStdin(t *testing.T, v any) {
	t.Helper()
	data, _ := json.Marshal(v)
	r, w, _ := os.Pipe()
	w.Write(data)
	w.Close()
	prev := os.Stdin
	os.Stdin = r
	t.Cleanup(func() { os.Stdin = prev })
}

// The hook contract end to end: create prints the copy's folder alone on
// stdout, remove takes it away — the task is CREW_TASK's whatever name Claude
// chose.
func TestTaskWorktreeHook_Contract(t *testing.T) {
	tmp := cliConfig(t)
	repo := filepath.Join(tmp, "repos", "api")
	os.MkdirAll(repo, 0o755)
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "init")
	project.Add(project.Project{Name: "api", Path: repo})
	prevSpawn := workspace.SpawnRunner
	workspace.SpawnRunner = func(ref workspace.Ref, job workspace.ProjectJob) error { return workspace.RunProjectSetup(ref, job) }
	t.Cleanup(func() { workspace.SpawnRunner = prevSpawn })
	ref := workspace.Ref{Workspace: "store", Worktree: "main"}
	if err := workspace.AddWorkstream(ref, workspace.WorkstreamSpec{Repos: []workspace.ProjectSpec{{Name: "api"}}}, workspace.CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	tk, _ := workspace.AddTask(ref, workspace.NewTask{Title: "x"})

	f := readTaskFixture(t)
	if f.Env != "CREW_TASK" {
		t.Fatalf("env = %s", f.Env)
	}
	t.Setenv(f.Env, ref.String()+"#1")

	withStdin(t, f.CreateInput)
	out, _ := runCLI(t, f.Commands["WorktreeCreate"], cmdTask)
	path := strings.TrimSuffix(out, "\n")
	if path != task.ScratchPath(tk.ID) || strings.Contains(path, "\n") {
		t.Fatalf("create printed %q", out)
	}
	if _, err := os.Stat(filepath.Join(path, "api", ".git")); err != nil {
		t.Fatal(err)
	}

	in := f.RemoveInput
	in["worktree_path"] = path
	withStdin(t, in)
	if out, _ := runCLI(t, f.Commands["WorktreeRemove"], cmdTask); out != "" {
		t.Errorf("remove printed %q", out)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("the copy is still there")
	}
}

// A task's own session cannot raise its limits or lower its spend.
func TestTaskLimits_RefusedUnderCrewTask(t *testing.T) {
	t.Setenv("CREW_TASK", "store/main#1")
	var budget float64
	var rounds int
	for _, flags := range []map[string][]string{{"budget": {"5"}}, {"rounds": {"3"}}} {
		if err := readLimits(flags, &budget, &rounds); err == nil {
			t.Errorf("%v accepted under CREW_TASK", flags)
		}
	}
	t.Setenv("CREW_TASK", "")
	if err := readLimits(map[string][]string{"budget": {"$5"}, "rounds": {"3"}}, &budget, &rounds); err != nil || budget != 5 || rounds != 3 {
		t.Errorf("%v %v %v", budget, rounds, err)
	}
}

func TestDefaultFrom(t *testing.T) {
	target := workspace.Ref{Workspace: "store", Worktree: "main"}
	local := func(s string) bool { return !strings.HasPrefix(s, "gone/") }
	for _, tt := range []struct{ task, ref, want string }{
		{"", "", ""},
		{"", "store/main", ""},
		{"", "store/search", "store/search"},
		{"store/main#2", "store/main", "store/main#2"},
		{"", "gone/main", ""},
		{"gone/main#1", "store/search", "store/search"},
	} {
		t.Setenv("CREW_TASK", tt.task)
		t.Setenv("CREW_REF", tt.ref)
		if got := defaultFrom(target, local); got != tt.want {
			t.Errorf("%+v: %q", tt, got)
		}
	}
}

func TestTaskRow(t *testing.T) {
	row := taskRow(taskOut{Ref: "store/main#3", Task: task.Task{N: 3, Title: "Fix the cart", Status: task.NeedsYou}})
	if row != "store/main#3\tneeds_you\tFix the cart\t-" {
		t.Errorf("row = %q", row)
	}
}

// A handed task's row carries crew's hand-over text, so Voice OS can deliver
// a hand made from the CLI; an unhanded one carries none.
func TestOutTask_HandText(t *testing.T) {
	ref := workspace.Ref{Workspace: "store", Worktree: "main"}
	now := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	handed := task.Task{N: 3, Title: "Fix the cart", Status: task.Done, Handed: &now}
	if got := outTask(ref, handed).HandText; got != task.HandOver("store/main", handed) || got == "" {
		t.Errorf("hand text = %q", got)
	}
	data, _ := json.Marshal(outTask(ref, task.Task{N: 4, Title: "x"}))
	if strings.Contains(string(data), "hand_text") {
		t.Errorf("unhanded row: %s", data)
	}
}

func TestTaskArgs(t *testing.T) {
	pos, flags := taskArgs([]string{"store/main#1", "--fact=PR=#4", "--fact=CI=green", "--replace-facts", "--summary=a b"})
	if strings.Join(pos, ",") != "store/main#1" || len(flags["fact"]) != 2 || flags["fact"][0] != "PR=#4" || flags["replace-facts"][0] != "true" || flags["summary"][0] != "a b" {
		t.Errorf("%v %v", pos, flags)
	}
	if err := checkFlags(flags, "fact", "summary"); err == nil {
		t.Error("an unknown flag passed")
	}
}

// A report Voice OS delivers from another machine is one done task however
// often the delivery is retried, and --reported is the one change a closed
// task takes.
func TestTaskReport_DeliveredOnceAndMarked(t *testing.T) {
	tmp := cliConfig(t)
	repo := filepath.Join(tmp, "repos", "api")
	os.MkdirAll(repo, 0o755)
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "init")
	project.Add(project.Project{Name: "api", Path: repo})
	prevSpawn := workspace.SpawnRunner
	workspace.SpawnRunner = func(ref workspace.Ref, job workspace.ProjectJob) error { return workspace.RunProjectSetup(ref, job) }
	t.Cleanup(func() { workspace.SpawnRunner = prevSpawn })
	ref := workspace.Ref{Workspace: "store", Worktree: "main"}
	if err := workspace.AddWorkstream(ref, workspace.WorkstreamSpec{Repos: []workspace.ProjectSpec{{Name: "api"}}}, workspace.CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CREW_TASK", "")
	t.Setenv("CREW_REF", "")

	add := []string{"task", "add", "store/main", "vm1:search/main#4: Check the logs", "--about=vm1:search/main#4",
		"--about-closed=2026-10-02T11:30:00Z", "--summary=no errors", "--fact=PR=#9", "--done"}
	runCLI(t, add, cmdTask)
	runCLI(t, add, cmdTask)
	tasks, _ := workspace.ListTasks(ref)
	if len(tasks) != 1 {
		t.Fatalf("%d tasks after a retried delivery", len(tasks))
	}
	got := tasks[0]
	if !got.IsClosed() || got.Status != task.Done || got.Summary != "no errors" || len(got.Facts) != 1 || got.About != "vm1:search/main#4" || got.From != "" {
		t.Errorf("report = %+v", got)
	}

	// Another closing of the same task is another report.
	runCLI(t, append(add[:5:5], "--about-closed=2026-10-03T08:00:00Z", "--done"), cmdTask)
	if tasks, _ = workspace.ListTasks(ref); len(tasks) != 2 {
		t.Fatalf("%d tasks after a second closing", len(tasks))
	}

	owed, _ := workspace.AddTask(ref, workspace.NewTask{Title: "for vm1", From: "vm1:search/main"})
	if _, err := workspace.CloseTask(workspace.TaskRef{Ref: ref, N: owed.N}); err != nil {
		t.Fatal(err)
	}
	runCLI(t, []string{"task", "set", fmt.Sprintf("store/main#%d", owed.N), "--reported"}, cmdTask)
	shown, _ := workspace.ShowTask(workspace.TaskRef{Ref: ref, N: owed.N})
	if shown.Report == nil || shown.Report.Pending || !shown.IsClosed() {
		t.Errorf("after --reported: %+v", shown.Report)
	}
}

// Only Voice OS delivers reports: a task's own session cannot fake one.
func TestReadReport(t *testing.T) {
	t.Setenv("CREW_TASK", "")
	for _, flags := range []map[string][]string{
		{"done": {"true"}},
		{"about": {"vm1:a/b#1"}, "about-closed": {"2026-10-02T11:30:00Z"}},
		{"about": {"vm1:a/b"}, "about-closed": {"2026-10-02T11:30:00Z"}, "done": {"true"}},
		{"about": {"vm1:a/b#1"}, "done": {"true"}},
		{"about": {"vm1:a/b#1"}, "about-closed": {"yesterday"}, "done": {"true"}},
	} {
		if err := readReport(flags, &workspace.NewTask{}); err == nil {
			t.Errorf("%v accepted", flags)
		}
	}
	ok := map[string][]string{"about": {"vm1:a/b#1"}, "about-closed": {"2026-10-02T11:30:00Z"}, "done": {"true"}}
	if err := readReport(ok, &workspace.NewTask{}); err != nil {
		t.Error(err)
	}
	t.Setenv("CREW_TASK", "a/b#2")
	if err := readReport(ok, &workspace.NewTask{}); err == nil {
		t.Error("a report accepted under CREW_TASK")
	}
}

// --like with repo names is refused by the parser, before anything prints.
func TestParseAddWorkstreamArgs_LikeWithRepos(t *testing.T) {
	if _, err := parseAddWorkstreamArgs([]string{"store/two", "store-api", "--like=store/main"}); err == nil || !strings.Contains(err.Error(), "leave out the repo names") {
		t.Errorf("err = %v", err)
	}
	if _, err := parseAddWorkstreamArgs([]string{"store/two", "--like=store/main"}); err != nil {
		t.Errorf("like alone: %v", err)
	}
}
