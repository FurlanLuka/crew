package voice

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestParseMachineRun(t *testing.T) {
	id, args, err := ParseMachineRun([]string{"vm1", "--", "ls", "--json"})
	if err != nil || id != "vm1" || !reflect.DeepEqual(args, []string{"ls", "--json"}) {
		t.Errorf("%q %v %v", id, args, err)
	}
	for _, bad := range [][]string{nil, {"vm1"}, {"vm1", "ls"}, {"--", "ls"}, {"--", "--", "ls"}, {"vm1", "--"}} {
		if _, _, err := ParseMachineRun(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}

// runSSH is an ssh that answers by host: ok echoes the command and its stdin,
// fails exits 3 as crew there would, down never reaches the machine.
func runSSH(t *testing.T) {
	t.Helper()
	script := `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
case "$2" in
ok) printf '%s\n' "$3"; cat; echo warned >&2 ;;
fails) exit 3 ;;
down) echo 'ssh: connect to host down port 22: Connection refused' >&2; exit 255 ;;
esac
`
	path := filepath.Join(t.TempDir(), "ssh")
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	saved := sshBinary
	sshBinary = path
	t.Cleanup(func() { sshBinary = saved })
}

func TestRunOnMachine(t *testing.T) {
	os.Remove(MachinesFile())
	t.Cleanup(func() { os.Remove(MachinesFile()) })
	runSSH(t)
	t.Setenv("CREW_IN_CHAT", "")
	for _, host := range []string{"ok", "fails", "down"} {
		if _, err := AddMachine(host, ""); err != nil {
			t.Fatal(err)
		}
	}
	run := func(id string) (int, string, string, error) {
		var stdout, stderr bytes.Buffer
		code, err := RunOnMachine(id, []string{"ls", "--json"}, strings.NewReader("typed\n"), &stdout, &stderr)
		return code, stdout.String(), stderr.String(), err
	}

	code, stdout, stderr, err := run("ok")
	if want := RemoteCrewCommand([]string{"ls", "--json"}) + "\ntyped\n"; code != 0 || err != nil || stdout != want || stderr != "warned\n" {
		t.Errorf("ok: %d %v\n%q want\n%q\nstderr %q", code, err, stdout, want, stderr)
	}
	t.Setenv("CREW_IN_CHAT", "1")
	if _, stdout, _, _ := run("ok"); !strings.HasPrefix(stdout, "env CREW_IN_CHAT=1 sh -lc ") {
		t.Errorf("crew there must know a Chat session reads it: %q", stdout)
	}
	if code, _, _, err := run("fails"); code != 3 || err != nil {
		t.Errorf("crew's own failure there: %d %v, want 3 and no error of ours", code, err)
	}
	if code, _, stderr, err := run("down"); code != 255 || err == nil || !strings.Contains(stderr, "Connection refused") {
		t.Errorf("unreachable: %d %v %q", code, err, stderr)
	}
	if _, stdout, _, err := run("nope"); err == nil || stdout != "" {
		t.Errorf("an unknown machine: %v %q", err, stdout)
	}
}
