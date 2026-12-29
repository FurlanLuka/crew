package workspace

import (
	"errors"
	"fmt"
	"os"
	"slices"
	"sort"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/task"
)

// What a changelog needs of its workstream: that it is there, what it is
// called now, and which of its tasks are still open.

// ErrNoChangelogHere: the ref names no workstream, so nothing is recorded
// for it, ever. crew's server drops what it held for one.
var ErrNoChangelogHere = errors.New("no such workstream")

// currentRef is ref under the name its workstream has now: a session a
// rename has not reached yet still writes under the old one.
func currentRef(ref Ref) (Ref, *Worktree, error) {
	ws, err := Load(ref.Workspace)
	if errors.Is(err, os.ErrNotExist) {
		return Ref{}, nil, fmt.Errorf("%w: %s", ErrNoChangelogHere, ref)
	}
	if err != nil {
		return Ref{}, nil, err
	}
	i := worktreeIndex(ws, ref.Worktree)
	if i < 0 {
		i = slices.IndexFunc(ws.Worktrees, func(wt Worktree) bool { return slices.Contains(wt.Was, ref.Worktree) })
	}
	if i < 0 {
		return Ref{}, nil, fmt.Errorf("%w: %s", ErrNoChangelogHere, ref)
	}
	wt := ws.Worktrees[i]
	return Ref{Workspace: ref.Workspace, Worktree: wt.Name}, &wt, nil
}

// changelogKey is where a workstream's changelog is. A rename that stopped
// before moving it left it under the old name.
func changelogKey(ref Ref, wt *Worktree) string {
	key := string(ref.Slug())
	if changelog.Exists(key) {
		return key
	}
	for i := len(wt.Was) - 1; i >= 0; i-- {
		was := Ref{Workspace: ref.Workspace, Worktree: wt.Was[i]}
		if _, _, err := requireWorkstream(was); err != nil && changelog.Exists(string(was.Slug())) {
			return string(was.Slug())
		}
	}
	return key
}

// Changelog reads a workstream's changelog and what was recorded in it.
func Changelog(ref Ref) (*changelog.File, map[int]changelog.Item, error) {
	now, wt, err := currentRef(ref)
	if err != nil {
		return nil, nil, err
	}
	return readChangelog(changelogKey(now, wt), now.String())
}

// leftBehind is whose changelog is at key, when that workstream is gone
// without crew having removed it: a restore dropped it, or a removal stopped halfway. A
// record that cannot be read is no proof of that.
func leftBehind(key string) (Ref, bool) {
	if changelog.IsArchived(key) || !changelog.Exists(key) {
		return Ref{}, false
	}
	f, err := changelog.Load(key, "")
	if err != nil {
		return Ref{}, false
	}
	ref, err := ParseRef(f.Ref)
	if err != nil || ref.Worktree == "" {
		return Ref{}, false
	}
	if _, _, err := currentRef(ref); !errors.Is(err, ErrNoChangelogHere) || hasOwner(key) {
		return Ref{}, false
	}
	return ref, true
}

// ReadChangelog is Changelog for a reader: one whose workstream is gone is
// read as a removed one's.
func ReadChangelog(ref Ref) (*changelog.File, map[int]changelog.Item, error) {
	f, items, err := Changelog(ref)
	if !errors.Is(err, ErrNoChangelogHere) {
		return f, items, err
	}
	key := string(ref.Slug())
	if _, isLeft := leftBehind(key); !isLeft {
		return nil, nil, err
	}
	return readLeftBehind(key)
}

func readLeftBehind(key string) (*changelog.File, map[int]changelog.Item, error) {
	f, items, err := readChangelog(key, "")
	if err != nil {
		return nil, nil, err
	}
	// Said of what was read, never written: its workstream may come back.
	now := time.Now().UTC()
	f.Removed = &now
	return f, items, nil
}

func readChangelog(key, ref string) (*changelog.File, map[int]changelog.Item, error) {
	f, items, err := readChangelogOnce(key, ref)
	if errors.Is(err, os.ErrNotExist) {
		// An entry was deleted between the two reads: the items are in a new file.
		f, items, err = readChangelogOnce(key, ref)
	}
	return f, items, err
}

func readChangelogOnce(key, ref string) (*changelog.File, map[int]changelog.Item, error) {
	f, err := changelog.Load(key, ref)
	if err != nil {
		return nil, nil, err
	}
	items, err := changelog.Items(key, f)
	return f, items, err
}

// ArchivedChangelog reads a removed workstream's changelog.
func ArchivedChangelog(key string) (*changelog.File, map[int]changelog.Item, error) {
	if !changelog.IsArchived(key) || !changelog.Exists(key) {
		return nil, nil, fmt.Errorf("no changelog %s", key)
	}
	return readChangelog(key, "")
}

// lockChangelog locks the changelog of ref, whatever its workstream is
// called by the time the lock is ours.
func lockChangelog(ref Ref) (Ref, string, func(), error) {
	for {
		now, wt, err := currentRef(ref)
		if err != nil {
			return Ref{}, "", nil, err
		}
		key := changelogKey(now, wt)
		release, err := changelog.Lock(key)
		if err != nil {
			return Ref{}, "", nil, err
		}
		again, wt, err := currentRef(ref)
		if err == nil && again == now && changelogKey(again, wt) == key {
			return now, key, release, nil
		}
		release()
		if err != nil {
			return Ref{}, "", nil, err
		}
	}
}

// UpdateChangelog changes a workstream's changelog under its lock. change
// gets what was recorded too.
func UpdateChangelog(ref Ref, change func(*changelog.File, map[int]changelog.Item) error) error {
	now, key, release, err := lockChangelog(ref)
	if err != nil {
		return err
	}
	defer release()
	return changelog.UpdateLocked(key, now.String(), func(f *changelog.File) error {
		items, err := changelog.Items(key, f)
		if err != nil {
			return err
		}
		return change(f, items)
	})
}

// RecordChangelog writes down what happened in one of a workstream's
// sessions and returns what that session is told next.
func RecordChangelog(tr TaskRef, b changelog.Batch) (changelog.Brief, error) {
	var brief changelog.Brief
	now, key, release, err := lockChangelog(tr.Ref)
	if err != nil {
		return brief, err
	}
	defer release()
	session := changelog.SessionKey(tr.N)
	err = changelog.UpdateLocked(key, now.String(), func(f *changelog.File) error {
		f.Record(session, b)
		brief = f.BriefFor(session)
		return nil
	})
	return brief, err
}

// RemoveChangelogEntry deletes an entry and its words for good.
func RemoveChangelogEntry(ref Ref, n int) error {
	now, key, release, err := lockChangelog(ref)
	if errors.Is(err, ErrNoChangelogHere) {
		if _, isLeft := leftBehind(string(ref.Slug())); isLeft {
			return removeLeftEntry(string(ref.Slug()), n)
		}
	}
	if err != nil {
		return err
	}
	defer release()
	return changelog.DropEntryLocked(key, now.String(), n)
}

// removeLeftEntry deletes one entry of a changelog a restore left behind.
// The changelog stays, even empty: its workstream may come back, and what was
// read into it once must not be read again.
func removeLeftEntry(key string, n int) error {
	release, err := changelog.Lock(key)
	if err != nil {
		return err
	}
	defer release()
	return changelog.DropEntryLocked(key, "", n)
}

// RemoveArchivedEntry deletes one entry of a removed workstream's changelog,
// and the changelog with its last one.
func RemoveArchivedEntry(key string, n int) error {
	release, err := changelog.Lock(key)
	if err != nil {
		return err
	}
	err = changelog.DropEntryLocked(key, "", n)
	release()
	if err != nil {
		return err
	}
	f, err := changelog.Load(key, "")
	if err != nil || len(f.Entries) > 0 {
		return err
	}
	return changelog.RemoveAll(key)
}

// RemoveChangelog deletes a workstream's whole changelog.
func RemoveChangelog(ref Ref) error {
	_, key, release, err := lockChangelog(ref)
	if errors.Is(err, ErrNoChangelogHere) {
		if _, isLeft := leftBehind(string(ref.Slug())); isLeft {
			return changelog.RemoveAll(string(ref.Slug()))
		}
	}
	if err != nil {
		return err
	}
	release()
	return changelog.RemoveAll(key)
}

// ChangelogWork is what crew's server has a model do: the entries to sum up,
// and of each workstream the next earlier conversation to read.
type ChangelogWork struct {
	WriteUps []changelog.Job     `json:"write_ups"`
	Past     []changelog.PastJob `json:"past"`
	// Unread are the workstreams that could not be read just now, or the
	// project of all of them: that they have nothing here says nothing.
	Unread []string `json:"unreadable"`
}

// ChangelogDue is the work due now across this machine's workstreams.
func ChangelogDue(now time.Time) (ChangelogWork, error) {
	refs, unread, err := workstreamRefs()
	work := ChangelogWork{WriteUps: []changelog.Job{}, Past: []changelog.PastJob{}, Unread: append([]string{}, unread...)}
	if err != nil {
		return work, err
	}
	for _, ref := range refs {
		found, past, err := changelogDue(ref, now)
		if err != nil {
			debug.Log("changelog", "%s: what is due not listed: %v", ref, err)
			work.Unread = append(work.Unread, ref.String())
			continue
		}
		work.WriteUps = append(work.WriteUps, found...)
		if past != nil {
			work.Past = append(work.Past, *past)
		}
	}
	return work, nil
}

func changelogDue(ref Ref, now time.Time) ([]changelog.Job, *changelog.PastJob, error) {
	// The record alone: this runs all day, and what was recorded only grows.
	due := func() (*changelog.File, []*changelog.Entry, error) {
		current, wt, err := currentRef(ref)
		if err != nil {
			return nil, nil, err
		}
		f, err := changelog.Load(changelogKey(current, wt), current.String())
		if err != nil {
			return nil, nil, err
		}
		return f, f.Due(now), nil
	}
	f, entries, err := due()
	if err != nil {
		return nil, nil, err
	}
	named, err := ParseRef(f.Ref)
	if err != nil {
		return nil, nil, err
	}
	isLive, err := liveTasks(named)
	if err != nil {
		return nil, nil, err
	}
	// Written only when something ended, so a quiet machine writes nothing.
	if f.SettleGone(now, isLive) {
		err := UpdateChangelog(ref, func(locked *changelog.File, _ map[int]changelog.Item) error {
			// Asked again under the lock, and under the name it has there: a
			// rename in between left no tasks at the old one.
			current, err := ParseRef(locked.Ref)
			if err != nil {
				return err
			}
			isLive, err := liveTasks(current)
			if err != nil {
				return err
			}
			locked.SettleGone(now, isLive)
			return nil
		})
		if err != nil {
			return nil, nil, err
		}
		if f, entries, err = due(); err != nil {
			return nil, nil, err
		}
	}
	if len(entries) == 0 && !f.IsReading() {
		return nil, nil, nil
	}
	f, items, err := Changelog(ref)
	if err != nil {
		return nil, nil, err
	}
	var jobs []changelog.Job
	for _, e := range f.Due(now) {
		jobs = append(jobs, f.JobFor(e, items))
	}
	return jobs, f.NextPast(now), nil
}

// liveTasks says which of a workstream's tasks are still open.
func liveTasks(ref Ref) (func(n int) bool, error) {
	tasks, err := task.Load(ref.Slug())
	if err != nil {
		return nil, err
	}
	return func(n int) bool {
		t, err := tasks.Find(n)
		return err == nil && !t.IsClosed()
	}, nil
}

// workstreamRefs is every workstream on this machine, and the projects whose
// record could not be read.
func workstreamRefs() (out []Ref, unread []string, err error) {
	names, err := List()
	if err != nil {
		return nil, nil, err
	}
	for _, name := range names {
		ws, err := Load(name)
		if err != nil {
			debug.Log("changelog", "%s: not read: %v", name, err)
			unread = append(unread, name)
			continue
		}
		for _, ref := range Refs(ws) {
			if ref.Worktree != "" {
				out = append(out, ref)
			}
		}
	}
	return out, unread, nil
}

// SearchedChangelog is one changelog's search results.
type SearchedChangelog struct {
	Ref     string
	Key     string // set for a removed workstream's
	Removed bool
	Found   []changelog.Found
	File    *changelog.File
	Items   map[int]changelog.Item
}

// SearchChangelogs looks through the workstreams wanted, removed ones too.
// The second result names those that could not be read.
func SearchChangelogs(words []string, wants func(Ref) bool) ([]SearchedChangelog, []string) {
	out, unread := []SearchedChangelog{}, []string{}
	look := func(ref, key string, removed bool, f *changelog.File, items map[int]changelog.Item, err error) {
		if err != nil {
			debug.Log("changelog", "%s: not searched: %v", ref, err)
			unread = append(unread, ref)
			return
		}
		if found := f.Search(words, items); len(found) > 0 {
			out = append(out, SearchedChangelog{Ref: ref, Key: key, Removed: removed, Found: found, File: f, Items: items})
		}
	}
	refs, projects, err := workstreamRefs()
	if err != nil {
		debug.Log("changelog", "workstreams not listed: %v", err)
		unread = append(unread, "The list of workstreams")
	}
	for _, name := range projects {
		if wants(Ref{Workspace: name}) {
			unread = append(unread, name)
		}
	}
	for _, ref := range refs {
		if !wants(ref) {
			continue
		}
		f, items, err := Changelog(ref)
		look(ref.String(), "", false, f, items, err)
	}
	for _, key := range changelog.Keys() {
		if !changelog.IsArchived(key) {
			// Found by its ref, as long as that still leads to it.
			if ref, isLeft := leftBehind(key); isLeft && string(ref.Slug()) == key && wants(ref) {
				f, items, err := readLeftBehind(key)
				look(ref.String(), "", true, f, items, err)
			}
			continue
		}
		f, items, err := readChangelog(key, "")
		if err != nil {
			look(key, key, true, nil, nil, err)
			continue
		}
		if ref, err := ParseRef(f.Ref); err == nil && wants(ref) {
			look(f.Ref, key, true, f, items, nil)
		}
	}
	return out, unread
}

// archiveChangelogs keeps removed workstreams' changelogs aside: what was
// done there is still found. Best effort, after the record is gone, so no
// session of theirs can begin it again.
func archiveChangelogs(refs ...Ref) {
	for _, ref := range refs {
		if err := changelog.Archive(ref.Slug(), time.Now()); err != nil {
			debug.Log("changelog", "%s: not archived: %v", ref, err)
		}
	}
}

// archiveLeftChangelogs puts aside changelogs no workstream has any more, of
// those wanted. Only where it matters, when the name is taken again or the
// project goes: a workstream missing after a restore can come back with the
// next one, and its changelog is still its own.
func archiveLeftChangelogs(wants func(key string, ref Ref) bool) {
	for _, key := range changelog.Keys() {
		ref, isLeft := leftBehind(key)
		if !isLeft || !wants(key, ref) {
			continue
		}
		if err := changelog.Archive(dev.Slug(key), time.Now()); err != nil {
			debug.Log("changelog", "%s: not archived: %v", key, err)
		}
	}
}

// hasOwner: a workstream's changelog is at key, whatever name it was last
// written under.
func hasOwner(key string) bool {
	refs, _, err := workstreamRefs()
	// One that cannot be looked for may well be there.
	return err != nil || slices.ContainsFunc(refs, func(ref Ref) bool {
		now, wt, err := currentRef(ref)
		return err == nil && changelogKey(now, wt) == key
	})
}

// clearChangelogName makes room for a workstream about to be called ref: it
// never goes on with the changelog of one that is gone.
func clearChangelogName(ref Ref) {
	if changelog.Exists(string(ref.Slug())) {
		archiveLeftChangelogs(func(key string, _ Ref) bool { return key == string(ref.Slug()) })
	}
}

// holdChangelogs locks both names of a rename, always in one order.
func holdChangelogs(from, to Ref) (func(), error) {
	keys := []string{string(from.Slug()), string(to.Slug())}
	sort.Strings(keys)
	first, err := changelog.Lock(keys[0])
	if err != nil {
		return nil, err
	}
	second, err := changelog.Lock(keys[1])
	if err != nil {
		first()
		return nil, err
	}
	return func() { second(); first() }, nil
}
