package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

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
