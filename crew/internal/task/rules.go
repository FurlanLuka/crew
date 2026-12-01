package task

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

// The rules a task follows, pure over the record so they are table-tested;
// the commands only load, apply one and save.

// ErrClosed refuses a change to a closed task.
var ErrClosed = errors.New("the task is closed — crew task reopen first")

// SetStatus moves a task to a status. A closed task only reopens.
func SetStatus(t *Task, to Status, now time.Time) error {
	if t.IsClosed() {
		return ErrClosed
	}
	t.Status, t.Updated = to, now
	return nil
}

// LimitReached says why a task may not start another run, "" when it may.
func LimitReached(t Task) string {
	b := t.Budget
	if b.Limit > 0 && b.Spent+b.Run >= b.Limit {
		return fmt.Sprintf("its budget is spent ($%.2f of $%.2f)", b.Spent+b.Run, b.Limit)
	}
	if t.Rounds.Limit > 0 && t.Rounds.Count >= t.Rounds.Limit {
		return fmt.Sprintf("it has run its %d rounds", t.Rounds.Limit)
	}
	return ""
}

// Claim starts a run of the task for owner: refused when closed, when a live
// run holds it, or at a limit (which also sets it to Needs you, saying why).
// The spend of the run before is folded in and the round counted.
func Claim(t *Task, owner int, runID string, now time.Time, alive func(int) bool) error {
	if t.IsClosed() {
		return ErrClosed
	}
	if t.Run != nil && t.Run.Owner != owner && alive(t.Run.Owner) {
		return fmt.Errorf("task %d is already running (process %d)", t.N, t.Run.Owner)
	}
	foldRun(t)
	if why := LimitReached(*t); why != "" {
		t.Run, t.Status, t.Summary, t.Updated = nil, NeedsYou, "Stopped: "+why, now
		return fmt.Errorf("task %d not started: %s — raise it with crew task set", t.N, why)
	}
	t.Rounds.Count++
	t.Run = &Run{ID: runID, Owner: owner, Started: now}
	t.Status, t.Updated = Working, now
	return nil
}

// Release ends the current run: its spend folded into the total, the claim
// gone. The status stays what the agent last set.
func Release(t *Task, now time.Time) {
	foldRun(t)
	t.Run, t.Updated = nil, now
}

// Stop ends a run someone stopped: released, and a task still Working —
// its agent never said where it got to — needs the developer.
func Stop(t *Task, now time.Time) {
	Release(t, now)
	if t.Status == Working {
		t.Status, t.Summary = NeedsYou, "Stopped before it finished"
	}
}

// Idle ends a run whose turn ended with the agent waiting for words: released,
// and a task still Working — its agent never said where it got to — waits on
// the developer. The next words claim a new run.
func Idle(t *Task, now time.Time) {
	Release(t, now)
	if t.Status == Working {
		t.Status, t.Summary = NeedsYou, IdleSummary
	}
}

// IdleSummary is what an idle task that set no status of its own says.
const IdleSummary = "Its turn ended: it waits for your words"

func foldRun(t *Task) {
	t.Budget.Spent += t.Budget.Run
	t.Budget.Run = 0
}

// Reconcile notices a run whose owner is gone: the task needs the developer,
// saying it was interrupted. Reports whether anything changed.
func Reconcile(t *Task, now time.Time, alive func(int) bool) bool {
	if t.Run == nil || alive(t.Run.Owner) {
		return false
	}
	Release(t, now)
	if !t.IsClosed() && t.Status != Done {
		t.Status, t.Summary = NeedsYou, "Interrupted — its run stopped before it finished"
	}
	return true
}

// Close finishes a task: Done, closed, and the report it owes its sender
// when another session opened it. Closing again is refused.
func Close(t *Task, now time.Time) error {
	if t.IsClosed() {
		return ErrClosed
	}
	Release(t, now)
	t.Status, t.Updated, t.Closed = Done, now, &now
	if t.From != "" {
		t.Report = &Report{To: t.From, Pending: true}
	}
	return nil
}

// Reopen undoes Close; a later close reports again.
func Reopen(t *Task, now time.Time) error {
	if !t.IsClosed() {
		return fmt.Errorf("task %d is not closed", t.N)
	}
	t.Closed, t.Report = nil, nil
	t.Status, t.Updated = NotStarted, now
	return nil
}

// BranchesToDelete is the repos whose task branch goes when the task closes:
// all of them, unless the task was handed to the main session — then only
// those already merged into the main checkout, so handed work is never lost.
// merged is keyed by repo. Pure.
func BranchesToDelete(t Task, merged map[string]bool) []string {
	if t.Scratch == nil {
		return nil
	}
	var out []string
	for _, repo := range t.Scratch.Repos {
		if t.Handed == nil || merged[repo] {
			out = append(out, repo)
		}
	}
	return out
}

// SetFacts replaces the status block's lines; a label given twice keeps the
// last value. An empty value removes that label.
func SetFacts(t *Task, facts []Fact, replace bool) {
	byLabel := map[string]int{}
	var out []Fact
	if !replace {
		out = append(out, t.Facts...)
	}
	for i, f := range out {
		byLabel[f.Label] = i
	}
	for _, f := range facts {
		if i, ok := byLabel[f.Label]; ok {
			out[i] = f
			continue
		}
		byLabel[f.Label] = len(out)
		out = append(out, f)
	}
	kept := out[:0]
	for _, f := range out {
		if f.Value != "" {
			kept = append(kept, f)
		}
	}
	t.Facts = kept
}

// HandOver is what the main session is told when a task hands its work
// over: the status block and where the work is. Pure.
func HandOver(ref string, t Task) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Task %s#%d hands its work over: %s\n", ref, t.N, t.Title)
	fmt.Fprintf(&b, "Status: %s", t.Status.Label())
	if t.Summary != "" {
		fmt.Fprintf(&b, " — %s", t.Summary)
	}
	b.WriteString("\n")
	for _, f := range t.Facts {
		fmt.Fprintf(&b, "%s: %s\n", f.Label, f.Value)
	}
	if t.Scratch != nil && len(t.Scratch.Repos) > 0 {
		repos := append([]string(nil), t.Scratch.Repos...)
		sort.Strings(repos)
		fmt.Fprintf(&b, "Branch %s in %s — merge it into this checkout, or review it first.\n", t.Scratch.Branch, strings.Join(repos, ", "))
	}
	return b.String()
}

// MarkReported records that a closed task's pending report was delivered
// by Voice OS; one with nothing pending is left alone.
func MarkReported(t *Task) {
	if t.Report != nil {
		t.Report.Pending = false
	}
}

// FindReport is the report already left about one closing of a task: what a
// retried delivery returns instead of adding a second. Keyed by the closing
// time the sender recorded, so neither machine's clock is compared with the
// other's. Nothing without both. Pure.
func FindReport(tasks []Task, about string, closed *time.Time) *Task {
	if about == "" || closed == nil {
		return nil
	}
	for i := range tasks {
		t := tasks[i]
		if t.About == about && t.AboutClosed != nil && t.AboutClosed.Equal(*closed) {
			return &tasks[i]
		}
	}
	return nil
}

// ReportTitle is the title of the done task a closed one leaves in its
// sender's workstream. Pure.
func ReportTitle(fromRef string, t Task) string {
	return fmt.Sprintf("%s#%d: %s", fromRef, t.N, t.Title)
}
