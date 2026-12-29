package voice

import (
	"errors"
	"fmt"
	"io"
	"os"
	osexec "os/exec"

	"github.com/FurlanLuka/crew/crew/internal/debug"
	crewExec "github.com/FurlanLuka/crew/crew/internal/exec"
)

// sshFailed is ssh's own exit code: the host was not reached, or the connection
// was lost with the command under way. ssh does not say which.
const sshFailed = 255

// ParseMachineRun reads `<id> -- <crew args>`. The -- is required: past it
// every word, --json included, is the other crew's. Pure.
func ParseMachineRun(args []string) (id string, crewArgs []string, err error) {
	if len(args) < 2 || args[1] != "--" || args[0] == "--" {
		return "", nil, errors.New("Usage: crew server machines run <id> -- <crew command>")
	}
	if len(args) == 2 {
		return "", nil, errors.New("nothing to run: name a crew command after --")
	}
	return args[0], args[2:], nil
}

// runCommand is the crew command as ssh hands it over. ssh passes no
// environment on, and crew there must know too that a Chat session reads it: it
// then prints its page's links without the sign-in token. Pure.
func runCommand(crewArgs []string, inChat bool) string {
	command := RemoteCrewCommand(crewArgs)
	if inChat {
		return "env " + crewExec.InChatEnv + "=1 " + command
	}
	return command
}

// RunOnMachine runs one crew command on a recorded machine, wired straight to
// the given streams, and returns the exit code it had there.
func RunOnMachine(id string, crewArgs []string, stdin io.Reader, stdout, stderr io.Writer) (int, error) {
	host, err := machineHost(id)
	if err != nil {
		return 0, err
	}
	if !ValidHost(host) {
		return 0, fmt.Errorf("%q is not an SSH host", host)
	}

	// The command's words stay out of the log: a binding's value can be one of them.
	debug.Log("voice", "%s: running crew %s (%d args)", id, crewArgs[0], len(crewArgs))
	cmd := osexec.Command(sshBinary, sshArgv(host, runCommand(crewArgs, os.Getenv(crewExec.InChatEnv) != ""))...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = stdin, stdout, stderr
	err = cmd.Run()

	var exitErr *osexec.ExitError
	switch {
	case err == nil:
		return 0, nil
	case !errors.As(err, &exitErr):
		return 0, err
	}
	code := exitErr.ExitCode()
	debug.Log("voice", "%s: exit %d", id, code)
	switch code {
	case sshFailed:
		return code, fmt.Errorf("exit 255 from %s (%s), which is how SSH says its connection failed: if it dropped midway the command may have run, so check there before repeating it", id, host)
	case -1: // ended by a signal
		return 1, fmt.Errorf("ssh to %s was stopped: the command may have run there", id)
	}
	return code, nil
}

func machineHost(id string) (string, error) {
	machines, err := ReadMachines()
	if err != nil {
		return "", err
	}
	for _, m := range machines {
		if m.ID == id {
			return m.Host, nil
		}
	}
	return "", errors.New("no machine " + id + " in machines.json")
}
