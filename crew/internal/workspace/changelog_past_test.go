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
	"github.com/FurlanLuka/crew/crew/internal/project"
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
	found, err := EarlierConversations(ref, time.Time{})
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
	at := time.Now().Add(time.Hour)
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

// Each name's folders are cut off by the workstream removed under that name.
func TestEarlierConversations_NamesUsedBefore(t *testing.T) {
	main, _ := taskStream(t)
	claudeKeeps(t)
	made := func(ref Ref) {
		t.Helper()
		if err := AddWorkstream(ref, WorkstreamSpec{Dir: t.TempDir()}, CheckoutOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	dev := Ref{Workspace: main.Workspace, Worktree: "dev"}
	made(dev)
	recordIn(t, TaskRef{Ref: dev}, "1", "Another's")
	ago := time.Now().Add(-time.Hour)
	keepConversation(t, WorktreeDir(dev), "another", ago)
	if err := RemoveWorktree(dev.Workspace, dev.Worktree); err != nil {
		t.Fatal(err)
	}
	keepConversation(t, WorktreeDir(main), "its-own", time.Now().Add(time.Minute))
	to, _, err := RenameWorktree(main, "dev")
	if err != nil {
		t.Fatal(err)
	}
	if got := earlier(t, to); !slices.Equal(got, []string{"main:its-own"}) {
		t.Fatal(got)
	}
}

// A repo's own checkout: the developer's conversations there are its past
// when it is the only repo, and the session's folder is not among several.
func TestEarlierConversations_InTheDevelopersOwnFolders(t *testing.T) {
	setupTestConfig(t)
	claudeKeeps(t)
	at := time.Now().Add(-time.Hour)
	folder := t.TempDir()
	ref := Ref{Workspace: "ws", Worktree: "main"}
	if err := AddWorkstream(ref, WorkstreamSpec{Dir: folder}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	keepConversation(t, folder, "folder", at)
	if got := earlier(t, ref); !slices.Equal(got, []string{"main:folder"}) {
		t.Fatal(got)
	}
	one, two := t.TempDir(), t.TempDir()
	keepConversation(t, one, "own", at)
	res := func(paths ...string) *Worktree {
		wt := &Worktree{Name: "direct"}
		for i, path := range paths {
			name := []string{"store-api", "store-front"}[i]
			if err := project.Add(project.Project{Name: name, Path: path}); err != nil && i > 0 && len(paths) > 1 {
				t.Fatal(err)
			}
			wt.Projects = append(wt.Projects, WorkspaceProject{Name: name, Mode: ModeDirect})
		}
		if err := Update("ws", func(ws *Workspace) error {
			ws.Worktrees = slices.DeleteFunc(ws.Worktrees, func(w Worktree) bool { return w.Name == "direct" })
			ws.Worktrees = append(ws.Worktrees, *wt)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return wt
	}
	direct := Ref{Workspace: "ws", Worktree: "direct"}
	res(one)
	if got := earlier(t, direct); !slices.Equal(got, []string{"main:own"}) {
		t.Fatal(got)
	}
	res(one, two)
	if got := earlier(t, direct); len(got) != 0 {
		t.Fatalf("among several: %v", got)
	}
}

// A name another workstream had, and gave up by a rename: what was said there
// before is not this one's, though nothing was removed.
func TestEarlierConversations_ANameAnotherGaveUp(t *testing.T) {
	main, other := taskStream(t)
	claudeKeeps(t)
	keepConversation(t, WorktreeDir(main), "before", time.Now().Add(-time.Hour))
	if _, _, err := RenameWorktree(main, "dev"); err != nil {
		t.Fatal(err)
	}
	if err := AddWorkstream(main, WorkstreamSpec{Repos: []ProjectSpec{{Name: "api"}}}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if got := earlier(t, main); len(got) != 0 {
		t.Fatalf("made anew: %v", got)
	}
	if err := RemoveWorktree(main.Workspace, main.Worktree); err != nil {
		t.Fatal(err)
	}
	// Older than the name, which it takes by a rename.
	if err := Update(other.Workspace, func(ws *Workspace) error {
		ws.Worktrees[worktreeIndex(ws, other.Worktree)].Created = ""
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	to, _, err := RenameWorktree(other, main.Worktree)
	if err != nil {
		t.Fatal(err)
	}
	if got := earlier(t, to); len(got) != 0 {
		t.Fatalf("renamed to it: %v", got)
	}
	// Away and back: the name was its own all along.
	keepConversation(t, WorktreeDir(to), "own", time.Now().Add(time.Minute))
	away, _, err := RenameWorktree(to, "away")
	if err != nil {
		t.Fatal(err)
	}
	if to, _, err = RenameWorktree(away, main.Worktree); err != nil {
		t.Fatal(err)
	}
	if got := earlier(t, to); !slices.Contains(got, "main:own") {
		t.Fatalf("its own name again: %v", got)
	}
}

// Two renames on, the name in between is still only its own from when it took it.
func TestEarlierConversations_ANameInBetween(t *testing.T) {
	main, other := taskStream(t)
	claudeKeeps(t)
	keepConversation(t, WorktreeDir(main), "anothers", time.Now().Add(-time.Hour))
	if _, _, err := RenameWorktree(main, "dev"); err != nil {
		t.Fatal(err)
	}
	if err := Update(other.Workspace, func(ws *Workspace) error {
		ws.Worktrees[worktreeIndex(ws, other.Worktree)].Created = ""
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	to, _, err := RenameWorktree(other, main.Worktree)
	if err != nil {
		t.Fatal(err)
	}
	keepConversation(t, WorktreeDir(to), "own", time.Now().Add(time.Minute))
	if to, _, err = RenameWorktree(to, "billing"); err != nil {
		t.Fatal(err)
	}
	if got := earlier(t, to); !slices.Equal(got, []string{"main:own"}) {
		t.Fatalf("%v", got)
	}
}

func TestCreate_SaysWhen(t *testing.T) {
	setupTestConfig(t)
	if err := Create("signals"); err != nil {
		t.Fatal(err)
	}
	if ws, err := Load("signals"); err != nil || ws.Worktrees[0].Created == "" {
		t.Fatalf("%+v, %v", ws, err)
	}
}

// Only those another request would try: not one Claude Code deleted, nor one
// of a folder that is not the workstream's.
func TestUnreadableEarlier(t *testing.T) {
	main, _ := taskStream(t)
	claudeKeeps(t)
	keepConversation(t, WorktreeDir(main), "there", time.Now().Add(time.Minute))
	keepConversation(t, t.TempDir(), "elsewhere", time.Now().Add(time.Minute))
	f := &changelog.File{Ref: main.String(), PastFailed: []changelog.Past{{Conversation: "there"}, {Conversation: "elsewhere"}, {Conversation: "deleted"}}}
	if n := UnreadableEarlier(f); n != 1 {
		t.Fatal(n)
	}
}
