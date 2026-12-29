package changelog

import (
	"sort"
	"strings"
	"unicode"
)

// Brief is what a session is told of the changelog ahead of the developer's
// words: where it is, and what it could go back to.
type Brief struct {
	Current *BriefEntry  `json:"current"`
	Earlier []BriefEntry `json:"earlier"`
	// Related are earlier entries like the one it just began, with what they
	// came to.
	Related []BriefEntry `json:"related"`
}

// BriefEntry names an entry to a session.
type BriefEntry struct {
	N       int    `json:"n"`
	Title   string `json:"title"`
	State   State  `json:"state"`
	Outcome string `json:"outcome,omitempty"`
	Summary string `json:"summary,omitempty"`
}

func (e *Entry) named() BriefEntry {
	return BriefEntry{N: e.N, Title: e.Title, State: e.State, Outcome: e.Outcome}
}

const (
	maxEarlier = 10
	maxRelated = 3
)

// BriefFor is session key's brief. Pure.
func (f *File) BriefFor(key string) Brief {
	b := Brief{Earlier: []BriefEntry{}, Related: []BriefEntry{}}
	current, main := 0, 0
	if s := f.Sessions[key]; s != nil {
		current = s.Current
		if s.Picked != 0 {
			current = s.Picked
		}
		for _, n := range s.Related {
			if e := f.Entry(n); e != nil {
				named := e.named()
				named.Summary = cleanLine(e.Summary, 300)
				b.Related = append(b.Related, named)
			}
		}
	}
	if e := f.Entry(current); e != nil {
		named := e.named()
		b.Current = &named
	}
	// What the main session is on comes first for a task that has not begun:
	// it is most often a part of that.
	if s := f.Sessions[Main]; s != nil && key != Main {
		main = s.Current
	}
	if e := f.Entry(main); e != nil && main != current {
		b.Earlier = append(b.Earlier, e.named())
	}
	for _, e := range recent(f.Entries) {
		if e.N == current || e.N == main || len(b.Earlier) >= maxEarlier {
			continue
		}
		b.Earlier = append(b.Earlier, e.named())
	}
	return b
}

// recent is entries, the last worked on first.
func recent(entries []*Entry) []*Entry {
	out := append([]*Entry{}, entries...)
	sort.SliceStable(out, func(i, j int) bool { return out[i].Updated.After(out[j].Updated) })
	return out
}

// related is the entries whose title or summary share at least two telling
// words with title, the closest first.
func (f *File) related(title string) []int {
	want := tellingWords(title)
	type scored struct{ n, hits int }
	var hits []scored
	for _, e := range recent(f.Entries) {
		have := tellingWords(e.Title + " " + e.Summary)
		n := 0
		for w := range want {
			if have[w] {
				n++
			}
		}
		if n >= 2 {
			hits = append(hits, scored{e.N, n})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].hits > hits[j].hits })
	var out []int
	for _, h := range hits {
		if len(out) < maxRelated {
			out = append(out, h.n)
		}
	}
	return out
}

// tellingWords are the words long enough to be about something. Pure.
func tellingWords(s string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if len([]rune(w)) >= 4 {
			out[w] = true
		}
	}
	return out
}
