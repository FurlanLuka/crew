package changelog

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"time"
)

// Undo takes the last correction back: the entries it changed as they were,
// and those it made. What was recorded since stays.
type Undo struct {
	ID     int      `json:"id"`
	What   string   `json:"what"`
	Before []*Entry `json:"before"`
	// After are those entries as the correction left them: what differs from
	// them now happened since.
	After    []*Entry       `json:"after"`
	Created  []int          `json:"created"`
	Sessions map[string]Was `json:"sessions"`
}

// Was is where a session stood before the correction, and where it put it.
type Was struct {
	Current, Picked, Began                int
	AfterCurrent, AfterPicked, AfterBegan int
	PickedAt                              time.Time
}

// correct runs one correction and keeps its way back, found by comparing:
// a correction only has to do its own work.
func (f *File) correct(what string, change func() error) error {
	before, err := copyEntries(f.Entries)
	if err != nil {
		return err
	}
	stood := map[string]Was{}
	for key, s := range f.Sessions {
		stood[key] = Was{Current: s.Current, Picked: s.Picked, PickedAt: s.PickedAt, Began: s.BeganEntry}
	}
	if err := change(); err != nil {
		return err
	}
	u := &Undo{ID: f.NextUndo, What: what, Created: []int{}, Sessions: map[string]Was{}}
	after, err := copyEntries(f.Entries)
	if err != nil {
		return err
	}
	for n, old := range before {
		if reflect.DeepEqual(old, after[n]) {
			continue
		}
		u.Before = append(u.Before, old)
		if after[n] != nil {
			u.After = append(u.After, after[n])
		}
	}
	sort.Slice(u.Before, func(i, j int) bool { return u.Before[i].N < u.Before[j].N })
	for _, e := range f.Entries {
		if before[e.N] == nil {
			u.Created = append(u.Created, e.N)
		}
	}
	for key, s := range f.Sessions {
		was := stood[key]
		if s.Current != was.Current || s.Picked != was.Picked || !s.PickedAt.Equal(was.PickedAt) || s.BeganEntry != was.Began {
			was.AfterCurrent, was.AfterPicked, was.AfterBegan = s.Current, s.Picked, s.BeganEntry
			u.Sessions[key] = was
		}
	}
	f.NextUndo++
	f.Undo = u
	return nil
}

func copyEntries(entries []*Entry) (map[int]*Entry, error) {
	data, err := json.Marshal(entries)
	if err != nil {
		return nil, err
	}
	var list []*Entry
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, err
	}
	out := map[int]*Entry{}
	for _, e := range list {
		out[e.N] = e
	}
	return out, nil
}

// ErrNothingToUndo: no correction to take back, or not the one named.
var ErrNothingToUndo = errors.New("nothing to undo")

// TakeBack undoes the last correction; id is the one meant (0: whichever is
// last), so an old Undo button never takes back a newer correction.
func (f *File) TakeBack(id int) (string, error) {
	u := f.Undo
	if u == nil {
		return "", ErrNothingToUndo
	}
	if id != 0 && id != u.ID {
		return "", fmt.Errorf("%w: something else was corrected since", ErrNothingToUndo)
	}
	known := map[int]bool{}
	for _, e := range u.Before {
		for _, seq := range e.Items {
			known[seq] = true
		}
	}
	since := map[int][]int{} // the entry that goes back → what was recorded since
	rev := map[int]int{}
	home := func(n int) int {
		for _, e := range u.Before {
			if e.N == n {
				return n
			}
		}
		if len(u.Before) > 0 {
			return u.Before[0].N
		}
		return 0
	}
	touched := append([]int{}, u.Created...)
	for _, e := range u.Before {
		touched = append(touched, e.N)
	}
	for _, n := range touched {
		e := f.Entry(n)
		if e == nil {
			continue
		}
		rev[n] = e.Rev
		for _, seq := range e.Items {
			if !known[seq] {
				since[home(n)] = append(since[home(n)], seq)
			}
		}
		if home(n) == 0 && len(e.Items) > 0 {
			return "", fmt.Errorf("%w: %q has been worked on since", ErrNothingToUndo, e.Title)
		}
	}
	after := map[int]*Entry{} // as the correction left them
	for _, e := range u.After {
		after[e.N] = e
	}
	wentOn := map[int]bool{} // its session has left since
	for _, n := range touched {
		now := f.Entry(n)
		if now == nil {
			continue
		}
		if isOver(now) && !isOver(after[n]) {
			wentOn[home(n)] = true
		}
	}
	nowAt := map[int]*Entry{}
	for _, n := range touched {
		nowAt[n] = f.Entry(n)
		f.remove(n)
	}
	for _, e := range u.Before {
		if now, left := nowAt[e.N], after[e.N]; now != nil && left != nil && reflect.DeepEqual(e.Items, left.Items) {
			f.Entries = append(f.Entries, takenBack(e, left, now))
			continue
		}
		back := *e
		if rev[e.N] > back.Rev {
			back.Rev = rev[e.N]
		}
		back.Rev++
		if extra := since[e.N]; len(extra) > 0 {
			// Recorded since, so after all it had; its own are in the order of
			// their time, which need not be that of their numbers.
			sort.Ints(extra)
			back.Items = append(append([]int{}, back.Items...), extra...)
			back.Fresh = append(append([]int{}, back.Fresh...), extra...)
		}
		if wentOn[e.N] && back.State == Open {
			back.Closing = true
		}
		f.Entries = append(f.Entries, &back)
	}
	sort.Slice(f.Entries, func(i, j int) bool { return f.Entries[i].N < f.Entries[j].N })
	movedOn := map[string]int{}
	for key, was := range u.Sessions {
		s := f.session(key)
		if s.Current == was.AfterCurrent {
			s.Current = was.Current
		} else if was.Current != was.AfterCurrent {
			// It has moved on since, from what is an entry of its own again. One
			// the correction did not move was left on its own terms.
			movedOn[key] = was.Current
		}
		if s.Picked == was.AfterPicked {
			s.Picked, s.PickedAt = was.Picked, was.PickedAt
		}
		if s.BeganEntry == was.AfterBegan {
			s.BeganEntry = was.Began
		}
	}
	for _, s := range f.Sessions {
		if s.Current != 0 && f.Entry(s.Current) == nil {
			s.Current = home(s.Current)
		}
		if s.Picked != 0 && f.Entry(s.Picked) == nil {
			s.Picked = 0
		}
	}
	for key, n := range movedOn {
		f.leave(n, key)
	}
	f.Undo = nil
	return u.What, nil
}

// isOver: the work on e ended, or is about to be summed up as over. Pure.
func isOver(e *Entry) bool { return e != nil && (e.Closing || e.State != Open) }

// takenBack is entry now with only what a correction changed put back: it
// went from before to after, and work and write-ups since then stand. Pure.
func takenBack(before, after, now *Entry) *Entry {
	back := *now
	if before.Title != after.Title {
		back.Title = before.Title
	}
	if before.Continues != after.Continues {
		back.Continues = before.Continues
	}
	if before.State != after.State || before.Closing != after.Closing || !reflect.DeepEqual(before.Done, after.Done) {
		back.State, back.Done, back.Outcome, back.Closing = before.State, before.Done, before.Outcome, before.Closing
	}
	back.ByYou = before.ByYou
	back.Rev++
	return &back
}

func (f *File) refuseRemoved() error {
	if f.Removed == nil {
		return nil
	}
	return fmt.Errorf("%s was removed: its changelog can be read, not changed", f.Ref)
}

func (f *File) mustEntry(n int) (*Entry, error) {
	if err := f.refuseRemoved(); err != nil {
		return nil, err
	}
	if e := f.Entry(n); e != nil {
		return e, nil
	}
	return nil, noEntry(n)
}

// Add begins an entry by hand; the main session goes on with it from the
// developer's next words.
func (f *File) Add(title string, now time.Time) (*Entry, error) {
	if err := f.refuseRemoved(); err != nil {
		return nil, err
	}
	clean := CleanTitle(title)
	if clean == "" {
		return nil, errors.New("an entry needs a title")
	}
	var e *Entry
	err := f.correct("Added", func() error {
		e = f.newEntry(clean, now.UTC(), Main)
		e.ByYou.Title = true
		f.pick(Main, e.N, now)
		return nil
	})
	return e, err
}

// Rename gives entry n a title no write-up changes.
func (f *File) Rename(n int, title string) (*Entry, error) {
	e, err := f.mustEntry(n)
	if err != nil {
		return nil, err
	}
	clean := CleanTitle(title)
	if clean == "" {
		return nil, errors.New("an entry needs a title")
	}
	return e, f.correct("Renamed", func() error {
		e.Title, e.ByYou.Title = clean, true
		e.Rev++
		return nil
	})
}

// Join makes two entries one: n's work goes into into.
func (f *File) Join(n, into int, items map[int]Item) (*Entry, error) {
	e, err := f.mustEntry(n)
	if err != nil {
		return nil, err
	}
	target, err := f.mustEntry(into)
	if err != nil {
		return nil, err
	}
	if e == target {
		return nil, errors.New("an entry cannot be joined with itself")
	}
	return target, f.correct("Joined", func() error {
		f.joinInto(e, target, items)
		return nil
	})
}

// Split takes entry n's work from item on out into an entry of its own.
func (f *File) Split(n, item int, items map[int]Item) (*Entry, error) {
	e, err := f.mustEntry(n)
	if err != nil {
		return nil, err
	}
	at := -1
	for i, seq := range e.Items {
		if seq == item {
			at = i
		}
	}
	if at < 0 {
		return nil, fmt.Errorf("entry %d has no item %d", n, item)
	}
	if at == 0 {
		return nil, errors.New("that is where the entry begins: there is nothing before it to keep")
	}
	var part *Entry
	err = f.correct("Split", func() error {
		first := items[item]
		title := firstWords(textsFrom(e.Items[at:], items))
		if title == "" {
			title = e.Title
		}
		part = f.newEntry(title, first.At, first.Session)
		part.endAs(e)
		part.Updated, part.Owner, part.Closing = e.Updated, e.Owner, e.Closing
		part.Items = append(part.Items, e.Items[at:]...)
		e.Items = append([]int{}, e.Items[:at]...)
		e.Fresh, part.Fresh = parted(e.Fresh, part.Items)
		kept := []Step{}
		for _, s := range e.Steps {
			if contains(part.Items, s.Item) {
				part.Steps = append(part.Steps, s)
			} else {
				kept = append(kept, s)
			}
		}
		e.Steps = kept
		// Whoever is on it is at its end, which is the new entry's.
		for _, s := range f.Sessions {
			if s.Current != n {
				continue
			}
			s.Current = part.N
			if s.BeganEntry == n {
				s.BeganEntry = part.N
			}
		}
		last := items[e.Items[len(e.Items)-1]]
		if e.Done != nil && e.Done.Equal(e.Updated) {
			// Done the day it was last worked on, which is each part's own now.
			at := last.At
			e.Done = &at
		}
		e.Updated, e.Owner = last.At, last.Session
		if e.State == Open {
			e.Closing = true
		}
		e.ByYou.Links, part.ByYou.Links = true, true
		e.Restate, part.Restate = true, true
		e.Rev++
		return nil
	})
	return part, err
}

// Unlink removes what entry n says it continues.
func (f *File) Unlink(n int) (*Entry, error) {
	e, err := f.mustEntry(n)
	if err != nil {
		return nil, err
	}
	if e.Continues == 0 {
		return nil, fmt.Errorf("entry %d continues no other", n)
	}
	return e, f.correct("Link removed", func() error {
		e.Continues, e.ByYou.Links = 0, true
		e.Rev++
		return nil
	})
}

// MarkDone finishes entry n on the developer's word.
func (f *File) MarkDone(n int, now time.Time) (*Entry, error) {
	return f.finish(n, "Marked as done", "Done", &now)
}

// CloseUnfinished puts away work that nobody goes on with, on the day it was
// last worked on: closing old ones is no work of today.
func (f *File) CloseUnfinished(n int) (*Entry, error) {
	return f.finish(n, "Closed as unfinished", Unfinished, nil)
}

// finish: at nil is when it was last worked on.
func (f *File) finish(n int, what, outcome string, at *time.Time) (*Entry, error) {
	e, err := f.mustEntry(n)
	if err != nil {
		return nil, err
	}
	if e.State == Done {
		return nil, fmt.Errorf("entry %d is done already", n)
	}
	return e, f.correct(what, func() error {
		done := e.Updated
		if at != nil {
			done = at.UTC()
		}
		e.State, e.Done, e.Outcome, e.Closing = Done, &done, outcome, false
		e.ByYou.State = true
		e.Rev++
		for _, s := range f.Sessions {
			if s.Picked == n {
				// Over after all: the next words are not for it.
				s.Picked, s.PickedAt = 0, time.Time{}
			}
		}
		return nil
	})
}

// GoOn has the main session go on with entry n from the developer's next
// words: the entry itself while it is unfinished, else a new one after it,
// however lately it was done. A session that comes back to work it has just
// left did not end it (reopenWithin); the developer sees it done, and goes on.
func (f *File) GoOn(n int, now time.Time) (*Entry, error) {
	e, err := f.mustEntry(n)
	if err != nil {
		return nil, err
	}
	next := e
	err = f.correct("Continued", func() error {
		if e.State == Done {
			next = f.newEntry(e.Title, now.UTC(), Main)
			next.Continues = n
		} else {
			e.State, e.Closing = Open, false
			e.Rev++
		}
		f.pick(Main, next.N, now)
		return nil
	})
	return next, err
}

// drop takes entry n out of every record. What came before it cannot be
// undone any more: the undo could hold its words.
func (f *File) drop(n int) {
	f.remove(n)
	f.Undo = nil
	for _, e := range f.Entries {
		if e.Continues == n {
			e.Continues = 0
		}
	}
	for _, s := range f.Sessions {
		if s.Current == n {
			s.Current = 0
		}
		if s.Picked == n {
			s.Picked = 0
		}
	}
}

func textsFrom(seqs []int, items map[int]Item) []Item {
	var out []Item
	for _, seq := range seqs {
		out = append(out, items[seq])
	}
	return out
}

func parted(list, taken []int) (left, right []int) {
	left, right = []int{}, []int{}
	for _, v := range list {
		if contains(taken, v) {
			right = append(right, v)
		} else {
			left = append(left, v)
		}
	}
	return left, right
}
