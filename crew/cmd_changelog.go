package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/words"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// crew changelog … — what was done in a workstream, one entry per piece of
// work. crew's server records it while the sessions work (the _ commands,
// JSON on stdin); everything a person or a session does with it is here.

const changelogUsage = `Usage: crew changelog ls [<ref>]
       crew changelog show <ref> <n>
       crew changelog search <words>… [--in=<ref>] [--project|--all]
       crew changelog add <ref> <title>
       crew changelog rename <ref> <n> <title>
       crew changelog join <ref> <n> <into>
       crew changelog split <ref> <n> --from=<item>
       crew changelog unlink <ref> <n>
       crew changelog done <ref> <n> [--unfinished]
       crew changelog continue <ref> <n>
       crew changelog undo <ref> [--change=<id>]
       crew changelog rm <ref> [<n>] [--yes]
       crew changelog backfill <ref> [--since=<date|30d>] [--dry-run|--stop]`

func cmdChangelog() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, changelogUsage)
		os.Exit(1)
	}
	args := os.Args[3:]
	switch os.Args[2] {
	case "ls":
		cmdChangelogLs(args)
	case "show":
		cmdChangelogShow(args)
	case "search":
		cmdChangelogSearch(args)
	case "add":
		ref, rest := changelogArgs(args, 1, "crew changelog add <ref> <title>")
		correctChangelog(ref, func(f *changelog.File, _ map[int]changelog.Item) (*changelog.Entry, error) {
			return f.Add(rest[0], time.Now())
		})
	case "rename":
		ref, rest := changelogArgs(args, 2, "crew changelog rename <ref> <n> <title>")
		n := entryNumber(rest[0])
		correctChangelog(ref, func(f *changelog.File, _ map[int]changelog.Item) (*changelog.Entry, error) {
			return f.Rename(n, rest[1])
		})
	case "join":
		ref, rest := changelogArgs(args, 2, "crew changelog join <ref> <n> <into>")
		n, into := entryNumber(rest[0]), entryNumber(rest[1])
		correctChangelog(ref, func(f *changelog.File, items map[int]changelog.Item) (*changelog.Entry, error) {
			return f.Join(n, into, items)
		})
	case "split":
		cmdChangelogSplit(args)
	case "unlink":
		correctOne(args, "crew changelog unlink <ref> <n>", (*changelog.File).Unlink)
	case "done":
		cmdChangelogDone(args)
	case "continue":
		correctOne(args, "crew changelog continue <ref> <n>", func(f *changelog.File, n int) (*changelog.Entry, error) {
			return f.GoOn(n, time.Now())
		})
	case "undo":
		cmdChangelogUndo(args)
	case "rm":
		cmdChangelogRm(args)
	case "backfill":
		cmdChangelogBackfill(args)
	case "_record":
		cmdChangelogRecord(args)
	case "_brief":
		cmdChangelogBrief(args)
	case "_due":
		work, err := workspace.ChangelogDue(time.Now())
		if err != nil {
			taskFail(err)
		}
		printJSON(work)
	case "_import":
		cmdChangelogImport(args)
	case "_write":
		cmdChangelogWrite(args)
	case "_paused":
		cmdChangelogPaused(args)
	default:
		fmt.Fprintln(os.Stderr, changelogUsage)
		os.Exit(1)
	}
}

// changelogArgs reads a command's workstream and the count arguments after
// it; no flags.
func changelogArgs(args []string, count int, usage string) (workspace.Ref, []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags); err != nil {
		taskFail(err)
	}
	if len(pos) != count+1 {
		taskFail(errors.New(usage))
	}
	return changelogRef(pos[0]), pos[1:]
}

func changelogRef(s string) workspace.Ref {
	if changelog.IsArchived(s) {
		taskFail(fmt.Errorf("%s is a removed workstream's changelog: it can be read (ls, show, search) and deleted (rm), nothing else", s))
	}
	// A task's ref names its workstream: the changelog is that one's.
	name, _, err := task.SplitRef(s)
	if err != nil {
		taskFail(err)
	}
	ref, err := workspace.ParseRef(name)
	if err != nil {
		taskFail(err)
	}
	if ref.Worktree == "" || workspace.IsCheck(ref) {
		taskFail(fmt.Errorf("a changelog is a workstream's: <project>/<workstream>, not '%s'", s))
	}
	return ref
}

// entryNumber reads an entry's number, as crew prints it (3) or as sessions
// are told it (E3).
func entryNumber(s string) int {
	n, err := strconv.Atoi(strings.TrimPrefix(strings.TrimPrefix(s, "E"), "e"))
	if err != nil || n < 1 {
		taskFail(fmt.Errorf("'%s' is not an entry's number (crew changelog ls)", s))
	}
	return n
}

func mustEntryOf(f *changelog.File, n int) *changelog.Entry {
	e := f.Entry(n)
	if e == nil {
		taskFail(fmt.Errorf("no entry %d in %s's changelog", n, f.Ref))
	}
	return e
}

// readChangelogArg opens what ls and show name: a workstream, or a removed
// one by the key search gives.
func readChangelogArg(s string) (*changelog.File, map[int]changelog.Item) {
	var f *changelog.File
	var items map[int]changelog.Item
	var err error
	if changelog.IsArchived(s) {
		f, items, err = workspace.ArchivedChangelog(s)
	} else {
		f, items, err = workspace.ReadChangelog(changelogRef(s))
	}
	if err != nil {
		taskFail(err)
	}
	return f, items
}

// hereRef is the workstream a session runs in, for the reads that may leave
// it out.
func hereRef() string { return os.Getenv("CREW_REF") }

// changelogOut is crew changelog ls --json.
type changelogOut struct {
	Ref     string `json:"ref"`
	Removed bool   `json:"removed"`
	// Paused: why crew's server writes no summaries just now, "" when it does.
	Paused string `json:"paused"`
	// Backfill: how far the last request to read earlier conversations is.
	Backfill *backfillOut     `json:"backfill"`
	Entries  []changelog.View `json:"entries"`
}

func cmdChangelogLs(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags); err != nil {
		taskFail(err)
	}
	if len(pos) == 0 && hereRef() != "" {
		pos = []string{hereRef()}
	}
	if len(pos) != 1 {
		taskFail(errors.New("crew changelog ls <ref>"))
	}
	f, items := readChangelogArg(pos[0])
	out := changelogOut{Ref: f.Ref, Removed: f.Removed != nil, Paused: changelog.ReadPaused(), Backfill: toBackfillOut(f), Entries: f.Views(items)}
	if jsonOutput {
		printJSON(out)
		return
	}
	for _, v := range out.Entries {
		fmt.Println(entryRow(v))
	}
	for _, line := range listNotes(out) {
		fmt.Fprintln(human, line)
	}
}

// listNotes is what a list says under its rows: why it is empty, how far
// earlier conversations are, and why summaries wait. Pure.
func listNotes(out changelogOut) []string {
	var notes []string
	b := out.Backfill
	isReading := b != nil && b.Left > 0
	if len(out.Entries) == 0 && !isReading {
		notes = append(notes, "Nothing here yet")
	}
	if isReading {
		line := fmt.Sprintf("Reading earlier conversations: %d of %d read", b.Read, b.Total)
		if b.Failed > 0 {
			line += fmt.Sprintf(", %d could not be", b.Failed)
		}
		notes = append(notes, line)
	} else if b != nil && b.Unreadable > 0 {
		// The history would pass for complete.
		notes = append(notes, fmt.Sprintf("%s could not be read: crew changelog backfill %s tries again", words.CountOf(b.Unreadable, "earlier conversation", "earlier conversations"), out.Ref))
	}
	if out.Paused != "" {
		notes = append(notes, "Summaries wait: "+pausedWords[out.Paused])
	}
	return notes
}

var pausedWords = map[string]string{
	"limit":   "the Claude plan's limit is reached",
	"login":   "Claude Code is not signed in",
	"missing": "there is no Claude Code on this machine",
	"error":   "Claude did not answer, and is asked again",
}

// backfillOut is a changelog.Backfill as a number of conversations: which
// ones is nobody's to read.
type backfillOut struct {
	At     time.Time `json:"at"`
	Total  int       `json:"total"`
	Read   int       `json:"read"`
	Failed int       `json:"failed"`
	Left   int       `json:"left"`
	// Unreadable are those no request could read that another could still try.
	Unreadable int `json:"unreadable"`
}

func toBackfillOut(f *changelog.File) *backfillOut {
	b := f.Backfill
	if b == nil {
		return nil
	}
	return &backfillOut{At: b.At, Total: b.Total, Read: b.Read, Failed: b.Failed, Left: len(b.Left), Unreadable: workspace.UnreadableEarlier(f)}
}

// entryRow is one line of crew changelog ls: number, state (or how it ended),
// the day it was done or last worked on, title. Pure.
func entryRow(v changelog.View) string {
	day := v.Updated
	if v.Done != nil {
		day = *v.Done
	}
	return strings.Join([]string{strconv.Itoa(v.N), stateWord(v.State, v.Outcome), day.Local().Format("2006-01-02"), v.Title}, "\t")
}

func stateWord(state changelog.State, outcome string) string {
	switch state {
	case changelog.Open:
		return "in progress"
	case changelog.Left:
		return "left unfinished"
	}
	return strings.ToLower(outcome)
}

// entryOut is crew changelog show --json.
type entryOut struct {
	Ref     string           `json:"ref"`
	Removed bool             `json:"removed"`
	Entry   changelog.Detail `json:"entry"`
}

func cmdChangelogShow(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags); err != nil {
		taskFail(err)
	}
	if len(pos) != 2 {
		taskFail(errors.New("crew changelog show <ref> <n>"))
	}
	f, items := readChangelogArg(pos[0])
	n := entryNumber(pos[1])
	e := mustEntryOf(f, n)
	out := entryOut{Ref: f.Ref, Removed: f.Removed != nil, Entry: f.DetailOf(e, items)}
	if jsonOutput {
		printJSON(out)
		return
	}
	fmt.Print(formatEntry(out))
}

// placeName is a session as a person reads it. Pure.
func placeName(session string) string {
	if session == changelog.Main {
		return "main session"
	}
	return "task " + session
}

// formatEntry is crew changelog show for a person or a session: what it came
// to, what changed, and the words it is made of. Pure.
func formatEntry(out entryOut) string {
	const at = "2006-01-02 15:04"
	e := out.Entry
	var b strings.Builder
	fmt.Fprintf(&b, "%s  %d  %s\n", out.Ref, e.N, e.Title)
	fmt.Fprintf(&b, "%s", stateWord(e.State, e.Outcome))
	if e.Done != nil {
		fmt.Fprintf(&b, " %s", e.Done.Local().Format("2006-01-02"))
	}
	b.WriteString("\n")
	if e.Summary != "" {
		fmt.Fprintf(&b, "\n%s\n", e.Summary)
	}
	if e.Continues != nil {
		fmt.Fprintf(&b, "\nContinues %d  %s\n", e.Continues.N, e.Continues.Title)
	}
	for _, l := range e.ContinuedBy {
		fmt.Fprintf(&b, "\nContinued in %d  %s\n", l.N, l.Title)
	}
	if len(e.Steps) > 0 {
		b.WriteString("\nWhat changed\n")
	}
	for _, s := range e.Steps {
		fmt.Fprintf(&b, "%s\t%s\t%s\n", s.At.Local().Format(at), s.Kind, s.Text)
	}
	if len(e.Items) > 0 {
		b.WriteString("\nRecorded\n")
	}
	for _, it := range e.Items {
		fmt.Fprintf(&b, "%d\t%s\t%s\t%s\t%s\n", it.Seq, it.At.Local().Format(at), placeName(it.Session), it.Kind, strings.Join(strings.Fields(it.Text), " "))
	}
	return b.String()
}

// foundOut is one result of crew changelog search --json.
type foundOut struct {
	Ref     string `json:"ref"`
	Key     string `json:"key"` // names a removed workstream's changelog to show
	Removed bool   `json:"removed"`
	changelog.View
	Match changelog.Match `json:"match"`
}

type searchOut struct {
	Scope   string     `json:"scope"` // workstream | project | all
	Results []foundOut `json:"results"`
	More    int        `json:"more"`
	Unread  []string   `json:"unreadable"`
}

const maxFound = 50

func cmdChangelogSearch(args []string) {
	const usage = "crew changelog search <words>… [--in=<ref>] [--project|--all]"
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "in", "project", "all"); err != nil {
		taskFail(err)
	}
	if len(pos) == 0 {
		taskFail(errors.New(usage))
	}
	_, project := flags["project"]
	_, all := flags["all"]
	if project && all {
		taskFail(errors.New("--project and --all: give one"))
	}
	in, given := lastFlag(flags, "in")
	if !given {
		in = hereRef()
	}
	if in == "" && !all {
		taskFail(errors.New("say where: --in=<ref>, or --all for every workstream"))
	}
	var ref workspace.Ref
	if in != "" {
		ref = changelogRef(in)
		f, _, err := workspace.ReadChangelog(ref)
		if err != nil && !project && !all {
			taskFail(err)
		}
		// A shell opened before a rename still has the old name.
		if err == nil {
			ref = changelogRef(f.Ref)
		}
	}
	out := searchOut{Scope: "workstream", Results: []foundOut{}}
	wants := func(r workspace.Ref) bool { return r == ref }
	switch {
	case all:
		out.Scope = "all"
		wants = func(workspace.Ref) bool { return true }
	case project:
		out.Scope = "project"
		wants = func(r workspace.Ref) bool { return r.Workspace == ref.Workspace }
	}
	found, unread := workspace.SearchChangelogs(pos, wants)
	out.Unread = unread
	slices.SortStableFunc(found, func(a, b workspace.SearchedChangelog) int {
		return searchRank(a.Ref, a.Removed, ref) - searchRank(b.Ref, b.Removed, ref)
	})
	for _, s := range found {
		for _, hit := range s.Found {
			if len(out.Results) == maxFound {
				out.More++
				continue
			}
			out.Results = append(out.Results, foundOut{Ref: s.Ref, Key: s.Key, Removed: s.Removed, View: s.File.ViewOf(hit.Entry, s.Items), Match: hit.Match})
		}
	}
	if jsonOutput {
		printJSON(out)
		return
	}
	for _, r := range out.Results {
		fmt.Println(foundRow(r))
	}
	if out.More > 0 {
		fmt.Fprintf(human, "%d more — add a word to narrow it\n", out.More)
	}
	if len(out.Results) == 0 {
		fmt.Fprintln(human, "Nothing matches")
	}
}

// searchRank puts the asker's own workstream first, then its project, then
// the rest; a removed one after those still here. Pure.
func searchRank(ref string, removed bool, here workspace.Ref) int {
	rank := 4
	switch {
	case ref == here.String():
		rank = 0
	case here.Workspace != "" && strings.HasPrefix(ref, here.Workspace+"/"):
		rank = 2
	}
	if removed {
		rank++
	}
	return rank
}

// foundRow is one line of crew changelog search: what to give show, the
// state, the title and where the words were. Pure.
func foundRow(r foundOut) string {
	name := r.Ref
	if r.Key != "" {
		name = r.Key
	}
	return strings.Join([]string{name, strconv.Itoa(r.N), stateWord(r.State, r.Outcome), r.Title, r.Match.Text}, "\t")
}

// changedOut is a correction's --json: the entry it left, and the undo's id.
type changedOut struct {
	Ref    string `json:"ref"`
	N      int    `json:"n"`
	Title  string `json:"title"`
	What   string `json:"what"`
	Change int    `json:"change"`
}

func correctOne(args []string, usage string, change func(*changelog.File, int) (*changelog.Entry, error)) {
	ref, rest := changelogArgs(args, 1, usage)
	n := entryNumber(rest[0])
	correctChangelog(ref, func(f *changelog.File, _ map[int]changelog.Item) (*changelog.Entry, error) { return change(f, n) })
}

func correctChangelog(ref workspace.Ref, change func(*changelog.File, map[int]changelog.Item) (*changelog.Entry, error)) {
	var out changedOut
	err := workspace.UpdateChangelog(ref, func(f *changelog.File, items map[int]changelog.Item) error {
		e, err := change(f, items)
		if err != nil {
			return err
		}
		out = changedOut{Ref: f.Ref, N: e.N, Title: e.Title, What: f.Undo.What, Change: f.Undo.ID}
		return nil
	})
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(out)
		return
	}
	fmt.Fprintf(human, "%s: %d %s (crew changelog undo %s)\n", out.What, out.N, out.Title, out.Ref)
}

func cmdChangelogDone(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "unfinished"); err != nil {
		taskFail(err)
	}
	if len(pos) != 2 {
		taskFail(errors.New("crew changelog done <ref> <n> [--unfinished]"))
	}
	_, isUnfinished := flags["unfinished"]
	n := entryNumber(pos[1])
	correctChangelog(changelogRef(pos[0]), func(f *changelog.File, _ map[int]changelog.Item) (*changelog.Entry, error) {
		if isUnfinished {
			return f.CloseUnfinished(n)
		}
		return f.MarkDone(n, time.Now())
	})
}

func cmdChangelogSplit(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "from"); err != nil {
		taskFail(err)
	}
	v, ok := lastFlag(flags, "from")
	item, err := strconv.Atoi(v)
	if len(pos) != 2 || !ok || err != nil {
		taskFail(errors.New("crew changelog split <ref> <n> --from=<item> (the numbers under Recorded in crew changelog show)"))
	}
	n := entryNumber(pos[1])
	correctChangelog(changelogRef(pos[0]), func(f *changelog.File, items map[int]changelog.Item) (*changelog.Entry, error) {
		return f.Split(n, item, items)
	})
}

func cmdChangelogUndo(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "change"); err != nil {
		taskFail(err)
	}
	if len(pos) != 1 {
		taskFail(errors.New("crew changelog undo <ref> [--change=<id>]"))
	}
	id := 0
	if v, ok := lastFlag(flags, "change"); ok {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			taskFail(fmt.Errorf("--change is a number: %s", v))
		}
		id = n
	}
	var what string
	err := workspace.UpdateChangelog(changelogRef(pos[0]), func(f *changelog.File, _ map[int]changelog.Item) (err error) {
		what, err = f.TakeBack(id)
		return err
	})
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(map[string]string{"undone": what})
		return
	}
	fmt.Fprintf(human, "Undone: %s\n", what)
}

func cmdChangelogRm(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "yes"); err != nil {
		taskFail(err)
	}
	if len(pos) != 1 && len(pos) != 2 {
		taskFail(errors.New("crew changelog rm <ref> [<n>] [--yes]"))
	}
	f, _ := readChangelogArg(pos[0])
	archived := changelog.IsArchived(pos[0])
	what := fmt.Sprintf("%s's whole changelog, %s", f.Ref, words.CountOf(len(f.Entries), "entry", "entries"))
	n := 0
	if len(pos) == 2 {
		n = entryNumber(pos[1])
		e := mustEntryOf(f, n)
		what = fmt.Sprintf("entry %d of %s, %s", n, f.Ref, e.Title)
	}
	if _, ok := flags["yes"]; !ok {
		taskFail(fmt.Errorf("this deletes %s, with what was recorded for it, and cannot be undone — add --yes", what))
	}
	var err error
	switch {
	case archived && n != 0:
		err = workspace.RemoveArchivedEntry(pos[0], n)
	case archived:
		err = changelog.RemoveAll(pos[0])
	case n != 0:
		err = workspace.RemoveChangelogEntry(changelogRef(pos[0]), n)
	default:
		err = workspace.RemoveChangelog(changelogRef(pos[0]))
	}
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(map[string]string{"removed": what})
		return
	}
	fmt.Fprintf(human, "Deleted %s\n", what)
}

// earlierOut is crew changelog backfill --json.
type earlierOut struct {
	Ref     string `json:"ref"`
	Started bool   `json:"started"`
	// Conversations are those the changelog does not have, the oldest first.
	Conversations []earlierRow `json:"conversations"`
}

type earlierRow struct {
	Conversation string    `json:"conversation"`
	Session      string    `json:"session"`
	From         time.Time `json:"from"`
	To           time.Time `json:"to"`
	Bytes        int64     `json:"bytes"`
}

// readSince reads --since: a day, or how many days ago. Pure.
func readSince(v string, now time.Time) (time.Time, error) {
	if days, ok := strings.CutSuffix(v, "d"); ok {
		if n, err := strconv.Atoi(days); err == nil && n > 0 {
			return now.AddDate(0, 0, -n), nil
		}
	}
	if day, err := time.ParseInLocation("2006-01-02", v, now.Location()); err == nil {
		return day, nil
	}
	return time.Time{}, fmt.Errorf("--since is a day (2026-03-02) or a number of days (30d), not '%s'", v)
}

func cmdChangelogBackfill(args []string) {
	pos, flags := taskArgs(args)
	if err := checkFlags(flags, "since", "dry-run", "stop"); err != nil {
		taskFail(err)
	}
	_, stop := flags["stop"]
	_, dryRun := flags["dry-run"]
	since, given := lastFlag(flags, "since")
	if len(pos) != 1 || (stop && (dryRun || given)) {
		taskFail(errors.New("crew changelog backfill <ref> [--since=<date|30d>] [--dry-run|--stop]"))
	}
	ref := changelogRef(pos[0])
	if stop {
		n, err := workspace.StopEarlier(ref)
		if err != nil {
			taskFail(err)
		}
		if jsonOutput {
			printJSON(map[string]int{"left": n})
			return
		}
		fmt.Fprintf(human, "Stopped: %s left unread\n", words.CountOf(n, "conversation", "conversations"))
		return
	}
	var from time.Time
	if given {
		var err error
		if from, err = readSince(since, time.Now()); err != nil {
			taskFail(err)
		}
	}
	look := workspace.AskEarlier
	if dryRun {
		look = workspace.EarlierConversations
	}
	found, err := look(ref, from)
	if err != nil {
		taskFail(err)
	}
	out := earlierOut{Ref: ref.String(), Started: !dryRun && len(found) > 0, Conversations: []earlierRow{}}
	for _, p := range found {
		out.Conversations = append(out.Conversations, earlierRow{Conversation: p.Conversation, Session: p.Session, From: p.From, To: p.To, Bytes: p.Bytes})
	}
	if jsonOutput {
		printJSON(out)
		return
	}
	for _, c := range out.Conversations {
		fmt.Println(strings.Join([]string{placeName(c.Session), c.From.Local().Format("2006-01-02 15:04"), c.To.Local().Format("2006-01-02 15:04"), c.Conversation}, "\t"))
	}
	count := words.CountOf(len(found), "earlier conversation", "earlier conversations")
	switch {
	case len(found) == 0:
		fmt.Fprintln(human, "No earlier conversations")
	case dryRun:
		fmt.Fprintf(human, "%s to read (crew changelog backfill %s)\n", count, ref)
	default:
		fmt.Fprintf(human, "%s: crew's server reads them while it runs, one after the other (crew changelog ls %s)\n", count, ref)
	}
}

// noChangelogCode is what _record exits with when the workstream is gone:
// the server drops what it held instead of trying again.
const noChangelogCode = 3

// staleCode is _write's when the entry changed while it was being summed up:
// the next look reads it as it is now. Any other failure is worth a wait.
const staleCode = 4

func hiddenFail(err error) {
	if errors.Is(err, workspace.ErrNoChangelogHere) {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(noChangelogCode)
	}
	if errors.Is(err, changelog.ErrStale) {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(staleCode)
	}
	taskFail(err)
}

func sessionArg(args []string) workspace.TaskRef {
	if len(args) != 1 {
		taskFail(errors.New("name one session: <ref>[#<n>]"))
	}
	tr, err := workspace.ParseTaskRef(args[0], false)
	if err != nil {
		taskFail(err)
	}
	return tr
}

func cmdChangelogRecord(args []string) {
	tr := sessionArg(args)
	var b changelog.Batch
	if err := json.NewDecoder(os.Stdin).Decode(&b); err != nil {
		taskFail(fmt.Errorf("what happened is JSON on stdin: %w", err))
	}
	if err := b.Validate(); err != nil {
		taskFail(err)
	}
	brief, err := workspace.RecordChangelog(tr, b)
	if err != nil {
		hiddenFail(err)
	}
	printJSON(brief)
}

func cmdChangelogBrief(args []string) {
	tr := sessionArg(args)
	f, _, err := workspace.Changelog(tr.Ref)
	if err != nil {
		hiddenFail(err)
	}
	printJSON(f.BriefFor(changelog.SessionKey(tr.N)))
}

func cmdChangelogWrite(args []string) {
	if len(args) != 2 {
		taskFail(errors.New("crew changelog _write <ref> <n>"))
	}
	var w changelog.WriteUp
	if err := json.NewDecoder(os.Stdin).Decode(&w); err != nil {
		taskFail(fmt.Errorf("a write-up is JSON on stdin: %w", err))
	}
	n := entryNumber(args[1])
	err := workspace.UpdateChangelog(changelogRef(args[0]), func(f *changelog.File, items map[int]changelog.Item) error {
		_, err := f.ApplyWriteUp(n, w, items)
		return err
	})
	if err != nil {
		hiddenFail(err)
	}
	printJSON(map[string]bool{"ok": true})
}

func cmdChangelogImport(args []string) {
	if len(args) != 1 {
		taskFail(errors.New("crew changelog _import <ref>"))
	}
	var in changelog.Imported
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		taskFail(fmt.Errorf("what a conversation came to is JSON on stdin: %w", err))
	}
	err := workspace.UpdateChangelog(changelogRef(args[0]), func(f *changelog.File, _ map[int]changelog.Item) error {
		return f.Import(in)
	})
	if err != nil {
		hiddenFail(err)
	}
	printJSON(map[string]bool{"ok": true})
}

func cmdChangelogPaused(args []string) {
	reason := ""
	if len(args) == 1 {
		reason = args[0]
	}
	if reason != "" && !slices.Contains(changelog.PausedReasons, reason) {
		taskFail(fmt.Errorf("'%s' is not one of %s", reason, strings.Join(changelog.PausedReasons, ", ")))
	}
	if err := changelog.SetPaused(reason, time.Now()); err != nil {
		taskFail(err)
	}
	printJSON(map[string]bool{"ok": true})
}
