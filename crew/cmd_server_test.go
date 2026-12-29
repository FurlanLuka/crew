package main

import (
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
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

func TestRemovedServerSub(t *testing.T) {
	for sub, want := range map[string]string{
		"discord": "token, in ~/.config/crew-voiceos/discord.key",
		"notes":   "on the main, in ~/.crew/voiceos/notes",
		"nope":    "",
	} {
		if got := removedServerSub(sub); (want == "") != (got == "") || !strings.Contains(got, want) {
			t.Errorf("removedServerSub(%s) = %q", sub, got)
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
