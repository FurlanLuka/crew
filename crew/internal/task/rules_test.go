package task

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
)

var now = time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)

func alive(pids ...int) func(int) bool {
	return func(p int) bool {
		for _, q := range pids {
			if p == q {
				return true
			}
		}
		return false
	}
}

func closed() Task { t := Task{N: 1, Status: Done}; t.Closed = &now; return t }

func TestSetStatus_ClosedOnlyReopens(t *testing.T) {
	tk := closed()
	if err := SetStatus(&tk, Working, now); err != ErrClosed {
		t.Errorf("err = %v", err)
	}
	tk.Handed = &now
	if err := Reopen(&tk, now); err != nil || tk.Status != NotStarted || tk.IsClosed() || tk.Handed != nil {
		t.Errorf("reopen: %+v %v", tk, err)
	}
}

func TestClaim(t *testing.T) {
	for _, tt := range []struct {
		name    string
		task    Task
		owner   int
		live    []int
		wantErr string
		want    Status
	}{
		{"a fresh task", Task{N: 1}, 10, nil, "", Working},
		{"closed", closed(), 10, nil, "closed", Done},
		{"another live run holds it", Task{N: 2, Run: &Run{Owner: 20}}, 10, []int{20}, "already running", ""},
		{"a dead run's claim is taken", Task{N: 3, Run: &Run{Owner: 20}}, 10, nil, "", Working},
		{"the same owner again", Task{N: 4, Run: &Run{Owner: 10}}, 10, []int{10}, "", Working},
		{"budget spent", Task{N: 5, Budget: Budget{Limit: 2, Spent: 1.5, Run: 0.6}}, 10, nil, "budget is spent", NeedsYou},
		{"rounds used", Task{N: 6, Rounds: Rounds{Limit: 2, Count: 2}}, 10, nil, "2 rounds", NeedsYou},
		{"budget exactly spent", Task{N: 7, Budget: Budget{Limit: 2, Spent: 2}}, 10, nil, "budget is spent", NeedsYou},
		{"just under budget", Task{N: 8, Budget: Budget{Limit: 2, Spent: 1.99}}, 10, nil, "", Working},
	} {
		tk := tt.task
		err := Claim(&tk, tt.owner, "r1", false, now, alive(tt.live...))
		if tt.wantErr == "" && err != nil || tt.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tt.wantErr)) {
			t.Errorf("%s: err = %v", tt.name, err)
		}
		if tt.want != "" && tk.Status != tt.want {
			t.Errorf("%s: status = %s, want %s", tt.name, tk.Status, tt.want)
		}
		if tt.wantErr == "" && (tk.Run == nil || tk.Run.Owner != tt.owner || tk.Rounds.Count != tt.task.Rounds.Count+1) {
			t.Errorf("%s: claim = %+v rounds %d", tt.name, tk.Run, tk.Rounds.Count)
		}
	}
}

// A resume — the next words after an idle release — never counts a round,
// so the last round's conversation goes on; the budget still stops it.
func TestClaim_ResumeCountsNoRound(t *testing.T) {
	tk := Task{N: 1, Rounds: Rounds{Limit: 1}}
	if err := Claim(&tk, 10, "a", false, now, alive()); err != nil || tk.Rounds.Count != 1 {
		t.Fatalf("fresh: %v %+v", err, tk.Rounds)
	}
	Idle(&tk, now)
	if err := Claim(&tk, 10, "b", true, now, alive()); err != nil || tk.Rounds.Count != 1 || tk.Run == nil {
		t.Errorf("resume: %v %+v", err, tk.Rounds)
	}
	Idle(&tk, now)
	if err := Claim(&tk, 10, "c", false, now, alive()); err == nil {
		t.Error("a second fresh start past the limit started")
	}
	tk = Task{N: 2, Budget: Budget{Limit: 1, Spent: 1}}
	if err := Claim(&tk, 10, "d", true, now, alive()); err == nil {
		t.Error("a resume over budget started")
	}
}

// Spend adds up across runs, and a run's last saved figure counts even when
// it never released (a crash).
func TestBudget_AddsUpAcrossRuns(t *testing.T) {
	tk := Task{N: 1, Budget: Budget{Limit: 3}}
	Claim(&tk, 10, "a", false, now, alive())
	tk.Budget.Run = 1.2
	Release(&tk, now)
	Claim(&tk, 10, "b", false, now, alive())
	tk.Budget.Run = 1.0 // crashed here: no release
	if err := Claim(&tk, 11, "c", false, now, alive()); err != nil {
		t.Fatal(err)
	}
	if tk.Budget.Spent != 2.2 || tk.Budget.Run != 0 {
		t.Errorf("budget = %+v", tk.Budget)
	}
	tk.Budget.Run = 0.9
	if err := Claim(&tk, 12, "d", false, now, alive()); err == nil {
		t.Error("over budget started")
	}
}

// The same owner claiming again folds the run before and counts a round.
func TestClaim_SameOwnerAgain(t *testing.T) {
	tk := Task{N: 1, Run: &Run{Owner: 10}, Budget: Budget{Spent: 1, Run: 0.5}, Rounds: Rounds{Count: 1}}
	if err := Claim(&tk, 10, "b", false, now, alive(10)); err != nil {
		t.Fatal(err)
	}
	if tk.Budget.Spent != 1.5 || tk.Budget.Run != 0 || tk.Rounds.Count != 2 || tk.Run.ID != "b" {
		t.Errorf("%+v", tk)
	}
}

// A stopped run its agent never reported on needs the developer; one that
// said where it got to keeps that.
func TestStop(t *testing.T) {
	tk := Task{N: 1, Status: Working, Run: &Run{Owner: 1}}
	Stop(&tk, now)
	if tk.Run != nil || tk.Status != NeedsYou || tk.Summary != "Stopped before it finished" {
		t.Errorf("%+v", tk)
	}
	waiting := Task{N: 2, Status: Waiting, Summary: "PR open", Run: &Run{Owner: 1}}
	Stop(&waiting, now)
	if waiting.Status != Waiting || waiting.Summary != "PR open" {
		t.Errorf("%+v", waiting)
	}
}

// A turn that ended without a status waits on the developer; one that said
// where it got to keeps that.
func TestIdle(t *testing.T) {
	tk := Task{N: 1, Status: Working, Run: &Run{Owner: 1}, Budget: Budget{Run: 0.5}}
	Idle(&tk, now)
	if tk.Run != nil || tk.Status != NeedsYou || tk.Summary != IdleSummary || tk.Budget.Spent != 0.5 {
		t.Errorf("%+v", tk)
	}
	done := Task{N: 2, Status: Done, Summary: "Fixed", Run: &Run{Owner: 1}}
	Idle(&done, now)
	if done.Run != nil || done.Status != Done || done.Summary != "Fixed" {
		t.Errorf("%+v", done)
	}
}

func TestReconcile_InterruptedRunNeedsYou(t *testing.T) {
	tk := Task{N: 1, Status: Working, Run: &Run{Owner: 20}, Budget: Budget{Run: 0.5}}
	if Reconcile(&tk, now, alive(20)) {
		t.Error("a live run was reconciled")
	}
	if !Reconcile(&tk, now, alive()) || tk.Status != NeedsYou || tk.Run != nil || tk.Budget.Spent != 0.5 || !strings.Contains(tk.Summary, "Interrupted") {
		t.Errorf("after = %+v", tk)
	}
	done := Task{N: 2, Status: Done, Run: &Run{Owner: 20}}
	Reconcile(&done, now, alive())
	if done.Status != Done {
		t.Error("a done task was marked interrupted")
	}
}

// A close owes its sender one report; reopen and close again owes another.
func TestClose_Reports(t *testing.T) {
	tk := Task{N: 1, From: "store/main#3"}
	if err := Close(&tk, now); err != nil || tk.Report == nil || !tk.Report.Pending || tk.Report.To != "store/main#3" || tk.Status != Done {
		t.Fatalf("%+v %v", tk, err)
	}
	if err := Close(&tk, now); err != ErrClosed {
		t.Errorf("closed twice: %v", err)
	}
	Reopen(&tk, now)
	if tk.Report != nil {
		t.Error("reopen kept the old report")
	}
	Close(&tk, now)
	if tk.Report == nil || !tk.Report.Pending {
		t.Error("the second close owes no report")
	}
	own := Task{N: 2}
	Close(&own, now)
	if own.Report != nil {
		t.Error("a task nobody sent reports")
	}
}

func TestBranchesToDelete(t *testing.T) {
	sc := &Scratch{Branch: "task/abc", Repos: []string{"api", "web"}}
	for _, tt := range []struct {
		name   string
		handed bool
		merged map[string]bool
		want   string
	}{
		{"never handed, not merged: kept", false, nil, ""},
		{"never handed, one merged", false, map[string]bool{"web": true}, "web"},
		{"never handed and merged: all go", false, map[string]bool{"api": true, "web": true}, "api,web"},
		{"handed and merged: all go", true, map[string]bool{"api": true, "web": true}, "api,web"},
		{"handed, not merged: kept", true, nil, ""},
		{"handed, one merged", true, map[string]bool{"web": true}, "web"},
	} {
		tk := Task{Scratch: sc}
		if tt.handed {
			tk.Handed = &now
		}
		if got := strings.Join(BranchesToDelete(tk, tt.merged), ","); got != tt.want {
			t.Errorf("%s: %q, want %q", tt.name, got, tt.want)
		}
	}
	if BranchesToDelete(Task{}, nil) != nil {
		t.Error("a task with no copy has branches")
	}
}

func TestSetFacts(t *testing.T) {
	tk := Task{Facts: []Fact{{"PR", "#1"}, {"CI", "red"}}}
	SetFacts(&tk, []Fact{{"CI", "green"}, {"PR", ""}, {"Deploy", "staging"}}, false)
	if got := factsString(tk.Facts); got != "CI=green Deploy=staging" {
		t.Errorf("merged = %s", got)
	}
	SetFacts(&tk, []Fact{{"Logs", "clean"}}, true)
	if got := factsString(tk.Facts); got != "Logs=clean" {
		t.Errorf("replaced = %s", got)
	}
}

func factsString(fs []Fact) string {
	var parts []string
	for _, f := range fs {
		parts = append(parts, f.Label+"="+f.Value)
	}
	return strings.Join(parts, " ")
}

func TestHandOver(t *testing.T) {
	tk := Task{N: 4, Title: "Fix the cart total", Status: Done, Summary: "fixed, tests pass",
		Facts: []Fact{{"PR", "#412"}}, Scratch: &Scratch{Branch: "task/a1b2c3", Repos: []string{"web", "api"}}}
	want := `Task store/main#4 hands its work over: Fix the cart total
Status: Done — fixed, tests pass
PR: #412
Branch task/a1b2c3 in api, web — merge it into this checkout, or review it first.
`
	if got := HandOver("store/main", tk); got != want {
		t.Errorf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestSplitRef(t *testing.T) {
	for in, want := range map[string]string{"store/main#7": "store/main 7", "store/main": "store/main 0"} {
		ref, n, err := SplitRef(in)
		if err != nil || ref+" "+strconv.Itoa(n) != want {
			t.Errorf("%s: %s %d %v", in, ref, n, err)
		}
	}
	for _, bad := range []string{"store/main#", "store/main#x", "store/main#0"} {
		if _, _, err := SplitRef(bad); err == nil {
			t.Errorf("%s accepted", bad)
		}
	}
}

func TestParseStatus(t *testing.T) {
	for in, want := range map[string]Status{"needs you": NeedsYou, "Needs-You": NeedsYou, "done": Done, "not_started": NotStarted} {
		if got, err := ParseStatus(in); err != nil || got != want {
			t.Errorf("%q: %s %v", in, got, err)
		}
	}
	if _, err := ParseStatus("blocked"); err == nil {
		t.Error("blocked accepted")
	}
}

func TestFindReport(t *testing.T) {
	at := time.Date(2026, 10, 2, 11, 30, 0, 0, time.UTC)
	other := at.Add(time.Hour)
	tasks := []Task{{N: 1, About: "vm1:a/b#3", AboutClosed: &at}, {N: 2, About: "vm1:a/b#4"}}
	for _, tt := range []struct {
		about  string
		closed *time.Time
		want   int
	}{
		{"vm1:a/b#3", &at, 1},
		{"vm1:a/b#3", &other, 0},
		{"vm1:a/b#4", &at, 0},
		{"vm1:a/b#3", nil, 0},
		{"", &at, 0},
	} {
		got := FindReport(tasks, tt.about, tt.closed)
		if (got == nil && tt.want != 0) || (got != nil && got.N != tt.want) {
			t.Errorf("%s %v: %+v", tt.about, tt.closed, got)
		}
	}
}

func TestMarkReported(t *testing.T) {
	tk := Task{Report: &Report{To: "vm1:a/b", Pending: true}}
	MarkReported(&tk)
	if tk.Report.Pending {
		t.Error("still pending")
	}
	none := Task{}
	MarkReported(&none)
	if none.Report != nil {
		t.Error("a report appeared")
	}
}

func TestApply(t *testing.T) {
	str := func(s string) *string { return &s }
	pid := func(n int) *int { return &n }
	working := Working
	spent := 0.5
	open := func() Task {
		return Task{N: 1, Title: "Fix", Status: NotStarted, Report: &Report{To: "a/b", Pending: true}}
	}
	closedReported := func() Task { tk := closed(); tk.Report = &Report{To: "a/b", Pending: true}; tk.Attached = 9; return tk }
	for _, tt := range []struct {
		name    string
		task    Task
		edit    Edit
		wantErr string
		check   func(Task) bool
	}{
		{"open takes a status and a summary", open(), Edit{Status: &working, Summary: str("on it")}, "",
			func(tk Task) bool { return tk.Status == Working && tk.Summary == "on it" && tk.Updated.Equal(now) }},
		{"a blank title is ignored", open(), Edit{Title: str("  ")}, "", func(tk Task) bool { return tk.Title == "Fix" }},
		{"attached then detached", open(), Edit{Attached: pid(42)}, "", func(tk Task) bool { return tk.Attached == 42 }},
		{"closed takes reported alone", closedReported(), Edit{Reported: true}, "",
			func(tk Task) bool { return !tk.Report.Pending && tk.Attached == 9 }},
		{"closed takes detached", closedReported(), Edit{Reported: true, Attached: pid(0)}, "",
			func(tk Task) bool { return !tk.Report.Pending && tk.Attached == 0 }},
		{"closed refuses reported with a summary, whole", closedReported(), Edit{Reported: true, Summary: str("x")}, "closed",
			func(tk Task) bool { return tk.Report.Pending && tk.Summary == "" }},
		{"closed refuses attaching", closedReported(), Edit{Attached: pid(5)}, "closed", nil},
		{"closed refuses a status", closedReported(), Edit{Status: &working}, "closed", nil},
		{"a title with a newline", open(), Edit{Title: str("a\nb")}, "newline", func(tk Task) bool { return tk.Title == "Fix" }},
		{"a summary over the limit", open(), Edit{Summary: str(strings.Repeat("x", 1001))}, "at most 1000", nil},
		{"text stored over the limits still takes a status and a spend", Task{N: 1, Title: strings.Repeat("x", 300), Summary: strings.Repeat("s", 2000)}, Edit{Status: &working, SpentRun: &spent, Session: str("s1"), Attached: pid(3)}, "",
			func(tk Task) bool { return tk.Status == Working && tk.Budget.Run == 0.5 && tk.Attached == 3 }},
		{"a new fact beside stored long ones is checked alone", Task{N: 1, Title: "x", Facts: []Fact{{"l", strings.Repeat("v", 400)}}}, Edit{Facts: []Fact{{"PR", "#4"}}}, "",
			func(tk Task) bool { return len(tk.Facts) == 2 }},
		{"too many facts after the merge", Task{N: 1, Title: "x", Facts: manyFacts(20)}, Edit{Facts: []Fact{{"new", "1"}}}, "21 facts", nil},
	} {
		tk := tt.task
		err := Apply(&tk, tt.edit, now)
		if tt.wantErr == "" && err != nil || tt.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tt.wantErr)) {
			t.Errorf("%s: err = %v", tt.name, err)
		}
		if tt.wantErr != "" && tt.check == nil && !reflectEqual(tk, tt.task) {
			t.Errorf("%s: a refused edit changed the task: %+v", tt.name, tk)
		}
		if tt.check != nil && !tt.check(tk) {
			t.Errorf("%s: %+v", tt.name, tk)
		}
	}
}

func manyFacts(n int) []Fact {
	out := make([]Fact, n)
	for i := range out {
		out[i] = Fact{Label: "l" + strconv.Itoa(i), Value: "v"}
	}
	return out
}

func reflectEqual(a, b Task) bool { return fmt.Sprintf("%+v", a) == fmt.Sprintf("%+v", b) }

func TestRenameRefs(t *testing.T) {
	tk := Task{From: "ws/a#2", About: "ws/a#7", Report: &Report{To: "ws/a"}}
	if !NamesRef(tk, "ws/a") || NamesRef(tk, "ws/ab") {
		t.Errorf("names: %+v", tk)
	}
	RenameRefs(&tk, "ws/a", "ws/b")
	if tk.From != "ws/b#2" || tk.About != "ws/b#7" || tk.Report.To != "ws/b" {
		t.Errorf("%+v %+v", tk, tk.Report)
	}
	other := Task{From: "ws/ab", About: "vm1:ws/a#1"}
	RenameRefs(&other, "ws/a", "ws/b")
	if other.From != "ws/ab" || other.About != "vm1:ws/a#1" {
		t.Errorf("touched another ref: %+v", other)
	}
}

// Move carries the file as written — fields this build does not know
// survive — marks it, and FinishMove clears the mark; a file that cannot be
// parsed is refused before anything moves.
func TestMove_KeepsTheFileAndClearsItsMark(t *testing.T) {
	config.ConfigDir = t.TempDir()
	os.MkdirAll(config.TasksDir(), 0o755)
	os.WriteFile(Path("ws--a"), []byte(`{"next":2,"tasks":[{"id":"abcdef","n":1,"title":"x","later":{"k":1}}],"future":true}`), 0o644)
	if err := CheckMovable("ws--a"); err != nil {
		t.Fatal(err)
	}
	if err := Move("ws--a", "ws--b"); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(Path("ws--b"))
	if !strings.Contains(string(data), `"future": true`) || !strings.Contains(string(data), `"later"`) || !strings.Contains(string(data), `"moved_from": "ws--a"`) {
		t.Errorf("moved file: %s", data)
	}
	if _, err := os.Stat(Path("ws--a")); !os.IsNotExist(err) {
		t.Error("the old file is still there")
	}
	if err := FinishMove("ws--b"); err != nil {
		t.Fatal(err)
	}
	if f, _ := Load("ws--b"); f.MovedFrom != "" {
		t.Errorf("mark kept: %s", f.MovedFrom)
	}
	os.WriteFile(Path("ws--c"), []byte("{torn"), 0o644)
	if err := CheckMovable("ws--c"); err == nil || !strings.Contains(err.Error(), Path("ws--c")) {
		t.Errorf("torn file: %v", err)
	}
}

// A task file holding null moves like an empty one, never a panic.
func TestMove_NullFile(t *testing.T) {
	config.ConfigDir = t.TempDir()
	os.MkdirAll(config.TasksDir(), 0o755)
	os.WriteFile(Path("ws--a"), []byte("null"), 0o644)
	if err := CheckMovable("ws--a"); err != nil {
		t.Fatal(err)
	}
	if err := Move("ws--a", "ws--b"); err != nil {
		t.Fatal(err)
	}
	if f, err := Load("ws--b"); err != nil || f.MovedFrom != "ws--a" {
		t.Errorf("%+v %v", f, err)
	}
}

// Refs are patched in the raw file: fields this build does not know stay.
func TestRenameRefsIn_KeepsUnknownFields(t *testing.T) {
	config.ConfigDir = t.TempDir()
	os.MkdirAll(config.TasksDir(), 0o755)
	os.WriteFile(Path("ws--m"), []byte(`{"next":2,"future":1,"tasks":[{"n":1,"from":"ws/a#3","later":"x","report":{"to":"ws/a","pending":true,"extra":2}},{"n":2,"from":"ws/ab"}]}`), 0o644)
	if err := RenameRefsIn("ws--m", "ws/a", "ws/b"); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(Path("ws--m"))
	for _, want := range []string{`"future":1`, `"later":"x"`, `"extra":2`, `"from":"ws/b#3"`, `"to":"ws/b"`, `"from":"ws/ab"`} {
		if !strings.Contains(strings.ReplaceAll(strings.ReplaceAll(string(data), " ", ""), "\n", ""), want) {
			t.Errorf("missing %s in %s", want, data)
		}
	}
}

// A file that will not parse, or can never be read (a folder in its place),
// is ErrUnreadable; any other read error is returned as itself.
func TestRenameRefsIn_StructuralAndFixableErrors(t *testing.T) {
	config.ConfigDir = t.TempDir()
	os.MkdirAll(Path("ws--dir"), 0o755) // reading a folder fails with EISDIR
	if err := RenameRefsIn("ws--dir", "ws/a", "ws/b"); !errors.Is(err, ErrUnreadable) {
		t.Errorf("a folder: %v", err)
	}
	os.WriteFile(Path("ws--torn"), []byte("{torn"), 0o644)
	if err := RenameRefsIn("ws--torn", "ws/a", "ws/b"); !errors.Is(err, ErrUnreadable) {
		t.Errorf("torn: %v", err)
	}
	for _, tt := range []struct {
		err  error
		want bool
	}{
		{&os.PathError{Op: "read", Path: "x", Err: syscall.EISDIR}, true},
		{&os.PathError{Op: "open", Path: "x", Err: syscall.ENOTDIR}, true},
		{&os.PathError{Op: "open", Path: "x", Err: syscall.EACCES}, false},
		{syscall.EPERM, false},
		{syscall.ETIMEDOUT, false},
		{syscall.ESTALE, false},
		{syscall.EMFILE, false},
		{errors.New("something new"), false},
	} {
		if got := structural(tt.err); got != tt.want {
			t.Errorf("%v: %v", tt.err, got)
		}
	}
	if os.Geteuid() != 0 {
		if err := os.WriteFile(Path("ws--locked"), []byte(`{"tasks":[]}`), 0o000); err != nil {
			t.Fatal(err)
		}
		if err := RenameRefsIn("ws--locked", "ws/a", "ws/b"); !errors.Is(err, ErrNotRead) {
			t.Errorf("a file without permission is not read, fixable: %v", err)
		}
	}
}
