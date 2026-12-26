package main

import (
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/voice"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

var updateGolden = flag.Bool("update-golden", false, "rewrite voiceos/testdata from crew's own JSON shapes")

// The server parses `crew ls worktrees --json` and `crew show <ref> --json`.
// These goldens are the contract: crew writes them here, the TypeScript
// adapter spec parses the same files, so a renamed field fails one side.
func checkGolden(t *testing.T, name string, v any) {
	t.Helper()
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	data = append(data, '\n')
	path := filepath.Join("..", "voiceos", "testdata", name)
	if *updateGolden {
		if err := os.WriteFile(path, data, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v (run go test -run Golden -update-golden)", path, err)
	}
	if string(want) != string(data) {
		t.Errorf("%s drifted from crew's JSON shape.\nwant:\n%s\ngot:\n%s", name, want, data)
	}
}

// Rows come from the same functions the commands print, not hand-built structs.
func TestVoiceGoldenLsWorktrees(t *testing.T) {
	prev := config.WorkspacesDir
	config.WorkspacesDir = "/w"
	t.Cleanup(func() { config.WorkspacesDir = prev })

	checkGolden(t, "ls-worktrees.json", []worktreeOut{
		worktreeJSONRow(workspace.Ref{Workspace: "store-front", Worktree: "main"}, true, false),
		worktreeJSONRow(workspace.Ref{Workspace: "store-front", Worktree: "wrk1"}, false, false),
		worktreeJSONRow(workspace.Ref{Workspace: "check", Worktree: "checkout-api"}, false, false),
	})
}

func TestVoiceGoldenShow(t *testing.T) {
	res := &workspace.Resolved{Projects: []workspace.ResolvedProject{
		{Name: "store-api", Path: "/w/store-front/main/store-api"},
		{Name: "checkout-api", Path: "/w/store-front/main/checkout-api"},
	}}
	checkGolden(t, "show-worktree.json", showRows(res))
}

// restart --help used to restart the server.
func TestServerHelpAsked(t *testing.T) {
	for _, tt := range []struct {
		args  []string
		want  string
		asked bool
	}{
		{[]string{"restart", "--help"}, "server restart", true},
		{[]string{"stop", "-h"}, "server stop", true},
		{[]string{"dev", "push", "--help"}, "server dev push", true},
		{[]string{"phones", "rm", "abc", "--help"}, "server phones rm", true},
		{[]string{"--help"}, "server", true},
		{[]string{"restart", "--no-open"}, "", false},
		{[]string{"_restart", "--help"}, "", false},
		{[]string{"machines", "run", "--help"}, "server machines run", true},
		{[]string{"machines", "run", "vm1", "--", "rm", "--help"}, "", false},
		{[]string{"machines", "run", "vm1", "--", "run", "store-front/main", "store-api", "--", "psql", "-h", "localhost"}, "", false},
		{nil, "", false},
	} {
		path, asked := serverHelpAsked(tt.args)
		if got := strings.Join(path, " "); got != tt.want || asked != tt.asked {
			t.Errorf("serverHelpAsked(%v) = %q, %v; want %q, %v", tt.args, got, asked, tt.want, tt.asked)
		}
	}
}

func TestBrowserOpener(t *testing.T) {
	cases := map[string]string{"darwin": "open", "linux": "xdg-open"}
	for goos, want := range cases {
		if got := browserOpener(goos); got != want {
			t.Errorf("browserOpener(%q) = %q, want %q", goos, got, want)
		}
	}
}

func TestParseDiscordSetupArgs(t *testing.T) {
	opts, userGiven, err := parseDiscordSetupArgs([]string{"--guild=155", "--channel=Voice OS", "--user=226", "--text-channel= #general "})
	if err != nil {
		t.Fatal(err)
	}
	if opts.Guild != "155" || opts.Channel != "Voice OS" || opts.TextChannel != "#general" || !userGiven {
		t.Errorf("opts %+v, user given %v", opts, userGiven)
	}
	if _, userGiven, _ := parseDiscordSetupArgs([]string{"--guild=155"}); userGiven {
		t.Error("--user noted when it was not passed")
	}
	if _, _, err := parseDiscordSetupArgs([]string{"--token=x"}); err == nil {
		t.Error("an unknown flag was accepted")
	}
}

func TestChooseDiscordToken(t *testing.T) {
	cases := []struct {
		name, entered, saved, want string
		ok                         bool
	}{
		{"entered wins", "  new-token\n", "old-token", "new-token", true},
		{"entered with nothing saved", "new-token", "", "new-token", true},
		{"blank keeps saved", " \n", "old-token", "old-token", true},
		{"empty keeps saved", "", "old-token", "old-token", true},
		{"both blank", " \n", "", "", false},
	}
	for _, c := range cases {
		got, ok := chooseDiscordToken(c.entered, c.saved)
		if got != c.want || ok != c.ok {
			t.Errorf("%s: chooseDiscordToken(%q, %q) = %q, %v; want %q, %v", c.name, c.entered, c.saved, got, ok, c.want, c.ok)
		}
	}
}

// A browser opens only for a person at this machine's screen.
func TestShouldOpenBrowser(t *testing.T) {
	mac := openEnv{Requested: true, StdoutTTY: true, GOOS: "darwin"}
	cases := []struct {
		name string
		env  func(openEnv) openEnv
		want bool
	}{
		{"a terminal on a Mac", func(e openEnv) openEnv { return e }, true},
		{"no terminal", func(e openEnv) openEnv { e.StdoutTTY = false; return e }, false},
		{"--json", func(e openEnv) openEnv { e.JSON = true; return e }, false},
		{"--no-open", func(e openEnv) openEnv { e.Requested = false; return e }, false},
		{"over SSH", func(e openEnv) openEnv { e.SSH = true; return e }, false},
		{"linux, no display", func(e openEnv) openEnv { e.GOOS = "linux"; return e }, false},
		{"linux with X11 or Wayland", func(e openEnv) openEnv { e.GOOS = "linux"; e.Display = true; return e }, true},
		{"linux display over SSH", func(e openEnv) openEnv { e.GOOS = "linux"; e.Display = true; e.SSH = true; return e }, false},
	}
	for _, c := range cases {
		if got := shouldOpenBrowser(c.env(mac)); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// Bare crew needs tmux and nothing else: a missing claude is the page's to
// say, when a session cannot start.
func TestBareRequirements(t *testing.T) {
	both := []voice.Requirement{{Name: "tmux"}, {Name: "claude"}}
	if got := bareRequirements(both); len(got) != 1 || got[0].Name != "tmux" {
		t.Errorf("bare = %+v", got)
	}
	if got := bareRequirements([]voice.Requirement{{Name: "claude"}}); len(got) != 0 {
		t.Errorf("claude alone must not stop bare crew: %+v", got)
	}
}

// Over SSH the localhost link is the wrong machine's: the proxy link whenever
// the proxy reaches the server (a domain set or the automatic nip.io one),
// the tunnel otherwise.
func TestServerLinkLines(t *testing.T) {
	st := voice.Status{Port: 7300, LocalhostURL: "http://localhost:7300/login?token=T", URL: "https://voice--os.dev.example.com/login?token=T"}
	if got := strings.Join(serverLinkLines(st, false, true, "box"), "\n"); got != "crew is running: http://localhost:7300/login?token=T" {
		t.Errorf("local: %q", got)
	}
	if got := strings.Join(serverLinkLines(st, true, true, "box"), "\n"); got != "crew is running: https://voice--os.dev.example.com/login?token=T" {
		t.Errorf("ssh, the proxy reaches it: %q", got)
	}
	want := "crew is running on this machine, port 7300. From your computer:\n  ssh -L 7300:localhost:7300 box\nthen open http://localhost:7300/login?token=T"
	if got := strings.Join(serverLinkLines(st, true, false, "box"), "\n"); got != want {
		t.Errorf("ssh, the proxy does not reach it:\n%s\nwant\n%s", got, want)
	}
	if got := serverLinkLines(st, true, false, ""); !strings.Contains(got[1], "ssh -L 7300:localhost:7300 <this machine>") {
		t.Errorf("no ssh_host: %q", got[1])
	}
}

// The alias note is for a person: never on a pipe, never for the hidden
// forms another process runs (voice _attach's stdout is the link alone).
func TestShowAliasNote(t *testing.T) {
	for _, tt := range []struct {
		tty  bool
		args []string
		want bool
	}{
		{true, nil, true},
		{true, []string{"status"}, true},
		{false, []string{"status"}, false},
		{true, []string{"_attach"}, false},
		{true, []string{"_restart"}, false},
		{false, []string{"machines", "ls"}, false},
	} {
		if got := showAliasNote(tt.tty, tt.args); got != tt.want {
			t.Errorf("showAliasNote(%v, %v) = %v", tt.tty, tt.args, got)
		}
	}
}

// Bare crew server is its status; bare crew voice still starts it, as it
// always did; flags alone keep the bare meaning.
func TestServerSub(t *testing.T) {
	for _, tt := range []struct {
		args       []string
		bare, want string
		rest       int
	}{
		{nil, "status", "status", 0},
		{nil, "start", "start", 0},
		{[]string{"--no-open"}, "start", "start", 1},
		{[]string{"stop"}, "start", "stop", 0},
		{[]string{"keys", "set", "soniox"}, "status", "keys", 2},
		{[]string{"_attach"}, "start", "_attach", 0},
	} {
		sub, rest := serverSub(tt.args, tt.bare)
		if sub != tt.want || len(rest) != tt.rest {
			t.Errorf("serverSub(%v, %s) = %s %v", tt.args, tt.bare, sub, rest)
		}
	}
}

func TestParseChatAddArgs(t *testing.T) {
	dir, name, err := parseChatAddArgs([]string{"--dir=~/notes", "--name=Weekly notes"})
	if err != nil || dir != "~/notes" || name != "Weekly notes" {
		t.Errorf("%q %q %v", dir, name, err)
	}
	if _, _, err := parseChatAddArgs([]string{"notes"}); err == nil {
		t.Error("a bare argument accepted")
	}
}

func TestParseDiscordSendArgs(t *testing.T) {
	msg, hasText, err := parseDiscordSendArgs([]string{"--file=a.png", "--text=hi", "--file= b.txt "})
	if err != nil || !hasText || msg.Text != "hi" || strings.Join(msg.Files, ",") != "a.png,b.txt" {
		t.Errorf("got %+v %v %v", msg, hasText, err)
	}
	// --text= with nothing after it is still given: stdin is not read for it.
	if _, hasText, err := parseDiscordSendArgs([]string{"--text="}); err != nil || !hasText {
		t.Errorf("an empty --text: %v %v", hasText, err)
	}
	if _, hasText, _ := parseDiscordSendArgs([]string{"--file=a.png"}); hasText {
		t.Error("no --text read as given")
	}
	for _, bad := range [][]string{{"--file="}, {"--to=general"}, {"hello"}} {
		if _, _, err := parseDiscordSendArgs(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}

// The relay's argv and stage ids, as the server's allowlist checks them: one shared fixture.
func TestDiscordSendSharedFixture(t *testing.T) {
	data, err := os.ReadFile("../voiceos/test/fixtures/shared/discord-send.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Send, Status     []string
		Allowed, Refused [][]string
		SendWaitMs       int64 `json:"send_wait_ms"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	if got := voice.DiscordSendQuery("0123456789abcdef", true); !reflect.DeepEqual(got, fixture.Send) {
		t.Errorf("send query %v, fixture %v", got, fixture.Send)
	}
	// The remote's crew outwaits its daemon, which outwaits the main running crew.
	if voice.DiscordSendWait.Milliseconds() <= fixture.SendWaitMs {
		t.Errorf("DiscordSendWait %v is not past the daemon's %d ms", voice.DiscordSendWait, fixture.SendWaitMs)
	}
	if got := voice.DiscordStatusQuery(); !reflect.DeepEqual(got, fixture.Status) {
		t.Errorf("status query %v, fixture %v", got, fixture.Status)
	}
	// --json is stripped before crew parses; the main's link adds --source.
	withoutJSON := func(args []string) []string {
		kept := []string{}
		for _, a := range args {
			if a != "--json" {
				kept = append(kept, a)
			}
		}
		return kept
	}
	for _, args := range fixture.Allowed {
		for _, sourced := range [][]string{withoutJSON(args), append(withoutJSON(args), "--source=vm1")} {
			if id, _, err := parseDiscordSendStagedArgs(sourced); err != nil || id != args[0] {
				t.Errorf("%v: %q %v", sourced, id, err)
			}
		}
	}
	for _, args := range fixture.Refused {
		// A --source the remote wrote is the allowlist's to refuse; crew takes the one the link adds.
		if len(args) == 2 && strings.HasPrefix(args[1], "--source=") {
			continue
		}
		if _, _, err := parseDiscordSendStagedArgs(withoutJSON(args)); err == nil {
			t.Errorf("%v: want refused", args)
		}
	}
	for _, source := range []string{"--source=main", "--source=", "--source=VM 1", "vm1"} {
		if _, _, err := parseDiscordSendStagedArgs([]string{"0123456789abcdef", source}); err == nil {
			t.Errorf("%q: want refused", source)
		}
	}
	if _, source, err := parseDiscordSendStagedArgs([]string{"0123456789abcdef", "--source=vm1"}); err != nil || source != "vm1" {
		t.Errorf("source %q %v", source, err)
	}
}

func TestReadsStdin(t *testing.T) {
	for _, c := range []struct {
		hasText    bool
		files      int
		isTerminal bool
		want       bool
	}{
		{false, 0, false, true},
		{false, 1, false, false},
		{true, 0, false, false},
		{false, 0, true, false},
	} {
		if got := readsStdin(c.hasText, c.files, c.isTerminal); got != c.want {
			t.Errorf("%+v → %v", c, got)
		}
	}
}
