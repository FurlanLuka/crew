package voice

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/debug"
	crewExec "github.com/FurlanLuka/crew/crew/internal/exec"
)

// RestartSession is the tmux session a restart's stop and start run in. A
// restart is usually asked for from a Claude session the server runs, or by
// the server itself. Stopping the server ends those sessions, and a Claude
// that ends kills everything below it by parent, a process in a session of
// its own (setsid) included: a helper started from there died with the server
// stopped and nothing left to start it. Under tmux it is nobody's descendant.
// Outside crew-dev-*, like the server's own. A var so tests use their own.
var RestartSession = "crew-restart"

// restartEnv is what the start reads from the environment. tmux's own is not
// the caller's, so the helper is handed each one, unset as empty.
var restartEnv = []string{"PATH", "SSH_AUTH_SOCK", "VOICEOS_CLAUDE_BIN", "CREW_VOICEOS_BIN", "CLAUDE_CONFIG_DIR"}

func restartCommand(bin, home string, getenv func(string) string) string {
	q := crewExec.ShellQuote
	words := []string{"HOME=" + q(home)}
	for _, name := range restartEnv {
		words = append(words, name+"="+q(getenv(name)))
	}
	return strings.Join(append(words, q(bin), "voice", "_restart"), " ")
}

// Restart stops and starts the server from RestartSession and waits for it. A
// caller the stop takes down never reads the answer; the server comes back
// all the same. A restart already running is waited for, not doubled.
func Restart() (Status, error) {
	before := Inspect()
	if crewExec.TmuxSessionExists(RestartSession) {
		debug.Log("voice", "a restart is already running — waiting for it")
	} else if err := startRestart(); err != nil && !crewExec.TmuxSessionExists(RestartSession) {
		return Status{}, fmt.Errorf("the restart did not start: %w", err)
	}

	for crewExec.TmuxSessionExists(RestartSession) {
		time.Sleep(200 * time.Millisecond)
	}
	after := Inspect()
	return after, restartVerdict(before, after)
}

func startRestart() error {
	bin, err := crewExec.CrewBinary()
	if err != nil {
		return err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	debug.Log("voice", "restart in %s → %s voice _restart", RestartSession, bin)
	return crewExec.TmuxRunInSession(RestartSession, "restart", home, restartCommand(bin, home, os.Getenv))
}

// restartVerdict reads how a restart went once its session is gone: the
// helper's exit code goes with it. The same process still answering means the
// helper never stopped anything. Pure.
func restartVerdict(before, after Status) error {
	if !after.Healthy {
		return errors.New("crew's server is not answering")
	}
	if before.Healthy && before.PID > 0 && before.PID == after.PID {
		return errors.New("crew's server was never stopped")
	}
	return nil
}
