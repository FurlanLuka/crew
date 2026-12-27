package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// Chat ends a removed workstream's sessions on this whole line and a failing
// exit (voiceos/src/shared/crew-lines.ts), so both are pinned as printed.
func TestShow_MissingWorkstreamAsChatReadsIt(t *testing.T) {
	if os.Getenv("CREW_TEST_SHOW") != "" {
		config.Init()
		os.Args = []string{"crew", "show", "store-front/gone"}
		cmdShow()
		return
	}

	home := t.TempDir()
	cliConfig(t)
	config.ConfigDir = filepath.Join(home, ".crew")
	config.WorkspacesDir = filepath.Join(config.ConfigDir, "workspaces")
	if err := os.MkdirAll(config.WorkspacesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := workspace.Save(&workspace.Workspace{
		Name:      "store-front",
		Worktrees: []workspace.Worktree{{Name: "main"}},
	}); err != nil {
		t.Fatal(err)
	}

	cmd := exec.Command(os.Args[0], "-test.run=^TestShow_MissingWorkstreamAsChatReadsIt$")
	cmd.Env = append(os.Environ(), "CREW_TEST_SHOW=1", "HOME="+home)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	err := cmd.Run()

	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 1 {
		t.Fatalf("exit = %v, want 1", err)
	}
	if !strings.HasPrefix(stderr.String(), "Error: project 'store-front' has no workstream 'gone'") {
		t.Errorf("stderr = %q", stderr.String())
	}
}
