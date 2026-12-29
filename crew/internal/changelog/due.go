package changelog

import (
	"sort"
	"strconv"
	"time"
)

const (
	// dueItems and dueQuiet: an entry is summed up again after this much, or
	// once the work pauses this long. Fewer runs, each with the whole stretch.
	dueItems = 40
	dueQuiet = 15 * time.Minute
	// abandonedAfter: an entry no session is on any more (set aside when a
	// task's work was handed over) ends after a day without a word.
	abandonedAfter = 24 * time.Hour

	// What one write-up reads: the rest stays fresh for the next.
	maxJobItems = 150
	maxJobRunes = 60_000
	maxOthers   = 12
)

// Job is one entry whose summary is due, with all a write-up needs.
type Job struct {
	Ref string `json:"ref"`
	N   int    `json:"n"`
	Rev int    `json:"rev"`
	// Started tells this entry from one a new changelog gave the same number.
	Started time.Time `json:"started"`
	Title   string    `json:"title"`
	Summary string    `json:"summary"`
	State   State     `json:"state"`
	Outcome string    `json:"outcome"`
	Steps   []Step    `json:"steps"`
	Items   []Item    `json:"items"`
	Closing bool      `json:"closing"`
	Others  []Other   `json:"others"`
}

// Other is another entry of about the same time, for a write-up to say this one is the same
// work or goes on from it.
type Other struct {
	N       int       `json:"n"`
	Title   string    `json:"title"`
	Summary string    `json:"summary"`
	State   State     `json:"state"`
	Outcome string    `json:"outcome"`
	Started time.Time `json:"started"`
}

// SettleGone closes what a task that is closed or removed was on. Reports
// whether anything changed. isLive says whether task n is still open.
func (f *File) SettleGone(now time.Time, isLive func(n int) bool) bool {
	changed := false
	for key, s := range f.Sessions {
		n, err := strconv.Atoi(key)
		if err != nil || isLive(n) {
			continue
		}
		r := recorder{f: f, s: s, key: key}
		r.settle()
		delete(f.Sessions, key)
		if s.Current != 0 {
			f.leave(s.Current, key)
		}
		changed = true
	}
	for _, e := range f.Entries {
		if e.State != Open || e.Closing || f.isOn(e.N) || now.Sub(e.Updated) < abandonedAfter {
			continue
		}
		f.leave(e.N, e.Owner)
		changed = true
	}
	return changed
}

// isOn: a session is on entry n, or will be with the developer's next words.
func (f *File) isOn(n int) bool {
	for _, s := range f.Sessions {
		if s.Current == n || s.Picked == n {
			return true
		}
	}
	return false
}

// Due is what needs a write-up now. An entry with nothing new has none. Pure.
func (f *File) Due(now time.Time) []*Entry {
	var out []*Entry
	if f.Removed != nil {
		return out
	}
	for _, e := range f.Entries {
		quiet := now.Sub(e.Updated) >= dueQuiet
		if e.Closing || e.Restate || len(e.Fresh) >= dueItems || (len(e.Fresh) > 0 && quiet) {
			out = append(out, e)
		}
	}
	return out
}

// JobFor is entry e's write-up. Pure.
func (f *File) JobFor(e *Entry, items map[int]Item) Job {
	job := Job{Ref: f.Ref, N: e.N, Rev: e.Rev, Started: e.Started, Title: e.Title, Summary: e.Summary, State: e.State, Outcome: e.Outcome, Steps: e.Steps, Items: []Item{}, Closing: e.Closing, Others: []Other{}}
	runes := 0
	for _, seq := range e.Fresh {
		it, ok := items[seq]
		if !ok {
			// Its line is gone: named with no text, so the write-up still clears it.
			it = Item{Seq: seq, Kind: Note, At: e.Updated}
		}
		runes += len([]rune(it.Text))
		if len(job.Items) >= maxJobItems || (runes > maxJobRunes && len(job.Items) > 0) {
			job.Closing = false
			break
		}
		job.Items = append(job.Items, it)
	}
	for _, o := range nearest(f.Entries, e) {
		if o.N == e.N || len(job.Others) >= maxOthers {
			continue
		}
		job.Others = append(job.Others, Other{N: o.N, Title: o.Title, Summary: clip(o.Summary, 300), State: o.State, Outcome: o.Outcome, Started: o.Started})
	}
	return job
}

// nearest is entries by how far in time they are from e, the last worked on
// first among equals: the same work is in one of those, for an entry of last
// month as for today's.
func nearest(entries []*Entry, e *Entry) []*Entry {
	gap := func(o *Entry) time.Duration {
		return max(0, o.Started.Sub(e.Updated), e.Started.Sub(o.Updated))
	}
	out := recent(entries)
	sort.SliceStable(out, func(i, j int) bool { return gap(out[i]) < gap(out[j]) })
	return out
}
