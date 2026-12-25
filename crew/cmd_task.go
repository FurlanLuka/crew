package main

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// crew task … — a workstream's tasks, each <project>/<workstream>#<n>. Every
// change crew's server and the agents make goes through these commands; a task's
// own session finds itself in CREW_TASK, which also keeps it from raising
// its own limits.

const taskUsage = `Usage: crew task add <ref> <title> [--body=<text>|-] [--from=<ref>[#n]] [--budget=<usd>] [--rounds=<n>] [--about=<machine>:<ref>#<n> --about-closed=<time> [--summary=<text>] [--fact=<label>=<value>]… --done]
       crew task ls [<project>[/<workstream>]] [--all]
       crew task show <ref>#<n>
       crew task set <ref>#<n> [--status=<s>] [--summary=<text>] [--fact=<label>=<value>]… [--replace-facts] [--title=<t>] [--body=<text>|-] [--budget=<usd>] [--rounds=<n>] [--session=<id>] [--spent-run=<usd>] [--reported] [--attached=<pid>|--detached]
       crew task start <ref>#<n> --owner=<pid> [--resume] [--session=<id>]
       crew task stop <ref>#<n> [--idle] [--run=<id>]
       crew task hand <ref>#<n>
       crew task close <ref>#<n>
       crew task reopen <ref>#<n>
       crew task worktree create|remove   (Claude Code's WorktreeCreate/WorktreeRemove hook: JSON on stdin, CREW_TASK set)`

// taskOut is a task as --json writes it: its ref beside the record.
type taskOut struct {
	Ref string `json:"ref"`
	task.Task
	// HandText is what a handed task tells its main session (crew task hand's
	// text): the server delivers a hand-over it finds in the listing, from the
	// page, a task's own tool or this CLI alike.
	HandText string `json:"hand_text,omitempty"`
}

func outTask(ref workspace.Ref, t task.Task) taskOut {
	out := taskOut{Ref: fmt.Sprintf("%s#%d", ref, t.N), Task: t}
	if t.Handed != nil {
		out.HandText = task.HandOver(ref.String(), t)
	}
	return out
}

func taskFail(err error) {
	fmt.Fprintf(os.Stderr, "Error: %v\n", err)
	os.Exit(1)
}

func cmdTask() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, taskUsage)
		os.Exit(1)
	}
	args := os.Args[3:]
	if err := taskCommandRefusal(os.Args[2], inTask()); err != nil {
		taskFail(err)
	}
	switch os.Args[2] {
	case "add":
		cmdTaskAdd(args)
	case "ls":
		cmdTaskLs(args)
	case "show":
		cmdTaskShow(args)
	case "set":
		cmdTaskSet(args)
	case "start":
		cmdTaskStart(args)
	case "stop":
		cmdTaskStop(args)
	case "reopen":
		cmdTaskChange(args, "Reopened", func(tr workspace.TaskRef) (task.Task, error) {
			return workspace.UpdateTask(tr, func(t *task.Task) error { return task.Reopen(t, time.Now().UTC()) })
		})
	case "hand":
		cmdTaskHand(args)
	case "close":
		cmdTaskClose(args)
	case "worktree":
		cmdTaskWorktree(args)
	default:
		fmt.Fprintln(os.Stderr, taskUsage)
		os.Exit(1)
	}
}

// defaultFrom is who a new task reports to when --from is not given: the
// task asking, else the session asking when it is another workstream's —
// either only when it is a workstream here (crew reports to its own; the server
// names a sender on another machine with --from=<machine>:<ref>). The
// developer, and a workstream's own main session, need no report.
func defaultFrom(target workspace.Ref, local func(string) bool) string {
	if t := os.Getenv("CREW_TASK"); t != "" && local(t) {
		return t
	}
	if r := os.Getenv("CREW_REF"); r != "" && r != target.String() && local(r) {
		return r
	}
	return ""
}

func cmdTaskAdd(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "body", "from", "budget", "rounds", "about", "about-closed", "summary", "fact", "done", "fork-main"); err != nil {
		taskFail(err)
	}
	if err := taskSetRefusal(flags, inTask()); err != nil {
		taskFail(err)
	}
	if len(pos) != 2 {
		taskFail(errors.New("crew task add <ref> <title>"))
	}
	tr, err := workspace.ParseTaskRef(pos[0], false)
	if err != nil {
		taskFail(err)
	}
	if tr.N != 0 {
		taskFail(errors.New("a new task is added to a workstream: <project>/<workstream>"))
	}
	nt := workspace.NewTask{Title: pos[1], From: defaultFrom(tr.Ref, workspace.LocalSender)}
	if v, ok := lastFlag(flags, "from"); ok {
		if !strings.Contains(v, ":") && !workspace.LocalSender(v) {
			taskFail(fmt.Errorf("--from=%s is no workstream here (one on another machine is <machine>:<ref>)", v))
		}
		nt.From = v
	}
	if nt.Body, _, err = textFlag(flags, "body"); err != nil {
		taskFail(err)
	}
	if err := readLimits(flags, &nt.Budget, &nt.Rounds); err != nil {
		taskFail(err)
	}
	if err := readReport(flags, &nt); err != nil {
		taskFail(err)
	}
	if nt.ForkMain, err = readForkMain(flags, nt.About != ""); err != nil {
		taskFail(err)
	}
	t, err := workspace.AddTask(tr.Ref, nt)
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(outTask(tr.Ref, t))
		return
	}
	fmt.Printf("%s#%d\t%s\t%s\n", tr.Ref, t.N, t.Status, t.Title)
}

// readReport reads the flags of a report the server delivers from another
// machine: a done task about the closed one, with its summary and facts.
// --about-closed is required with --about so a retried delivery is one
// report. Refused for a task's own session: only the server delivers.
func readReport(flags map[string][]string, nt *workspace.NewTask) error {
	about, hasAbout := lastFlag(flags, "about")
	_, done := flags["done"]
	_, hasSummary := flags["summary"]
	if !hasAbout {
		if done || hasSummary || len(flags["fact"]) > 0 || len(flags["about-closed"]) > 0 {
			return errors.New("--done, --summary, --fact and --about-closed are a report's: give --about=<machine>:<ref>#<n>")
		}
		return nil
	}
	if !done {
		return errors.New("a report is added done: --about needs --done")
	}
	if _, n, err := task.SplitRef(about); err != nil || n == 0 {
		return fmt.Errorf("--about is the task reported: <machine>:<ref>#<n>, not '%s'", about)
	}
	v, ok := lastFlag(flags, "about-closed")
	if !ok {
		return errors.New("--about needs --about-closed=<time>: when that task closed")
	}
	closed, err := time.Parse(time.RFC3339Nano, v)
	if err != nil {
		return fmt.Errorf("--about-closed is a time (RFC 3339): %s", v)
	}
	closed = closed.UTC()
	facts, err := readFacts(flags)
	if err != nil {
		return err
	}
	// A report owes none back.
	nt.About, nt.AboutClosed, nt.Done, nt.Facts, nt.From = about, &closed, true, facts, ""
	nt.Summary, _ = lastFlag(flags, "summary")
	return nil
}

func cmdTaskLs(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "all"); err != nil {
		taskFail(err)
	}
	_, all := flags["all"]
	var refs []workspace.Ref
	switch len(pos) {
	case 0:
		for _, slug := range task.Slugs() {
			if r, err := workspace.ParseRef(dev.DisplayRef(slug)); err == nil {
				refs = append(refs, r)
			}
		}
	case 1:
		var err error
		if refs, err = taskLsRefs(pos[0]); err != nil {
			taskFail(err)
		}
	default:
		taskFail(errors.New("crew task ls [<project>[/<workstream>]] [--all]"))
	}
	// Over several workstreams, one bad file does not lose the others.
	several := len(pos) == 0 || !strings.Contains(pos[0], "/")
	out := []taskOut{}
	for _, ref := range refs {
		tasks, err := workspace.ListTasks(ref)
		if err != nil && several {
			fmt.Fprintf(os.Stderr, "Skipped %s's tasks: %v\n", ref, err)
			continue
		}
		if err != nil {
			taskFail(err)
		}
		for _, t := range tasks {
			if all || !t.IsClosed() {
				out = append(out, outTask(ref, t))
			}
		}
	}
	if jsonOutput {
		printJSON(out)
		return
	}
	for _, t := range out {
		fmt.Println(taskRow(t))
	}
}

// taskLsRefs is what crew task ls <arg> lists: one workstream, or every
// workstream of a project. "No project" is only for one that is not there;
// a record that cannot be read says so.
func taskLsRefs(arg string) ([]workspace.Ref, error) {
	if !strings.Contains(arg, "/") && !strings.Contains(arg, "#") {
		ws, err := workspace.Load(arg)
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("no project '%s'", arg)
		}
		if err != nil {
			return nil, fmt.Errorf("project %s (%s): %w", arg, config.WorkspaceFile(arg), err)
		}
		return workspace.Refs(ws), nil
	}
	tr, err := workspace.ParseTaskRef(arg, false)
	if err != nil {
		return nil, err
	}
	return []workspace.Ref{tr.Ref}, nil
}

// taskRow is one line of crew task ls. Pure.
func taskRow(t taskOut) string {
	status := string(t.Status)
	if t.IsClosed() {
		status = "closed"
	}
	summary := t.Summary
	if summary == "" {
		summary = "-"
	}
	return strings.Join([]string{t.Ref, status, t.Title, summary}, "\t")
}

func cmdTaskShow(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags); err != nil {
		taskFail(err)
	}
	tr := oneTask(pos)
	t, err := workspace.ShowTask(tr)
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(outTask(tr.Ref, t))
		return
	}
	fmt.Print(formatTask(outTask(tr.Ref, t)))
}

// formatTask is crew task show for a person. Pure.
func formatTask(t taskOut) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s  %s\n", t.Ref, t.Title)
	status := t.Status.Label()
	if t.IsClosed() {
		status += " (closed)"
	}
	fmt.Fprintf(&b, "  status: %s", status)
	if t.Summary != "" {
		fmt.Fprintf(&b, " — %s", t.Summary)
	}
	b.WriteString("\n")
	for _, f := range t.Facts {
		fmt.Fprintf(&b, "  %s: %s\n", f.Label, f.Value)
	}
	if t.Scratch != nil {
		where := "removed"
		if t.Scratch.Path != "" {
			where = t.Scratch.Path
		}
		fmt.Fprintf(&b, "  scratch: %s (%s in %s)\n", where, t.Scratch.Branch, strings.Join(t.Scratch.Repos, ", "))
	}
	if t.From != "" {
		fmt.Fprintf(&b, "  from: %s\n", t.From)
	}
	if t.About != "" {
		fmt.Fprintf(&b, "  report of: %s\n", t.About)
	}
	if t.Handed != nil {
		fmt.Fprintf(&b, "  handed to the main session %s\n", t.Handed.Local().Format("2006-01-02 15:04"))
	}
	if t.Budget.Limit > 0 {
		fmt.Fprintf(&b, "  budget: $%.2f of $%.2f\n", t.Budget.Spent+t.Budget.Run, t.Budget.Limit)
	}
	if t.Rounds.Limit > 0 {
		fmt.Fprintf(&b, "  rounds: %d of %d\n", t.Rounds.Count, t.Rounds.Limit)
	}
	if t.Body != "" {
		fmt.Fprintf(&b, "\n%s\n", t.Body)
	}
	return b.String()
}

func cmdTaskSet(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "status", "summary", "fact", "replace-facts", "title", "body", "budget", "rounds", "session", "spent-run", "reported", "attached", "detached"); err != nil {
		taskFail(err)
	}
	if len(flags) == 0 {
		taskFail(errors.New("nothing to set — see crew task set's flags"))
	}
	if err := taskSetRefusal(flags, inTask()); err != nil {
		taskFail(err)
	}
	tr := oneTask(pos)
	edit, err := parseEdit(flags)
	if err != nil {
		taskFail(err)
	}
	t, err := workspace.UpdateTask(tr, func(t *task.Task) error { return task.Apply(t, edit, time.Now().UTC()) })
	if err != nil {
		taskFail(err)
	}
	reportTask(tr, t, "Updated")
}

// reportTask is every change's output: the task, or one line.
func reportTask(tr workspace.TaskRef, t task.Task, verb string) {
	if jsonOutput {
		printJSON(outTask(tr.Ref, t))
		return
	}
	fmt.Fprintf(human, "%s %s: %s\n", verb, tr, t.Status.Label())
}

func cmdTaskChange(args []string, verb string, fn func(workspace.TaskRef) (task.Task, error)) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags); err != nil {
		taskFail(err)
	}
	tr := oneTask(pos)
	t, err := fn(tr)
	if err != nil {
		taskFail(err)
	}
	reportTask(tr, t, verb)
}

// cmdTaskStop ends the run: stopped by someone, or (--idle) its turn ended and
// its agent waits for words — the server releases the claim between turns.
// --run=<id> releases only that claim: a stop that arrives after a newer run
// claimed the task leaves the newer one alone.
func cmdTaskStop(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "idle", "run"); err != nil {
		taskFail(err)
	}
	_, idle := lastFlag(flags, "idle")
	runID, byRun := lastFlag(flags, "run")
	end := task.Stop
	if idle {
		end = task.Idle
	}
	tr := oneTask(pos)
	released := false
	t, err := workspace.UpdateTask(tr, func(t *task.Task) error {
		if byRun && (t.Run == nil || t.Run.ID != runID) {
			return nil
		}
		end(t, time.Now().UTC())
		released = true
		return nil
	})
	if err != nil {
		taskFail(err)
	}
	if !byRun {
		reportTask(tr, t, "Stopped")
		return
	}
	if jsonOutput {
		printJSON(struct {
			taskOut
			Released bool `json:"released"`
		}{outTask(tr.Ref, t), released})
		return
	}
	if !released {
		fmt.Fprintf(human, "Not stopped %s: run %s is not its current run\n", tr, runID)
		return
	}
	reportTask(tr, t, "Stopped")
}

func cmdTaskStart(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "owner", "session", "resume"); err != nil {
		taskFail(err)
	}
	_, resume := flags["resume"]
	tr := oneTask(pos)
	// Required: a default (the caller's parent) would be the shell an agent's
	// Bash tool runs it in, gone at once — and the run read as interrupted.
	v, ok := lastFlag(flags, "owner")
	owner, err := strconv.Atoi(v)
	if !ok || err != nil || owner <= 0 {
		taskFail(fmt.Errorf("--owner=<pid> is the process that runs the task (the server's worker)"))
	}
	var claimErr error
	t, err := workspace.UpdateTask(tr, func(t *task.Task) error {
		claimErr = task.Claim(t, owner, task.NewID(), resume, time.Now().UTC(), task.Alive)
		if v, ok := lastFlag(flags, "session"); ok && claimErr == nil {
			t.Session = v
		}
		// A limit refusal is saved: the task now says why it stopped.
		return nil
	})
	if err == nil {
		err = claimErr
	}
	if err != nil {
		taskFail(err)
	}
	reportTask(tr, t, "Started")
}

func cmdTaskHand(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags); err != nil {
		taskFail(err)
	}
	tr := oneTask(pos)
	text, t, err := workspace.HandTask(tr)
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(struct {
			Text string  `json:"text"`
			Task taskOut `json:"task"`
		}{text, outTask(tr.Ref, t)})
		return
	}
	fmt.Print(text)
}

func cmdTaskClose(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags); err != nil {
		taskFail(err)
	}
	tr := oneTask(pos)
	res, err := workspace.CloseTask(tr)
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(struct {
			Task        taskOut  `json:"task"`
			Deleted     []string `json:"deleted_branches"`
			Kept        []string `json:"kept_branches"`
			Reported    string   `json:"reported,omitempty"`
			Undelivered string   `json:"undelivered,omitempty"`
		}{outTask(tr.Ref, res.Task), res.Deleted, res.Kept, res.Reported, res.Undelivered})
		return
	}
	fmt.Fprint(human, formatClosed(tr, res))
}

// formatClosed is what crew task close says. Pure.
func formatClosed(tr workspace.TaskRef, res workspace.ClosedTask) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Closed %s\n", tr)
	for _, br := range res.Deleted {
		fmt.Fprintf(&b, "  branch deleted: %s\n", br)
	}
	for _, br := range res.Kept {
		if strings.Contains(br, "(") {
			fmt.Fprintf(&b, "  branch kept: %s\n", br)
			continue
		}
		fmt.Fprintf(&b, "  branch kept (not merged yet): %s\n", br)
	}
	switch {
	case res.Reported != "":
		fmt.Fprintf(&b, "  reported to %s\n", res.Reported)
	case res.Undelivered != "":
		fmt.Fprintf(&b, "  report not delivered: %s\n", res.Undelivered)
	case res.Task.Report != nil && res.Task.Report.Pending:
		fmt.Fprintf(&b, "  report to %s waits for crew's server\n", res.Task.Report.To)
	}
	return b.String()
}
