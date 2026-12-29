package workspace

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
)

func batch(id, title string) changelog.Batch {
	at := time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)
	return changelog.Batch{ID: id, Events: []changelog.Event{
		{Type: "you", ID: id, At: at, Text: "words of " + id, Message: id},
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

func TestChangelogJobs_AClosedTaskEndsItsWork(t *testing.T) {
	main, _ := taskStream(t)
	tr := addTask(t, main, "Retry")
	recordIn(t, tr, "1", "Retries")
	at := time.Date(2026, 3, 2, 9, 1, 0, 0, time.UTC)
	if jobs := ChangelogJobs(at); len(jobs) != 0 {
		t.Fatalf("%+v", jobs)
	}
	if _, err := CloseTask(tr); err != nil {
		t.Fatal(err)
	}
	jobs := ChangelogJobs(at)
	if len(jobs) != 1 || !jobs[0].Closing || jobs[0].Ref != main.String() || len(jobs[0].Items) != 1 {
		t.Fatalf("%+v", jobs)
	}
}
