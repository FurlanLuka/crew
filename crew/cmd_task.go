package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// crew task … — a workstream's tasks, each <project>/<workstream>#<n>. Every
// change Voice OS and the agents make goes through these commands; a task's
// own session finds itself in CREW_TASK, which also keeps it from raising
// its own limits.

const taskUsage = `Usage: crew task add <ref> <title> [--body=<text>|-] [--from=<ref>[#n]] [--budget=<usd>] [--rounds=<n>] [--about=<machine>:<ref>#<n> --about-closed=<time> [--summary=<text>] [--fact=<label>=<value>]… --done]
       crew task ls [<ref>] [--all]
       crew task show <ref>#<n>
       crew task set <ref>#<n> [--status=<s>] [--summary=<text>] [--fact=<label>=<value>]… [--replace-facts] [--title=<t>] [--body=<text>|-] [--budget=<usd>] [--rounds=<n>] [--session=<id>] [--spent-run=<usd>] [--reported]
       crew task start <ref>#<n> --owner=<pid> [--session=<id>]
       crew task stop <ref>#<n>
       crew task hand <ref>#<n>
       crew task close <ref>#<n>
       crew task reopen <ref>#<n>
       crew task worktree create|remove   (Claude Code's WorktreeCreate/WorktreeRemove hook: JSON on stdin, CREW_TASK set)`

// taskOut is a task as --json writes it: its ref beside the record.
type taskOut struct {
	Ref string `json:"ref"`
	task.Task
	// HandText is what a handed task tells its main session (crew task hand's
	// text): Voice OS delivers a hand-over it finds in the listing, from the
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

// taskArgs splits a command's arguments into positionals and --flag=value
// pairs; a flag with no = is "true". A flag given twice keeps every value.
func taskArgs(args []string) ([]string, map[string][]string) {
	var pos []string
	flags := map[string][]string{}
	for _, a := range args {
		if !strings.HasPrefix(a, "--") {
			pos = append(pos, a)
			continue
		}
		k, v, ok := strings.Cut(strings.TrimPrefix(a, "--"), "=")
		if !ok {
			v = "true"
		}
		flags[k] = append(flags[k], v)
	}
	return pos, flags
}

// checkFlags refuses a flag the command does not take.
func checkFlags(flags map[string][]string, allowed ...string) error {
	ok := map[string]bool{}
	for _, a := range allowed {
		ok[a] = true
	}
	for k := range flags {
		if !ok[k] {
			return fmt.Errorf("unknown flag '--%s'", k)
		}
	}
	return nil
}

func lastFlag(flags map[string][]string, k string) (string, bool) {
	v := flags[k]
	if len(v) == 0 {
		return "", false
	}
	return v[len(v)-1], true
}

// textFlag reads a text flag; "-" is stdin.
func textFlag(flags map[string][]string, k string) (string, bool, error) {
	v, ok := lastFlag(flags, k)
	if !ok || v != "-" {
		return v, ok, nil
	}
	data, err := io.ReadAll(os.Stdin)
	return strings.TrimRight(string(data), "\n"), true, err
}

// underTask refuses what a task's own session may not do to itself.
func underTask(what string) error {
	if os.Getenv("CREW_TASK") != "" {
		return fmt.Errorf("a task cannot change its own %s — the developer sets it", what)
	}
	return nil
}

func oneTask(pos []string) workspace.TaskRef {
	if len(pos) != 1 {
		taskFail(errors.New("name one task: <project>/<workstream>#<n>"))
	}
	tr, err := workspace.ParseTaskRef(pos[0], true)
	if err != nil {
		taskFail(err)
	}
	return tr
}

// defaultFrom is who a new task reports to when --from is not given: the
// task asking, else the session asking when it is another workstream's —
// either only when it is a workstream here (crew reports to its own; Voice OS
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
	if err := checkFlags(flags, "body", "from", "budget", "rounds", "about", "about-closed", "summary", "fact", "done"); err != nil {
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

// readReport reads the flags of a report Voice OS delivers from another
// machine: a done task about the closed one, with its summary and facts.
// --about-closed is required with --about so a retried delivery is one
// report. Refused for a task's own session: only Voice OS delivers.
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
	if err := underTask("reports"); err != nil {
		return err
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

// readFacts reads every --fact=<label>=<value>.
func readFacts(flags map[string][]string) ([]task.Fact, error) {
	var facts []task.Fact
	for _, v := range flags["fact"] {
		label, value, ok := strings.Cut(v, "=")
		if !ok || strings.TrimSpace(label) == "" {
			return nil, fmt.Errorf("--fact is <label>=<value>: %s", v)
		}
		facts = append(facts, task.Fact{Label: strings.TrimSpace(label), Value: strings.TrimSpace(value)})
	}
	return facts, nil
}

// readLimits reads --budget and --rounds into budget and rounds, refused for
// a task's own session.
func readLimits(flags map[string][]string, budget *float64, rounds *int) error {
	if v, ok := lastFlag(flags, "budget"); ok {
		if err := underTask("budget"); err != nil {
			return err
		}
		f, err := strconv.ParseFloat(strings.TrimPrefix(v, "$"), 64)
		if err != nil || f < 0 {
			return fmt.Errorf("--budget is dollars: %s", v)
		}
		*budget = f
	}
	if v, ok := lastFlag(flags, "rounds"); ok {
		if err := underTask("rounds"); err != nil {
			return err
		}
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return fmt.Errorf("--rounds is a count: %s", v)
		}
		*rounds = n
	}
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
		tr, err := workspace.ParseTaskRef(pos[0], false)
		if err != nil {
			taskFail(err)
		}
		refs = []workspace.Ref{tr.Ref}
	default:
		taskFail(errors.New("crew task ls [<ref>] [--all]"))
	}
	out := []taskOut{}
	for _, ref := range refs {
		tasks, err := workspace.ListTasks(ref)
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
	if err := checkFlags(flags, "status", "summary", "fact", "replace-facts", "title", "body", "budget", "rounds", "session", "spent-run", "reported"); err != nil {
		taskFail(err)
	}
	if len(flags) == 0 {
		taskFail(errors.New("nothing to set — see crew task set's flags"))
	}
	tr := oneTask(pos)
	var status task.Status
	if v, ok := lastFlag(flags, "status"); ok {
		s, err := task.ParseStatus(v)
		if err != nil {
			taskFail(err)
		}
		status = s
	}
	facts, err := readFacts(flags)
	if err != nil {
		taskFail(err)
	}
	_, reported := flags["reported"]
	if reported {
		if err := underTask("reports"); err != nil {
			taskFail(err)
		}
	}
	body, hasBody, err := textFlag(flags, "body")
	if err != nil {
		taskFail(err)
	}
	budget, rounds := -1.0, -1
	if err := readLimits(flags, &budget, &rounds); err != nil {
		taskFail(err)
	}
	var spent float64
	if v, ok := lastFlag(flags, "spent-run"); ok {
		if err := underTask("spend"); err != nil {
			taskFail(err)
		}
		if spent, err = strconv.ParseFloat(v, 64); err != nil || spent < 0 {
			taskFail(fmt.Errorf("--spent-run is dollars: %s", v))
		}
	}
	t, err := workspace.UpdateTask(tr, func(t *task.Task) error {
		now := time.Now().UTC()
		// The one change a closed task takes: Voice OS delivered its report.
		if reported {
			task.MarkReported(t)
			if len(flags) == 1 {
				return nil
			}
		}
		if status != "" {
			if err := task.SetStatus(t, status, now); err != nil {
				return err
			}
		} else if t.IsClosed() {
			return task.ErrClosed
		}
		if v, ok := lastFlag(flags, "summary"); ok {
			t.Summary = v
		}
		if v, ok := lastFlag(flags, "title"); ok && strings.TrimSpace(v) != "" {
			t.Title = strings.TrimSpace(v)
		}
		if hasBody {
			t.Body = body
		}
		_, replace := flags["replace-facts"]
		if len(facts) > 0 || replace {
			task.SetFacts(t, facts, replace)
		}
		if budget >= 0 {
			t.Budget.Limit = budget
		}
		if rounds >= 0 {
			t.Rounds.Limit = rounds
		}
		if v, ok := lastFlag(flags, "session"); ok {
			t.Session = v
		}
		if _, ok := flags["spent-run"]; ok {
			t.Budget.Run = spent
		}
		t.Updated = now
		return nil
	})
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
// its agent waits for words — Voice OS releases the claim between turns.
func cmdTaskStop(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "idle"); err != nil {
		taskFail(err)
	}
	_, idle := lastFlag(flags, "idle")
	end := task.Stop
	if idle {
		end = task.Idle
	}
	tr := oneTask(pos)
	t, err := workspace.UpdateTask(tr, func(t *task.Task) error {
		end(t, time.Now().UTC())
		return nil
	})
	if err != nil {
		taskFail(err)
	}
	reportTask(tr, t, "Stopped")
}

func cmdTaskStart(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "owner", "session"); err != nil {
		taskFail(err)
	}
	tr := oneTask(pos)
	// Required: a default (the caller's parent) would be the shell an agent's
	// Bash tool runs it in, gone at once — and the run read as interrupted.
	v, ok := lastFlag(flags, "owner")
	owner, err := strconv.Atoi(v)
	if !ok || err != nil || owner <= 0 {
		taskFail(fmt.Errorf("--owner=<pid> is the process that runs the task (Voice OS's worker)"))
	}
	var claimErr error
	t, err := workspace.UpdateTask(tr, func(t *task.Task) error {
		claimErr = task.Claim(t, owner, task.NewID(), time.Now().UTC(), task.Alive)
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
			Task     taskOut  `json:"task"`
			Deleted  []string `json:"deleted_branches"`
			Kept     []string `json:"kept_branches"`
			Reported string   `json:"reported,omitempty"`
		}{outTask(tr.Ref, res.Task), res.Deleted, res.Kept, res.Reported})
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
		fmt.Fprintf(&b, "  branch kept (handed, not merged yet): %s\n", br)
	}
	switch {
	case res.Reported != "":
		fmt.Fprintf(&b, "  reported to %s\n", res.Reported)
	case res.Task.Report != nil && res.Task.Report.Pending:
		fmt.Fprintf(&b, "  report to %s waits for Voice OS\n", res.Task.Report.To)
	}
	return b.String()
}

// hookInput is the part of a Claude Code hook's stdin crew reads.
type hookInput struct {
	Event        string `json:"hook_event_name"`
	Name         string `json:"name"`
	WorktreePath string `json:"worktree_path"`
}

// cmdTaskWorktree is what a task session's WorktreeCreate and WorktreeRemove
// hooks run: create prints the folder to work in on stdout (a command hook's
// answer), remove takes the copy away. The task is CREW_TASK, never the name
// Claude chose, so a session can only ever reach its own copy.
func cmdTaskWorktree(args []string) {
	if len(args) != 1 || (args[0] != "create" && args[0] != "remove") {
		taskFail(errors.New("crew task worktree create|remove (JSON on stdin)"))
	}
	ref := os.Getenv("CREW_TASK")
	if ref == "" {
		taskFail(errors.New("CREW_TASK is not set — this is a task session's hook"))
	}
	tr, err := workspace.ParseTaskRef(ref, true)
	if err != nil {
		taskFail(err)
	}
	var in hookInput
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil && !errors.Is(err, io.EOF) {
		taskFail(fmt.Errorf("hook input: %w", err))
	}
	if args[0] == "create" {
		path, err := workspace.TaskWorkdir(tr)
		if err != nil {
			taskFail(err)
		}
		fmt.Println(path)
		return
	}
	if in.WorktreePath == "" {
		taskFail(errors.New("hook input has no worktree_path"))
	}
	if err := workspace.DropTaskScratch(tr, in.WorktreePath); err != nil {
		taskFail(err)
	}
}
