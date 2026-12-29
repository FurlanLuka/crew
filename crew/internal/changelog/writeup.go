package changelog

import (
	"errors"
	"regexp"
	"sort"
	"strings"
	"time"
)

// WriteUp is a model's answer for one entry. Everything in it is checked:
// numbers have to be ones it was shown, and what the developer settled stays.
type WriteUp struct {
	Rev     int       `json:"rev"`
	Started time.Time `json:"started"`
	// Closing: it was asked how the work ended. Others are the entries it was
	// shown then.
	Closing  bool          `json:"closing"`
	Others   []int         `json:"others"`
	Read     []int         `json:"read"`
	Title    string        `json:"title"`
	Summary  string        `json:"summary"`
	Outcome  string        `json:"outcome"`
	Finished bool          `json:"finished"`
	Steps    []WrittenStep `json:"steps"`
	// SameAs: another session carried this very work on, so the two are one
	// entry. Continues: later work that builds on that one. 0 is neither.
	SameAs    int `json:"same_as"`
	Continues int `json:"continues"`
}

// WrittenStep is a step as the model wrote it.
type WrittenStep struct {
	Item int    `json:"item"`
	Kind string `json:"kind"`
	Text string `json:"text"`
}

// ErrStale: the entry was corrected while its write-up was being made. The
// next round reads it as it is now.
var ErrStale = errors.New("the entry changed meanwhile")

// ApplyWriteUp puts a write-up on entry n and returns the entry it ended up
// on. Pure.
func (f *File) ApplyWriteUp(n int, w WriteUp, items map[int]Item) (*Entry, error) {
	e := f.Entry(n)
	// Joined with another meanwhile, or deleted.
	if e == nil || e.Rev != w.Rev || !e.Started.Equal(w.Started) {
		return nil, ErrStale
	}
	e.Rev++
	fresh := []int{}
	for _, seq := range e.Fresh {
		if !contains(w.Read, seq) {
			fresh = append(fresh, seq)
		}
	}
	e.Fresh, e.Restate = fresh, false
	if title := CleanTitle(w.Title); title != "" && !e.ByYou.Title {
		e.Title = title
	}
	if summary := cleanText(w.Summary, maxSummary); summary != "" {
		e.Summary = summary
	}
	for _, step := range w.Steps {
		it, ok := items[step.Item]
		text := cleanText(step.Text, maxStep)
		if !ok || text == "" || !contains(w.Read, step.Item) || !contains(e.Items, step.Item) {
			continue
		}
		e.Steps = append(e.Steps, Step{At: it.At, Kind: stepKind(step.Kind), Text: text, Item: step.Item})
	}
	sortSteps(e.Steps)
	// Only the last word on an entry says how it ended: more came in, or its
	// session is back on it, and it did not end. One asked while the work went
	// on was not asked how it ended: the entry stays closing, and due.
	if !e.Closing || !w.Closing || len(e.Fresh) > 0 {
		return e, nil
	}
	e.Closing = false
	if !e.ByYou.State {
		f.end(e, w, items)
	}
	if e.ByYou.Links {
		return e, nil
	}
	shown := func(n int) *Entry {
		if !contains(w.Others, n) {
			return nil
		}
		return f.Entry(n)
	}
	continues := w.Continues
	if into := shown(w.SameAs); into != nil && into != e {
		if f.mayJoin(e, into) {
			f.joinInto(e, into, items)
			// The way back out of an earlier correction no longer leads anywhere.
			f.Undo = nil
			return into, nil
		}
		if into.isClosedByYou() {
			continues = into.N
		}
	}
	if from := shown(continues); from != nil && from != e && e.Continues == 0 && from.Started.Before(e.Started) {
		e.Continues = from.N
	}
	return e, nil
}

// mayJoin: a model's word is enough to make e and into one. Not when the
// developer named e, set into's links or closed it; nor when e is known to go
// on from it, which is what is done being picked up again.
func (f *File) mayJoin(e, into *Entry) bool {
	return !e.ByYou.Title && !into.ByYou.Links && !into.isClosedByYou() && !f.leadsTo(e.Continues, into.N)
}

func (e *Entry) isClosedByYou() bool { return e.State == Done && e.ByYou.State }

// endAs has e stand where from stands, and says whose word that is.
func (e *Entry) endAs(from *Entry) {
	e.State, e.Done, e.Outcome, e.ByYou.State = from.State, from.Done, from.Outcome, from.ByYou.State
}

func (f *File) end(e *Entry, w WriteUp, items map[int]Item) {
	if !w.Finished {
		e.State, e.Done, e.Outcome = Left, nil, ""
		return
	}
	at := e.Updated
	e.State, e.Done, e.Outcome = Done, &at, outcomeOf(w.Outcome, e, items)
}

// outcomeOf keeps an outcome crew knows. Merged and Released are facts it
// recorded or did not: a model's word is not enough for either.
func outcomeOf(said string, e *Entry, items map[int]Item) string {
	needs := map[string]Kind{"Merged": Merged, "Released": Released}
	for _, o := range Outcomes {
		if !strings.EqualFold(o, strings.TrimSpace(said)) {
			continue
		}
		kind, isFact := needs[o]
		if !isFact {
			return o
		}
		for _, seq := range e.Items {
			if items[seq].Kind == kind {
				return o
			}
		}
	}
	return "Done"
}

// joinInto moves everything of e into into and removes e.
func (f *File) joinInto(e, into *Entry, items map[int]Item) {
	wasOn := f.isOn(into.N)
	into.Items = inOrder(items, into.Items, e.Items)
	into.Fresh = inOrder(items, into.Fresh, e.Fresh)
	into.Steps = append(into.Steps, e.Steps...)
	sortSteps(into.Steps)
	if e.Started.Before(into.Started) {
		into.Started = e.Started
	}
	if e.Updated.After(into.Updated) {
		into.Updated = e.Updated
		into.Owner = e.Owner
		// The later of the two says where the work stands.
		if !into.ByYou.State {
			into.endAs(e)
			// Closed by hand, and still being worked on under the other.
			into.ByYou.State = e.ByYou.State && !wasOn
		}
	}
	if into.Continues == e.N {
		into.Continues = 0
	}
	if into.Continues == 0 && !f.leadsTo(e.Continues, into.N) {
		into.Continues = e.Continues
	}
	for _, o := range f.Entries {
		if o.Continues == e.N && o != into {
			o.Continues = into.N
		}
	}
	for _, s := range f.Sessions {
		if s.Current == e.N {
			s.Current = into.N
		}
		if s.Picked == e.N {
			s.Picked = into.N
		}
		if s.BeganEntry == e.N {
			s.BeganEntry = into.N
		}
	}
	isOn := f.isOn(into.N)
	if isOn && !into.ByYou.State {
		into.State, into.Done, into.Outcome = Open, nil, ""
	}
	into.Rev++
	into.Restate = true
	into.Closing = !isOn && into.State == Open
	f.remove(e.N)
}

// leadsTo: entry n is target, or continues it through others.
func (f *File) leadsTo(n, target int) bool {
	for seen := 0; n != 0 && seen <= len(f.Entries); seen++ {
		if n == target {
			return true
		}
		e := f.Entry(n)
		if e == nil {
			return false
		}
		n = e.Continues
	}
	return false
}

func (f *File) remove(n int) {
	kept := f.Entries[:0:0]
	for _, e := range f.Entries {
		if e.N != n {
			kept = append(kept, e)
		}
	}
	f.Entries = kept
}

func stepKind(kind string) string {
	for _, k := range StepKinds {
		if strings.EqualFold(k, kind) {
			return k
		}
	}
	return "found"
}

func sortSteps(steps []Step) {
	sort.SliceStable(steps, func(i, j int) bool { return steps[i].At.Before(steps[j].At) })
}

// inOrder is two entries' items by when they happened: work brought in later
// from an earlier conversation has the higher numbers. Pure.
func inOrder(items map[int]Item, a, b []int) []int {
	out := append(append([]int{}, a...), b...)
	sort.Slice(out, func(i, j int) bool {
		if at, other := items[out[i]].At, items[out[j]].At; !at.Equal(other) {
			return at.Before(other)
		}
		return out[i] < out[j]
	})
	return out
}

// blank is what a run of blank lines becomes: one.
var blank = regexp.MustCompile(`\n{3,}`)

func cleanText(s string, max int) string {
	return clip(strings.TrimSpace(blank.ReplaceAllString(s, "\n\n")), max)
}
