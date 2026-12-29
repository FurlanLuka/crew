package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// changelogFixture is what crew's server hands over, read by its tests too.
type changelogFixture struct {
	Main    json.RawMessage `json:"main"`
	Task    json.RawMessage `json:"task"`
	MovedOn json.RawMessage `json:"moved_on"`
	WriteUp json.RawMessage `json:"write_up"`
	Import  json.RawMessage `json:"imported"`
	Exit    struct {
		Gone  int `json:"gone"`
		Stale int `json:"stale"`
	} `json:"exit_codes"`
}

func readChangelogFixture(t *testing.T) changelogFixture {
	t.Helper()
	data, err := os.ReadFile("../voiceos/test/fixtures/shared/changelog-session.json")
	if err != nil {
		t.Fatal(err)
	}
	var f changelogFixture
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	// A field crew does not know would be lost without a word.
	for _, raw := range []json.RawMessage{f.Main, f.Task, f.MovedOn} {
		strict(t, raw, &changelog.Batch{})
	}
	strict(t, f.WriteUp, &changelog.WriteUp{})
	strict(t, f.Import, &changelog.Imported{})
	return f
}

func strict(t *testing.T, raw json.RawMessage, into any) {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		t.Fatalf("%v in %s", err, raw)
	}
}

func runChangelog(t *testing.T, stdin any, args ...string) string {
	t.Helper()
	if stdin != nil {
		withStdin(t, stdin)
	}
	prev := jsonOutput
	jsonOutput = true
	defer func() { jsonOutput = prev }()
	out, _ := runCLI(t, append([]string{"changelog"}, args...), cmdChangelog)
	return out
}

func changelogStream(t *testing.T) workspace.Ref {
	t.Helper()
	dir := cliConfig(t)
	ref := workspace.Ref{Workspace: "store-front", Worktree: "main"}
	if err := workspace.AddWorkstream(ref, workspace.WorkstreamSpec{Dir: dir}, workspace.CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := workspace.AddTask(ref, workspace.NewTask{Title: "Retry"}); err != nil {
		t.Fatal(err)
	}
	return ref
}

// The whole way through the binary: what the server records comes out as what
// the page and the write-ups read.
func TestGoldenChangelog(t *testing.T) {
	ref := changelogStream(t).String()
	fx := readChangelogFixture(t)
	raw := func(s string) json.RawMessage { return json.RawMessage(s) }

	runChangelog(t, fx.Main, "_record", ref)
	runChangelog(t, fx.Task, "_record", ref+"#1")
	checkGolden(t, "changelog-brief.json", raw(runChangelog(t, fx.MovedOn, "_record", ref)))
	checkGolden(t, "changelog-due.json", raw(runChangelog(t, nil, "_due")))
	runChangelog(t, fx.WriteUp, "_write", ref, "1")
	runChangelog(t, nil, "_paused", "limit")
	checkGolden(t, "changelog-ls.json", raw(runChangelog(t, nil, "ls", ref)))
	checkGolden(t, "changelog-show.json", raw(runChangelog(t, nil, "show", ref, "1")))
	checkGolden(t, "changelog-search.json", raw(runChangelog(t, nil, "search", "alert", "phone", "--in="+ref, "--project")))
	checkGolden(t, "changelog-changed.json", raw(runChangelog(t, nil, "rename", ref, "2", "Retry button fixed")))
}

// keepConversation puts one of Claude Code's own files where it keeps those
// of a workstream's main session.
func keepConversation(t *testing.T, ref workspace.Ref, id, from string, to time.Time) {
	t.Helper()
	prev := config.ClaudeConfigDir
	if !strings.HasPrefix(prev, config.ConfigDir) {
		config.ClaudeConfigDir = filepath.Join(config.ConfigDir, "claude")
		t.Cleanup(func() { config.ClaudeConfigDir = prev })
	}
	// The developer's own folder, which had conversations before crew did.
	ws, err := workspace.Load(ref.Workspace)
	if err != nil {
		t.Fatal(err)
	}
	dir := ws.Worktrees[0].Dir
	name := strings.Map(func(r rune) rune {
		if r < 128 && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
			return r
		}
		return '-'
	}, dir)
	path := filepath.Join(config.ClaudeConfigDir, "projects", name, id+".jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	line := fmt.Sprintf(`{"type":"user","cwd":%q,"timestamp":%q}`+"\n", dir, from)
	if err := os.WriteFile(path, []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, to, to); err != nil {
		t.Fatal(err)
	}
}

// A removed workstream's changelog is read-only but for this: its words can go.
func TestChangelogRm_OfARemovedWorkstream(t *testing.T) {
	ref := changelogStream(t)
	fx := readChangelogFixture(t)
	runChangelog(t, fx.Main, "_record", ref.String())
	if err := workspace.RemoveWorktree(ref.Workspace, ref.Worktree); err != nil {
		t.Fatal(err)
	}
	var found struct {
		Results []struct{ Key string }
	}
	search := func() int {
		if err := json.Unmarshal([]byte(runChangelog(t, nil, "search", "phone", "--all")), &found); err != nil {
			t.Fatal(err)
		}
		return len(found.Results)
	}
	if search() != 1 || !strings.Contains(found.Results[0].Key, "~") {
		t.Fatalf("%+v", found)
	}
	runChangelog(t, nil, "rm", found.Results[0].Key, "1", "--yes")
	if n := search(); n != 0 {
		t.Fatalf("still found: %d", n)
	}
}

func TestGoldenChangelogBackfill(t *testing.T) {
	ref := changelogStream(t)
	fx := readChangelogFixture(t)
	day := func(s string) time.Time {
		at, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatal(err)
		}
		return at
	}
	keepConversation(t, ref, "c0de-0", "2026-11-20T08:00:00Z", day("2026-11-20T10:00:00Z"))
	// The one being recorded, begun before the changelog was.
	keepConversation(t, ref, "c0de-1", "2026-11-30T08:00:00Z", day("2026-12-01T09:42:00Z"))
	// Recorded from its first words.
	keepConversation(t, ref, "c0de-3", "2026-12-01T10:05:00.300Z", day("2026-12-01T10:06:00Z"))
	runChangelog(t, fx.Main, "_record", ref.String())
	runChangelog(t, json.RawMessage(strings.ReplaceAll(string(fx.MovedOn), "c0de-1", "c0de-3")), "_record", ref.String())

	// Sizes, moments and paths are this run's own: put to fixed ones.
	read := func(into any, args ...string) {
		if err := json.Unmarshal([]byte(runChangelog(t, nil, args...)), into); err != nil {
			t.Fatal(err)
		}
	}
	var earlier earlierOut
	read(&earlier, "backfill", ref.String(), "--dry-run")
	for i := range earlier.Conversations {
		earlier.Conversations[i].Bytes = 2048
	}
	checkGolden(t, "changelog-backfill.json", earlier)
	runChangelog(t, nil, "backfill", ref.String())
	due := func() (out workspace.ChangelogWork) {
		read(&out, "_due")
		return out
	}
	if past := due().Past; len(past) != 1 || past[0].Conversation != "c0de-0" || past[0].Until.IsZero() {
		t.Fatalf("%+v", past)
	}
	runChangelog(t, fx.Import, "_import", ref.String())
	past := due().Past
	if len(past) != 1 || past[0].Conversation != "c0de-1" || !past[0].Until.Equal(day("2026-12-01T09:30:00Z")) {
		t.Fatalf("%+v", past)
	}
	past[0].Path, past[0].Bytes = "/home/dev/.claude/projects/-shop/c0de-1.jsonl", 2048
	checkGolden(t, "changelog-past.json", past)
	var list changelogOut
	read(&list, "ls", ref.String())
	list.Backfill.At = day("2026-12-01T11:00:00Z")
	checkGolden(t, "changelog-ls-backfill.json", list)
}

func TestReadSince(t *testing.T) {
	now := time.Date(2026, 3, 31, 15, 0, 0, 0, time.UTC)
	for in, want := range map[string]string{"30d": "2026-03-01T15:00", "2026-03-02": "2026-03-02T00:00", "0d": "", "-3d": "", "march": "", "": ""} {
		got, err := readSince(in, now)
		if (err != nil) != (want == "") || (err == nil && got.Format("2006-01-02T15:04") != want) {
			t.Errorf("%q: %v, %v, want %q", in, got, err, want)
		}
	}
}

func TestChangelogText(t *testing.T) {
	ref := changelogStream(t).String()
	fx := readChangelogFixture(t)
	runChangelog(t, fx.Main, "_record", ref)
	runChangelog(t, fx.MovedOn, "_record", ref)
	runChangelog(t, fx.WriteUp, "_write", ref, "1")
	t.Setenv("CREW_REF", ref)
	text := func(args ...string) string {
		out, said := runCLI(t, append([]string{"changelog"}, args...), cmdChangelog)
		return out + said
	}
	if got, want := text("ls"), "2\tin progress\t2026-12-01\tSettings page\n1\tmerged\t2026-12-01\tPhone alerts for asks\n"; got != want {
		t.Errorf("ls: %q", got)
	}
	if got, want := text("search", "swallowed", "--all"), "Nothing matches\n"; got != want {
		t.Errorf("search: %q", got)
	}
	if got, want := text("search", "alerts"), ref+"\t1\tmerged\tPhone alerts for asks\tPhone alerts for asks\n"; got != want {
		t.Errorf("search: %q", got)
	}
	if got, want := text("done", ref, "E2"), "Marked as done: 2 Settings page (crew changelog undo "+ref+")\n"; got != want {
		t.Errorf("done: %q", got)
	}
	if got, want := text("undo", ref), "Undone: Marked as done\n"; got != want {
		t.Errorf("undo: %q", got)
	}
	for _, tt := range []struct{ args, want string }{
		{"done " + ref + " 2 --unfinished", "Closed as unfinished: 2 Settings page"},
		{"ls", "unfinished\t2026-12-01\tSettings page"},
		{"undo " + ref, "Undone: Closed as unfinished"},
		{"ls", "2\tin progress\t"},
		{"split " + ref + " 1 --from=3", "Split: 3 "},
		{"join " + ref + " 3 1", "Joined: 1 Phone alerts for asks"},
		{"continue " + ref + " 1", "Continued: 4 Phone alerts for asks"},
		{"show " + ref + " 4", "Continues 1  Phone alerts for asks"},
		{"unlink " + ref + " 4", "Link removed: 4 "},
		{"add " + ref + " Sounds", "Added: 5 Sounds"},
	} {
		if got := text(strings.Fields(tt.args)...); !strings.Contains(got, tt.want) {
			t.Errorf("%s: %q, want %q in it", tt.args, got, tt.want)
		}
	}
	if got := text("show", ref, "1"); !strings.Contains(got, "\nWhat changed\n") || !strings.Contains(got, "\tmain session\tmerged\t#121 Alerts for asks\n") {
		t.Errorf("show: %q", got)
	}
}

// crew's server drops what it held for a workstream that is gone, and soon asks
// again for an entry that changed: it tells them apart by the exit code alone.
func TestChangelog_ExitCodesTheServerReads(t *testing.T) {
	if args := os.Getenv("CREW_TEST_CHANGELOG"); args != "" {
		config.Init()
		os.Args = append([]string{"crew", "changelog"}, strings.Fields(args)...)
		cmdChangelog()
		return
	}

	home := t.TempDir()
	changelogStream(t)
	fx := readChangelogFixture(t)
	runChangelog(t, fx.Main, "_record", "store-front/main")
	if err := os.CopyFS(filepath.Join(home, ".crew"), os.DirFS(config.ConfigDir)); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		args  string
		stdin json.RawMessage
		want  int
	}{
		{"_record store-front/gone", fx.Main, fx.Exit.Gone},
		{"_write store-front/gone 1", fx.WriteUp, fx.Exit.Gone},
		{"_write store-front/main 1", json.RawMessage(`{"rev": 9}`), fx.Exit.Stale},
		{"_write store-front/main 9", fx.WriteUp, fx.Exit.Stale},
		{"_write store-front/main 1", json.RawMessage(`{`), 1},
		{"_import store-front/main", fx.Import, fx.Exit.Stale},
	} {
		cmd := exec.Command(os.Args[0], "-test.run=^TestChangelog_ExitCodesTheServerReads$")
		cmd.Env = append(os.Environ(), "CREW_TEST_CHANGELOG="+tt.args, "HOME="+home)
		cmd.Stdin = bytes.NewReader(tt.stdin)
		var exit *exec.ExitError
		if err := cmd.Run(); !errors.As(err, &exit) || exit.ExitCode() != tt.want {
			t.Errorf("%s: %v, want exit %d", tt.args, err, tt.want)
		}
	}
}

func TestListNotes(t *testing.T) {
	some := []changelog.View{{N: 1}}
	for name, tt := range map[string]struct {
		out  changelogOut
		want string
	}{
		"entries":             {changelogOut{Entries: some}, ""},
		"none":                {changelogOut{}, "Nothing here yet"},
		"reading":             {changelogOut{Backfill: &backfillOut{Total: 12, Read: 3, Failed: 1, Left: 8}}, "Reading earlier conversations: 3 of 12 read, 1 could not be"},
		"read":                {changelogOut{Entries: some, Backfill: &backfillOut{Total: 2, Read: 2}}, ""},
		"summaries that wait": {changelogOut{Entries: some, Paused: "missing"}, "Summaries wait: there is no Claude Code on this machine"},
	} {
		if got := strings.Join(listNotes(tt.out), "|"); got != tt.want {
			t.Errorf("%s: %q", name, got)
		}
	}
	for _, reason := range changelog.PausedReasons {
		if pausedWords[reason] == "" {
			t.Errorf("no words for %s", reason)
		}
	}
}

// A shell opened before a rename searches under the old name.
func TestChangelogSearch_ByAnOldName(t *testing.T) {
	ref := changelogStream(t)
	runChangelog(t, readChangelogFixture(t).Main, "_record", ref.String())
	if _, _, err := workspace.RenameWorktree(ref, "web"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CREW_REF", ref.String())
	if got := runChangelog(t, nil, "search", "phone"); !strings.Contains(got, `"store-front/web"`) {
		t.Fatal(got)
	}
}

// What could not be read counts while Claude Code still has it.
func TestToBackfillOut_OnlyWhatIsStillThere(t *testing.T) {
	there := filepath.Join(t.TempDir(), "c.jsonl")
	if err := os.WriteFile(there, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	f := &changelog.File{Backfill: &changelog.Backfill{Failed: 2}, PastFailed: []changelog.Past{{Path: there}, {Path: there + ".gone"}}}
	if out := toBackfillOut(f); out.Unreadable != 1 || out.Failed != 2 {
		t.Fatalf("%+v", out)
	}
}
