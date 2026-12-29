package workspace

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
	"github.com/FurlanLuka/crew/crew/internal/config"
)

func batch(id, title string) changelog.Batch {
	at := time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)
	return changelog.Batch{ID: id, Events: []changelog.Event{
		{Type: "you", At: at, Text: "words of " + id, Message: id},
		{Type: "mark", At: at, Is: "new", Title: title},
		{Type: "turn_ended", At: at},
	}}
}

func recordIn(t *testing.T, tr TaskRef, id, title string) {
	t.Helper()
	if _, err := RecordChangelog(tr, batch(id, title)); err != nil {
		t.Fatal(err)
	}
}

func titles(t *testing.T, ref Ref) (out []string) {
	t.Helper()
	f, _, err := Changelog(ref)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range f.Entries {
		out = append(out, e.Title)
	}
	return out
}

func TestRecordChangelog_SessionsAtOnce(t *testing.T) {
	main, _ := taskStream(t)
	var wg sync.WaitGroup
	for i := range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range 5 {
				if _, err := RecordChangelog(TaskRef{Ref: main, N: i}, batch(fmt.Sprintf("%d-%d", i, j), fmt.Sprintf("Work %d %d", i, j))); err != nil {
					t.Error(err)
				}
			}
		}()
	}
	wg.Wait()
	f, items, err := Changelog(main)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Entries) != 100 || len(items) != 100 {
		t.Fatalf("%d entries, %d items", len(f.Entries), len(items))
	}
}

// A running session goes on writing under the name it was started with.
func TestChangelog_FollowsARename(t *testing.T) {
	main, other := taskStream(t)
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	to, _, err := RenameWorktree(main, "dev")
	if err != nil {
		t.Fatal(err)
	}
	recordIn(t, TaskRef{Ref: main}, "2", "Retries")
	if got := titles(t, to); fmt.Sprint(got) != "[Alerts Retries]" {
		t.Fatal(got)
	}
	if changelog.Exists(string(main.Slug())) {
		t.Fatal("the old name has a changelog again")
	}

	// A rename that stopped before moving it: still found, and used.
	if err := changelog.Move(string(to.Slug()), string(main.Slug())); err != nil {
		t.Fatal(err)
	}
	recordIn(t, TaskRef{Ref: to}, "3", "Third")
	if got := titles(t, to); fmt.Sprint(got) != "[Alerts Retries Third]" {
		t.Fatal(got)
	}

	recordIn(t, TaskRef{Ref: other}, "4", "Elsewhere")
	if got := titles(t, other); fmt.Sprint(got) != "[Elsewhere]" {
		t.Fatal(got)
	}
}

func TestChangelog_OfARemovedWorkstreamIsKept(t *testing.T) {
	main, other := taskStream(t)
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	recordIn(t, TaskRef{Ref: other}, "2", "Alerts elsewhere")
	if err := RemoveWorktree(main.Workspace, main.Worktree); err != nil {
		t.Fatal(err)
	}
	// Its session's last words arrive late.
	if _, err := RecordChangelog(TaskRef{Ref: main}, batch("3", "Late")); !errors.Is(err, ErrNoChangelogHere) {
		t.Fatalf("recorded for a workstream that is gone: %v", err)
	}
	if err := AddWorkstream(main, WorkstreamSpec{Dir: t.TempDir()}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if got := titles(t, main); len(got) != 0 {
		t.Fatalf("the new workstream has the old one's: %v", got)
	}
	found, unread := SearchChangelogs([]string{"alerts"}, func(r Ref) bool { return r.Workspace == "ws" })
	if len(found) != 2 || len(unread) != 0 || !found[1].Removed || found[1].Ref != main.String() {
		t.Fatalf("%+v, %v", found, unread)
	}
	if f, _, err := ArchivedChangelog(found[1].Key); err != nil || f.Removed == nil {
		t.Fatalf("%v", err)
	}
	// The project's last workstreams go with it: theirs are kept too.
	if err := Remove(main.Workspace); err != nil {
		t.Fatal(err)
	}
	found, _ = SearchChangelogs([]string{"alerts"}, func(Ref) bool { return true })
	if len(found) != 2 || !found[0].Removed || !found[1].Removed {
		t.Fatalf("%+v", found)
	}
}

// What a removal left under a live name is put aside when the name is taken
// again. Until then it waits: after a restore its workstream may come back.
func TestChangelog_LeftByAWorkstreamThatIsGone(t *testing.T) {
	main, other := taskStream(t)
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	recordIn(t, TaskRef{Ref: other}, "2", "Elsewhere")
	file := config.WorkspaceFile(main.Workspace)
	record, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	ChangelogDue(time.Now())
	if err := os.WriteFile(file, record, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := titles(t, main); fmt.Sprint(got) != "[Alerts]" {
		t.Fatalf("not there when its workstream came back: %v", got)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := AddWorkstream(main, WorkstreamSpec{Dir: t.TempDir()}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if got := titles(t, main); len(got) != 0 || !changelog.Exists(string(other.Slug())) {
		t.Fatalf("%v, %v", got, changelog.Keys())
	}
	if changelog.LastRemoved(main.Slug()).IsZero() {
		t.Fatal("not kept")
	}
	// A rename onto such a name.
	if err := os.RemoveAll(WorktreeDir(other)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := RenameWorktree(main, other.Worktree); err != nil {
		t.Fatal(err)
	}
	if changelog.LastRemoved(other.Slug()).IsZero() {
		t.Fatal("not put aside for the rename")
	}
}

// Its project's file could not be read when it was removed.
func TestRemove_AProjectThatCannotBeRead(t *testing.T) {
	main, other := taskStream(t)
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	recordIn(t, TaskRef{Ref: other}, "2", "Elsewhere")
	if err := os.WriteFile(config.WorkspaceFile(main.Workspace), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Remove(main.Workspace); err != nil {
		t.Fatal(err)
	}
	if keys := changelog.Keys(); len(keys) != 2 || !changelog.IsArchived(keys[0]) || !changelog.IsArchived(keys[1]) {
		t.Fatalf("%v", keys)
	}
}

// Renamed, and its old name given to another: work is still handed out under
// the name it has, and the other's removal leaves it alone.
func TestChangelog_ItsOldNameReused(t *testing.T) {
	main, _ := taskStream(t)
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	to, _, err := RenameWorktree(main, "dev")
	if err != nil {
		t.Fatal(err)
	}
	if err := AddWorkstream(main, WorkstreamSpec{Dir: t.TempDir()}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	jobs := ChangelogDue(time.Now()).WriteUps
	if len(jobs) != 1 || jobs[0].Ref != to.String() {
		t.Fatalf("%+v", jobs)
	}
	if err := RemoveWorktree(main.Workspace, main.Worktree); err != nil {
		t.Fatal(err)
	}
	if err := AddWorkstream(main, WorkstreamSpec{Dir: t.TempDir()}, CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	if got := titles(t, to); fmt.Sprint(got) != "[Alerts]" {
		t.Fatalf("%v, %v", got, changelog.Keys())
	}
}

func TestRemoveArchivedEntry(t *testing.T) {
	main, _ := taskStream(t)
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	recordIn(t, TaskRef{Ref: main}, "2", "Retries")
	if err := RemoveWorktree(main.Workspace, main.Worktree); err != nil {
		t.Fatal(err)
	}
	key := changelog.Keys()[0]
	if err := RemoveArchivedEntry(key, 1); err != nil {
		t.Fatal(err)
	}
	f, items, err := ArchivedChangelog(key)
	if err != nil || len(f.Entries) != 1 || len(items) != 1 {
		t.Fatalf("%+v, %d items, %v", f, len(items), err)
	}
	if RemoveArchivedEntry(key, 1) == nil {
		t.Fatal("deleted twice")
	}
	if err := RemoveArchivedEntry(key, 2); err != nil || len(changelog.Keys()) != 0 {
		t.Fatalf("%v, %v", changelog.Keys(), err)
	}
}

func TestRename_NeverTakesAnotherChangelog(t *testing.T) {
	main, _ := taskStream(t)
	to := Ref{Workspace: main.Workspace, Worktree: "dev"}
	recordIn(t, TaskRef{Ref: main}, "1", "Alerts")
	if err := changelog.Move(string(main.Slug()), string(to.Slug())); err != nil {
		t.Fatal(err)
	}
	release, err := changelog.Lock(string(to.Slug()))
	if err != nil {
		t.Fatal(err)
	}
	// Its workstream is there, only under a name this rename does not know.
	err = changelog.UpdateLocked(string(to.Slug()), "ws/main", func(*changelog.File) error { return nil })
	release()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := RenameWorktree(main, "dev"); err == nil || !strings.Contains(err.Error(), changelog.Folder(string(to.Slug()))) {
		t.Fatalf("%v", err)
	}
}

func TestChangelogDue_AClosedTaskEndsItsWork(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "Retry")
	recordIn(t, tr, "1", "Retries")
	at := time.Date(2026, 3, 2, 9, 1, 0, 0, time.UTC)
	if jobs := ChangelogDue(at).WriteUps; len(jobs) != 0 {
		t.Fatalf("%+v", jobs)
	}
	if _, err := CloseTask(tr); err != nil {
		t.Fatal(err)
	}
	jobs := ChangelogDue(at).WriteUps
	if len(jobs) != 1 || !jobs[0].Closing || jobs[0].Ref != main.String() || len(jobs[0].Items) != 1 {
		t.Fatalf("%+v", jobs)
	}
}
