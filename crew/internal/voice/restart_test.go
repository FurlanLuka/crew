package voice

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	crewExec "github.com/FurlanLuka/crew/crew/internal/exec"
)

func TestRestartCommand_HandsTheCallersEnvironment(t *testing.T) {
	env := map[string]string{"PATH": "/a b:/bin", "SSH_AUTH_SOCK": "/run/agent"}
	got := restartCommand("/usr/local/bin/crew", "/home/x", func(name string) string { return env[name] })
	q := crewExec.ShellQuote
	want := "HOME=" + q("/home/x") + " PATH=" + q("/a b:/bin") + " SSH_AUTH_SOCK=" + q("/run/agent") +
		" VOICEOS_CLAUDE_BIN=" + q("") + " CREW_VOICEOS_BIN=" + q("") + " CLAUDE_CONFIG_DIR=" + q("") +
		" " + q("/usr/local/bin/crew") + " voice _restart"
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func TestRestartVerdict(t *testing.T) {
	up := func(pid int) Status { return Status{Running: true, Healthy: true, PID: pid} }
	for _, tt := range []struct {
		name          string
		before, after Status
		want          string
	}{
		{"a new process answers", up(10), up(11), ""},
		{"it was down before", Status{PID: 10}, up(11), ""},
		{"no pid recorded", up(0), up(0), ""},
		{"nothing answers", up(10), Status{}, "not answering"},
		{"the old one still answers", up(10), up(10), "never stopped"},
	} {
		err := restartVerdict(tt.before, tt.after)
		if (tt.want == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), tt.want)) {
			t.Errorf("%s: %v, want %q", tt.name, err, tt.want)
		}
	}
}

// The helper must be nobody's descendant: a Claude session ends by killing
// everything below it by parent, and the one that asked ends with the server.
func TestRestart_HelperIsNotOurDescendant(t *testing.T) {
	dir := isolate(t)
	pidFile := filepath.Join(dir, "helper.pid")
	helper := filepath.Join(dir, "crew-helper")
	script := fmt.Sprintf("#!/bin/sh\necho $$ \"$@\" > %s.tmp && mv %s.tmp %s\nsleep 2\n", pidFile, pidFile, pidFile)
	if err := os.WriteFile(helper, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	crewExec.CrewBinary = func() (string, error) { return helper, nil }
	t.Cleanup(func() { crewExec.KillTmuxSession(RestartSession) })

	done := make(chan error, 1)
	go func() {
		_, err := Restart()
		done <- err
	}()

	var said string
	for deadline := time.Now().Add(10 * time.Second); said == "" && time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		data, _ := os.ReadFile(pidFile)
		said = strings.TrimSpace(string(data))
	}
	pid, args, _ := strings.Cut(said, " ")
	if args != "voice _restart" {
		t.Fatalf("the helper ran as %q", said)
	}
	for p := pid; p != "" && p != "0" && p != "1"; {
		out, _ := exec.Command("ps", "-o", "ppid=", "-p", p).Output()
		p = strings.TrimSpace(string(out))
		if p == fmt.Sprint(os.Getpid()) {
			t.Fatal("the restart helper is a descendant of the process that asked")
		}
	}
	// It waits for the helper, and nothing answering after it is a failure.
	if err := <-done; err == nil || !strings.Contains(err.Error(), "not answering") {
		t.Fatalf("Restart = %v", err)
	}
}
