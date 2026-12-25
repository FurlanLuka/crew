package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/voice"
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

// A task's own session cannot raise its limits, lower its spend, fake a
// report or claim the open session; outside a task every flag passes.
func TestTaskSetRefusal(t *testing.T) {
	for _, tt := range []struct {
		flags  map[string][]string
		inTask bool
		refuse bool
	}{
		{map[string][]string{"budget": {"5"}}, true, true},
		{map[string][]string{"rounds": {"3"}}, true, true},
		{map[string][]string{"spent-run": {"1"}}, true, true},
		{map[string][]string{"about": {"vm1:a/b#1"}}, true, true},
		{map[string][]string{"reported": {"true"}}, true, true},
		{map[string][]string{"attached": {"42"}}, true, true},
		{map[string][]string{"detached": {"true"}}, true, true},
		{map[string][]string{"session": {"abc"}}, true, true},
		{map[string][]string{"summary": {"x"}, "status": {"done"}, "fact": {"PR=#4"}}, true, false},
		{map[string][]string{"budget": {"5"}, "rounds": {"3"}, "reported": {"true"}, "attached": {"4"}}, false, false},
	} {
		err := taskSetRefusal(tt.flags, tt.inTask)
		if (err != nil) != tt.refuse {
			t.Errorf("%v in task %v: %v", tt.flags, tt.inTask, err)
		}
	}
	for _, tt := range []struct {
		sub    string
		inTask bool
		refuse bool
	}{{"start", true, true}, {"stop", true, true}, {"set", true, false}, {"start", false, false}, {"stop", false, false}} {
		if err := taskCommandRefusal(tt.sub, tt.inTask); (err != nil) != tt.refuse {
			t.Errorf("%s in task %v: %v", tt.sub, tt.inTask, err)
		}
	}
	var budget float64
	var rounds int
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

// A handed task's row carries crew's hand-over text, so the server can deliver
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
	pos, flags = taskArgs([]string{"store/main", "--body=x", "--", "--not a flag"})
	if strings.Join(pos, ",") != "store/main,--not a flag" || len(flags) != 1 {
		t.Errorf("after --: %v %v", pos, flags)
	}
}

// A report the server delivers from another machine is one done task however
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

// Only the server delivers reports: a task's own session cannot fake one.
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

// taskWorkstream makes store/main with one repo for the CLI tests.
func taskWorkstream(t *testing.T) workspace.Ref {
	t.Helper()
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
	return ref
}

func withJSON(t *testing.T) {
	prev := jsonOutput
	jsonOutput = true
	t.Cleanup(func() { jsonOutput = prev })
}

// A stop for a run that is no longer the claim leaves the newer run alone,
// and says so; the matching run's stop releases it.
func TestTaskStop_ByRun(t *testing.T) {
	ref := taskWorkstream(t)
	withJSON(t)
	added, _ := workspace.AddTask(ref, workspace.NewTask{Title: "Fix"})
	name := fmt.Sprintf("%s#%d", ref, added.N)
	runCLI(t, []string{"task", "start", name, fmt.Sprintf("--owner=%d", os.Getpid())}, cmdTask)
	claimed, _ := workspace.ShowTask(workspace.TaskRef{Ref: ref, N: added.N})
	if claimed.Run == nil {
		t.Fatal("not claimed")
	}
	out, _ := runCLI(t, []string{"task", "stop", name, "--idle", "--run=older"}, cmdTask)
	var got struct {
		Released bool      `json:"released"`
		Run      *task.Run `json:"run"`
	}
	json.Unmarshal([]byte(out), &got)
	if got.Released || got.Run == nil || got.Run.ID != claimed.Run.ID {
		t.Errorf("a stale stop: %s", out)
	}
	out, _ = runCLI(t, []string{"task", "stop", name, "--idle", "--run=" + claimed.Run.ID}, cmdTask)
	got = struct {
		Released bool      `json:"released"`
		Run      *task.Run `json:"run"`
	}{}
	json.Unmarshal([]byte(out), &got)
	if !got.Released || got.Run != nil {
		t.Errorf("the run's own stop: %s", out)
	}
	// A resume claims again without a round.
	runCLI(t, []string{"task", "start", name, fmt.Sprintf("--owner=%d", os.Getpid()), "--resume"}, cmdTask)
	if again, _ := workspace.ShowTask(workspace.TaskRef{Ref: ref, N: added.N}); again.Rounds.Count != 1 || again.Run == nil {
		t.Errorf("after a resume: %+v %+v", again.Rounds, again.Run)
	}
}

// crew task ls over every workstream skips a task file it cannot read.
func TestTaskLs_SkipsAnUnreadableFile(t *testing.T) {
	ref := taskWorkstream(t)
	withJSON(t)
	workspace.AddTask(ref, workspace.NewTask{Title: "Fix"})
	os.WriteFile(task.Path("other--main"), []byte("{not json"), 0o644)
	out, _ := runCLI(t, []string{"task", "ls"}, cmdTask)
	var rows []taskOut
	if err := json.Unmarshal([]byte(out), &rows); err != nil || len(rows) != 1 || rows[0].Title != "Fix" {
		t.Errorf("ls: %s %v", out, err)
	}
}

// Text over the shared limits is refused at add, before anything is saved.
func TestTaskAdd_RefusesOverLimit(t *testing.T) {
	ref := taskWorkstream(t)
	if _, err := workspace.AddTask(ref, workspace.NewTask{Title: strings.Repeat("x", task.Limits.Title+1)}); err == nil {
		t.Error("a long title was added")
	}
	if _, err := workspace.AddTask(ref, workspace.NewTask{Title: "a\nb"}); err == nil {
		t.Error("a two-line title was added")
	}
	if tasks, _ := workspace.ListTasks(ref); len(tasks) != 0 {
		t.Errorf("%d tasks", len(tasks))
	}
}

// A folder workstream's --json is the document alone on stdout.
func TestAddWorkstream_FolderJSONStdoutIsJSON(t *testing.T) {
	cliConfig(t)
	withJSON(t)
	dir := t.TempDir()
	out, narration := runCLI(t, []string{"add", "workstream", "notes/main", "--dir=" + dir}, cmdAddWorkstream)
	var got map[string]string
	if err := json.Unmarshal([]byte(out), &got); err != nil || got["ref"] != "notes/main" {
		t.Errorf("stdout %q: %v", out, err)
	}
	if !strings.Contains(narration, "Created notes/main") {
		t.Errorf("narration %q", narration)
	}
}

// crew rm project <name> on a name that is a project is refused, naming the
// repo too only when there is one; a repo alone passes. A flat pre-2.0
// project (no workstreams) counts.
func TestRmProjectAmbiguity(t *testing.T) {
	ref := taskWorkstream(t)
	if err := rmProjectAmbiguity("api"); err != nil {
		t.Errorf("a repo alone: %v", err)
	}
	err := rmProjectAmbiguity(ref.Workspace)
	if err == nil || !strings.Contains(err.Error(), "is a project, not a repo") || strings.Contains(err.Error(), "rm repo") {
		t.Errorf("project only: %v", err)
	}
	project.Add(project.Project{Name: "store", Path: t.TempDir()})
	err = rmProjectAmbiguity(ref.Workspace)
	if err == nil || !strings.Contains(err.Error(), "crew rm store removes the project") || !strings.Contains(err.Error(), "crew rm repo store removes the repo") {
		t.Errorf("both: %v", err)
	}
	os.WriteFile(config.WorkspaceFile("flat"), []byte(`{"name":"flat","projects":[{"name":"api"}]}`), 0o644)
	if err := rmProjectAmbiguity("flat"); err == nil {
		t.Error("a flat project passed")
	}
}

// Bare crew rm <project> --dry-run removes nothing and lists every
// checkout; without it the project goes, said in 8.0 words.
func TestRmBareProject_DryRunThenRemoved(t *testing.T) {
	ref := taskWorkstream(t)
	withJSON(t)
	out, _ := runCLI(t, []string{"rm", ref.Workspace, "--dry-run"}, cmdRm)
	var cost workspace.RemovalCost
	if err := json.Unmarshal([]byte(out), &cost); err != nil || len(cost.Checkouts) != 1 || !cost.Last {
		t.Errorf("dry run: %s %v", out, err)
	}
	if !workspace.Exists(ref.Workspace) {
		t.Fatal("the dry run removed the project")
	}
	jsonOutput = false
	out, _ = runCLI(t, []string{"rm", ref.Workspace}, cmdRm)
	if out != "Removed project: store\n" || workspace.Exists(ref.Workspace) {
		t.Errorf("rm: %q", out)
	}
}

// A plain session's row carries its given name before its folder.
func TestWorkstreamLine(t *testing.T) {
	chat := workstreamOut{Ref: "chat/3fa9c1", Title: "research", Path: "/Users/dev", Repos: []memberOut{}}
	if got := workstreamLine(chat); got != "chat/3fa9c1\tresearch · folder /Users/dev\tstopped" {
		t.Errorf("chat: %q", got)
	}
	ws := workstreamOut{Ref: "store/main", Repos: []memberOut{{Name: "api", Mode: "worktree"}, {Name: "infra", Mode: workspace.ModeDirect}}, DevRunning: true}
	if got := workstreamLine(ws); got != "store/main\tapi, infra (direct)\t"+runningWord(true) {
		t.Errorf("repos: %q", got)
	}
}

// crew task ls <project> lists every workstream of it, skipping a file it
// cannot read.
func TestTaskLs_ProjectSkipsAnUnreadableFile(t *testing.T) {
	ref := taskWorkstream(t)
	withJSON(t)
	workspace.AddTask(ref, workspace.NewTask{Title: "Fix"})
	second := workspace.Ref{Workspace: ref.Workspace, Worktree: "two"}
	if err := workspace.AddWorkstream(second, workspace.WorkstreamSpec{Dir: t.TempDir()}, workspace.CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(task.Path(second.Slug()), []byte("{not json"), 0o644)
	out, _ := runCLI(t, []string{"task", "ls", ref.Workspace}, cmdTask)
	var rows []taskOut
	if err := json.Unmarshal([]byte(out), &rows); err != nil || len(rows) != 1 || rows[0].Title != "Fix" {
		t.Errorf("ls: %s %v", out, err)
	}
}

// The other-machines warning shows on a main with machines listed and on a
// remote a main drives; alone, a rename says nothing of them.
func TestRename_NamesReportsOwedOnOtherMachines(t *testing.T) {
	ref := taskWorkstream(t)
	withJSON(t)
	prev := remoteRunning
	remote := false
	remoteRunning = func() bool { return remote }
	t.Cleanup(func() { remoteRunning = prev })
	warned := func(args []string) []string {
		out, _ := runCLI(t, args, cmdRename)
		var doc renameOut
		json.Unmarshal([]byte(out), &doc)
		return doc.Warnings
	}
	if w := warned([]string{"rename", "workstream", ref.String(), "two"}); len(w) != 0 {
		t.Errorf("alone: %v", w)
	}
	remote = true
	if w := warned([]string{"rename", "workstream", "store/two", "three"}); len(w) != 1 || !strings.Contains(w[0], "other machines") {
		t.Errorf("a driven remote: %v", w)
	}
	remote = false
	os.MkdirAll(filepath.Dir(voice.MachinesFile()), 0o755)
	os.WriteFile(voice.MachinesFile(), []byte(`[{"id":"vm1","host":"dev@vm","name":"Build box"}]`), 0o644)
	if w := warned([]string{"rename", "workstream", "store/three", "four"}); len(w) != 1 {
		t.Errorf("a main with machines: %v", w)
	}
}

// crew task ls <project>: a project that is not there, and one whose record
// cannot be read, are told apart.
func TestTaskLsRefs(t *testing.T) {
	ref := taskWorkstream(t)
	if refs, err := taskLsRefs(ref.Workspace); err != nil || len(refs) != 1 || refs[0] != ref {
		t.Errorf("%v %v", refs, err)
	}
	if _, err := taskLsRefs("nowhere"); err == nil || err.Error() != "no project 'nowhere'" {
		t.Errorf("missing: %v", err)
	}
	os.WriteFile(config.WorkspaceFile("torn"), []byte("{"), 0o644)
	if _, err := taskLsRefs("torn"); err == nil || strings.Contains(err.Error(), "no project") || !strings.Contains(err.Error(), config.WorkspaceFile("torn")) {
		t.Errorf("torn: %v", err)
	}
}

// A remote with its daemon stopped still warns (its folder is a lasting
// sign), and a machine list that cannot be read warns.
func TestRemoteReportsOwed_LastingSigns(t *testing.T) {
	cliConfig(t)
	prev := remoteRunning
	remoteRunning = func() bool { return false }
	t.Cleanup(func() { remoteRunning = prev })
	if remoteReportsOwed() {
		t.Error("nothing here and it warned")
	}
	os.MkdirAll(voice.RemoteDir(), 0o755)
	if !remoteReportsOwed() {
		t.Error("a remote with its daemon stopped did not warn")
	}
	os.RemoveAll(voice.RemoteDir())
	os.WriteFile(voice.MachinesFile(), []byte("{torn"), 0o644)
	if !remoteReportsOwed() {
		t.Error("an unreadable machine list did not warn")
	}
}

// --fork-main is a bare flag a task carries to its first run; a report never runs.
func TestReadForkMain(t *testing.T) {
	cases := []struct {
		name     string
		args     []string
		isReport bool
		want     bool
		err      string
	}{
		{"absent", []string{"ws/main", "t"}, false, false, ""},
		{"set", []string{"ws/main", "t", "--fork-main"}, false, true, ""},
		{"a value", []string{"ws/main", "t", "--fork-main=no"}, false, false, "takes no value"},
		{"on a report", []string{"ws/main", "t", "--fork-main"}, true, false, "a report never runs"},
	}
	for _, c := range cases {
		_, flags := taskArgs(c.args)
		got, err := readForkMain(flags, c.isReport)
		if got != c.want || (c.err == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), c.err)) {
			t.Errorf("%s: %v %v", c.name, got, err)
		}
	}
}
