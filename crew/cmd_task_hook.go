package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// hookInput is the part of a Claude Code hook's stdin crew reads.
type hookInput struct {
	Event        string `json:"hook_event_name"`
	Name         string `json:"name"`
	WorktreePath string `json:"worktree_path"`
}

// cmdTaskWorktree is what a task session's WorktreeCreate and WorktreeRemove
// hooks run: create prints the folder to work in on stdout (a command hook's
// answer), remove takes the copy away. The task is CREW_TASK, never the name
// Claude chose, so a session can only ever reach its own copy.
func cmdTaskWorktree(args []string) {
	if len(args) != 1 || (args[0] != "create" && args[0] != "remove") {
		taskFail(errors.New("crew task worktree create|remove (JSON on stdin)"))
	}
	ref := os.Getenv("CREW_TASK")
	if ref == "" {
		taskFail(errors.New("CREW_TASK is not set — this is a task session's hook"))
	}
	tr, err := workspace.ParseTaskRef(ref, true)
	if err != nil {
		taskFail(err)
	}
	var in hookInput
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil && !errors.Is(err, io.EOF) {
		taskFail(fmt.Errorf("hook input: %w", err))
	}
	if args[0] == "create" {
		path, err := workspace.TaskWorkdir(tr)
		if err != nil {
			taskFail(err)
		}
		fmt.Println(path)
		return
	}
	if in.WorktreePath == "" {
		taskFail(errors.New("hook input has no worktree_path"))
	}
	if err := workspace.DropTaskScratch(tr, in.WorktreePath); err != nil {
		taskFail(err)
	}
}
