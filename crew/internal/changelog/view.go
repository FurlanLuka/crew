package changelog

import (
	"sort"
	"time"
)

// View is an entry as crew prints it: numbers turned into what they name.
type View struct {
	N           int        `json:"n"`
	Title       string     `json:"title"`
	Summary     string     `json:"summary"`
	State       State      `json:"state"`
	Outcome     string     `json:"outcome"`
	Started     time.Time  `json:"started"`
	Updated     time.Time  `json:"updated"`
	Done        *time.Time `json:"done"`
	Continues   *Link      `json:"continues"`
	ContinuedBy []Link     `json:"continued_by"`
	// Places are the sessions that worked on it, in that order: main, or a
	// task's number.
	Places []string `json:"places"`
	// Unread is how much happened that no write-up has read yet.
	Unread  int  `json:"unread"`
	Closing bool `json:"closing"`
	// Active: a session is on it now.
	Active bool   `json:"active"`
	Latest string `json:"latest"` // the developer's last words on it, shortened
}

// Link names another entry.
type Link struct {
	N       int        `json:"n"`
	Title   string     `json:"title"`
	Summary string     `json:"summary"`
	State   State      `json:"state"`
	Done    *time.Time `json:"done"`
}

// Conversation is one of a session's conversations the entry's work was in.
type Conversation struct {
	Session      string    `json:"session"`
	Conversation string    `json:"conversation"`
	From         time.Time `json:"from"`
	Text         string    `json:"text"` // what it began with
}

// Detail is one entry in full.
type Detail struct {
	View
	Steps         []Step         `json:"steps"`
	Items         []Item         `json:"items"`
	Conversations []Conversation `json:"conversations"`
}

func (f *File) link(n int) *Link {
	e := f.Entry(n)
	if e == nil {
		return nil
	}
	return &Link{N: e.N, Title: e.Title, Summary: clip(e.Summary, 200), State: e.State, Done: e.Done}
}

// ViewOf is entry e for a list. Pure.
func (f *File) ViewOf(e *Entry, items map[int]Item) View {
	v := View{N: e.N, Title: e.Title, Summary: e.Summary, State: e.State, Outcome: e.Outcome, Started: e.Started, Updated: e.Updated, Done: e.Done,
		Continues: f.link(e.Continues), ContinuedBy: []Link{}, Places: []string{}, Unread: len(e.Fresh), Closing: e.Closing, Active: f.isOn(e.N)}
	for _, n := range f.continuedBy(e.N) {
		v.ContinuedBy = append(v.ContinuedBy, *f.link(n))
	}
	seen := map[string]bool{}
	for _, seq := range e.Items {
		it := items[seq]
		if it.Kind == You {
			v.Latest = around(it.Text, nil)
		}
		if it.Session != "" && !seen[it.Session] {
			seen[it.Session] = true
			v.Places = append(v.Places, it.Session)
		}
	}
	return v
}

// stoodAt is when e was done, or else last worked on.
func (e *Entry) stoodAt() time.Time {
	if e.Done != nil {
		return *e.Done
	}
	return e.Updated
}

// Views is every entry for a list: in progress, left, then done, the latest
// first in each: last worked on, or done. Pure.
func (f *File) Views(items map[int]Item) []View {
	out := []View{}
	entries := recent(f.Entries)
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].stoodAt().After(entries[j].stoodAt()) })
	for _, state := range []State{Open, Left, Done} {
		for _, e := range entries {
			if e.State == state {
				out = append(out, f.ViewOf(e, items))
			}
		}
	}
	return out
}

// DetailOf is entry e in full. Pure.
func (f *File) DetailOf(e *Entry, items map[int]Item) Detail {
	d := Detail{View: f.ViewOf(e, items), Steps: e.Steps, Items: []Item{}, Conversations: []Conversation{}}
	seen := map[[2]string]bool{}
	for _, seq := range e.Items {
		it, ok := items[seq]
		if !ok {
			continue
		}
		d.Items = append(d.Items, it)
		id := [2]string{it.Session, it.Conversation}
		if seen[id] {
			continue
		}
		seen[id] = true
		d.Conversations = append(d.Conversations, Conversation{Session: it.Session, Conversation: it.Conversation, From: it.At, Text: around(it.Text, nil)})
	}
	return d
}
