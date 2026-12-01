package task

import (
	"strconv"
	"strings"
	"testing"
	"time"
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
	if err := Reopen(&tk, now); err != nil || tk.Status != NotStarted || tk.IsClosed() {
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
		err := Claim(&tk, tt.owner, "r1", now, alive(tt.live...))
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

// Spend adds up across runs, and a run's last saved figure counts even when
// it never released (a crash).
func TestBudget_AddsUpAcrossRuns(t *testing.T) {
	tk := Task{N: 1, Budget: Budget{Limit: 3}}
	Claim(&tk, 10, "a", now, alive())
	tk.Budget.Run = 1.2
	Release(&tk, now)
	Claim(&tk, 10, "b", now, alive())
	tk.Budget.Run = 1.0 // crashed here: no release
	if err := Claim(&tk, 11, "c", now, alive()); err != nil {
		t.Fatal(err)
	}
	if tk.Budget.Spent != 2.2 || tk.Budget.Run != 0 {
		t.Errorf("budget = %+v", tk.Budget)
	}
	tk.Budget.Run = 0.9
	if err := Claim(&tk, 12, "d", now, alive()); err == nil {
		t.Error("over budget started")
	}
}

// The same owner claiming again folds the run before and counts a round.
func TestClaim_SameOwnerAgain(t *testing.T) {
	tk := Task{N: 1, Run: &Run{Owner: 10}, Budget: Budget{Spent: 1, Run: 0.5}, Rounds: Rounds{Count: 1}}
	if err := Claim(&tk, 10, "b", now, alive(10)); err != nil {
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
		{"never handed: all go", false, nil, "api,web"},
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
