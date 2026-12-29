package workspace

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/task"
)

func keepConversation(t *testing.T, dir, id string, at time.Time) {
	t.Helper()
	folder := regexp.MustCompile(`[^A-Za-z0-9]`).ReplaceAllString(dir, "-")
	path := filepath.Join(config.ClaudeConfigDir, "projects", folder, id+".jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	line := `{"type":"user","cwd":"` + dir + `","timestamp":"` + at.Format(time.RFC3339) + `"}` + "\n"
	if err := os.WriteFile(path, []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

func claudeKeeps(t *testing.T) {
	t.Helper()
	prev := config.ClaudeConfigDir
	config.ClaudeConfigDir = t.TempDir()
	t.Cleanup(func() { config.ClaudeConfigDir = prev })
}

func earlier(t *testing.T, ref Ref) (out []string) {
	t.Helper()
	found, err := EarlierConversations(ref, time.Time{}, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range found {
		out = append(out, c.Session+":"+c.Conversation)
	}
	slices.Sort(out)
	return out
}

// The main session's and its tasks', closed ones too, under every name the
// workstream had; another workstream's are its own.
func TestEarlierConversations_WhereItsSessionsRan(t *testing.T) {
	main, other := taskStream(t)
	claudeKeeps(t)
	at := time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)
	res, err := Resolve(main)
	if err != nil {
		t.Fatal(err)
	}
	tr := addTask(t, main, "Retry")
	tasks, err := task.Load(main.Slug())
	if err != nil {
		t.Fatal(err)
	}
	keepConversation(t, res.Dir, "root", at)
	keepConversation(t, res.Projects[0].Path, "repo", at)
	keepConversation(t, task.ScratchPath(tasks.Tasks[0].ID), "task", at)
	keepConversation(t, WorktreeDir(other), "other", at)
	if _, err := CloseTask(tr); err != nil {
		t.Fatal(err)
	}
	want := []string{"1:task", "main:repo", "main:root"}
	if got := earlier(t, main); !slices.Equal(got, want) {
		t.Fatalf("%v, want %v", got, want)
	}
	to, _, err := RenameWorktree(main, "dev")
	if err != nil {
		t.Fatal(err)
	}
	if got := earlier(t, to); !slices.Equal(got, want) {
		t.Fatalf("renamed: %v, want %v", got, want)
	}
}

// A workstream made again under a removed one's name has none of its past.
func TestEarlierConversations_NotAnEarlierWorkstreams(t *testing.T) {
	main, _ := taskStream(t)
	claudeKeeps(t)
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	keepConversation(t, WorktreeDir(main), "before", time.Now().Add(-time.Hour))
	if err := RemoveWorktree(main.Workspace, main.Worktree); err != nil {
		t.Fatal(err)
	}
	if changelog.LastRemoved(main.Slug()).IsZero() {
		t.Fatal("no removal on record")
	}
	if err := AddWorkstream(main, WorkstreamSpec{Dir: t.TempDir()}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	keepConversation(t, WorktreeDir(main), "since", time.Now().Add(time.Hour))
	if got := earlier(t, main); !slices.Equal(got, []string{"main:since"}) {
		t.Fatal(got)
	}
}
