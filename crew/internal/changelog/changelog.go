// Package changelog keeps what was done in a workstream: one entry per piece
// of work, whichever session did it, recorded as the work goes. crew's server
// reads the sessions and hands over what happened; the rules are here, and
// they need no model. A model's write-up of an entry (its summary and its
// steps) comes back through the same door and is checked like anything else.
//
// The files hold the developer's own words. They are theirs alone (0600),
// never logged, and never swept.
package changelog

import (
	"regexp"
	"strings"
	"time"
	"unicode"
)

// Main is the workstream's main session among its sessions; a task is its
// number.
const Main = "main"

// State is where a piece of work stands.
type State string

const (
	Open State = "open"
	// Left is work moved on from before it was finished.
	Left State = "left"
	Done State = "done"
)

// Kind is what an item records.
type Kind string

const (
	You       Kind = "you"        // the developer's words
	Chose     Kind = "chose"      // a question's answer, a plan's approval
	Said      Kind = "said"       // what the session told the developer
	Note      Kind = "note"       // what it wrote on the way
	Commit    Kind = "commit"     // a commit's subject
	PR        Kind = "pr"         // a pull request opened
	Merged    Kind = "merged"     // one merged
	Released  Kind = "released"   // a tag or a release
	Agent     Kind = "agent"      // a helper agent asked
	AgentDone Kind = "agent_done" // and what it reported
)

// isTalk: words of the conversation, which a passing question leaves out.
// What was done meanwhile (a commit, a merge) still belongs to the work.
func (k Kind) isTalk() bool { return k == You || k == Chose || k == Said || k == Note }

func (k Kind) valid() bool {
	switch k {
	case You, Chose, Said, Note, Commit, PR, Merged, Released, Agent, AgentDone:
		return true
	}
	return false
}

// StepKinds are the words a step can start with.
var StepKinds = []string{"asked", "decided", "found", "built", "fixed", "checked", "shipped", "dropped"}

// Unfinished is how an entry ended that the developer closed for good though
// its work was not finished. Theirs alone to say, so no write-up may.
const Unfinished = "Unfinished"

// Outcomes are how a finished entry can have ended.
var Outcomes = []string{"Released", "Merged", "Installed", "Built", "Fixed", "Decided", "Researched", "Replaced", "Dropped", "Done"}

const (
	MaxTitle   = 80
	maxSummary = 1500
	maxStep    = 400
	maxItem    = 8000
)

// Item is one thing that happened, as it was recorded.
type Item struct {
	Seq          int       `json:"seq"`
	At           time.Time `json:"at"`
	Kind         Kind      `json:"kind"`
	Text         string    `json:"text"`
	Session      string    `json:"session"` // Main, else the task's number
	Conversation string    `json:"conversation,omitempty"`
	Message      string    `json:"message,omitempty"`
}

// Step is one line of what changed, written from the item it names.
type Step struct {
	At   time.Time `json:"at"`
	Kind string    `json:"kind"`
	Text string    `json:"text"`
	Item int       `json:"item"`
}

// ByYou is what the developer settled by hand: a write-up leaves it alone.
type ByYou struct {
	Title bool `json:"title,omitempty"`
	State bool `json:"state,omitempty"`
	Links bool `json:"links,omitempty"`
}

// Entry is one piece of work.
type Entry struct {
	N int `json:"n"`
	// Rev moves with every correction and write-up, so a write-up read before
	// one is refused after it.
	Rev       int        `json:"rev"`
	Title     string     `json:"title"`
	Summary   string     `json:"summary"`
	State     State      `json:"state"`
	Outcome   string     `json:"outcome,omitempty"`
	Started   time.Time  `json:"started"`
	Updated   time.Time  `json:"updated"`
	Done      *time.Time `json:"done,omitempty"`
	Owner     string     `json:"owner"` // the session on it last
	Continues int        `json:"continues,omitempty"`
	Steps     []Step     `json:"steps"`
	Items     []int      `json:"items"`
	// Fresh are the items no write-up has read.
	Fresh []int `json:"fresh"`
	// Closing: its session moved on, and the last write-up decides how it ended.
	Closing bool `json:"closing,omitempty"`
	// Restate: its steps changed hands (a join, a split), so its summary is due
	// again though nothing new happened.
	Restate bool  `json:"restate,omitempty"`
	ByYou   ByYou `json:"by_you"`
}

// Session is where one session (the main one or a task) stands.
type Session struct {
	Current int `json:"current,omitempty"`
	// Picked is the entry the developer asked to go on with: current from
	// their next words on, never under a turn already running. PickedAt: words
	// they sent before it are not for it.
	Picked   int       `json:"picked,omitempty"`
	PickedAt time.Time `json:"picked_at,omitzero"`
	Aside    bool      `json:"aside,omitempty"`
	// Running: a turn is under way.
	Running bool `json:"running,omitempty"`
	// Waiting are words (and what followed them) no reply has placed yet;
	// Queued are words sent while a turn ran, which that turn may not have read.
	Waiting []Item `json:"waiting,omitempty"`
	Queued  []Item `json:"queued,omitempty"`
	// Began is the title the session last began work with, and the entry that
	// made: it says "new" again in each message of a turn, and the entry may
	// have another title by then.
	Began      string `json:"began,omitempty"`
	BeganEntry int    `json:"began_entry,omitempty"`
	// Related are earlier entries like the one just begun, told to it once.
	Related []int  `json:"related,omitempty"`
	Batch   string `json:"batch,omitempty"` // the last batch recorded, so a resend is not a repeat
}

// File is a workstream's changelog.
type File struct {
	Ref      string              `json:"ref"`
	Removed  *time.Time          `json:"removed,omitempty"`
	Next     int                 `json:"next"`
	NextItem int                 `json:"next_item"`
	ItemsGen int                 `json:"items_gen"`
	ItemsLen int64               `json:"items_len"`
	NextUndo int                 `json:"next_undo"`
	Sessions map[string]*Session `json:"sessions"`
	Entries  []*Entry            `json:"entries"`
	Undo     *Undo               `json:"undo,omitempty"`
	Backfill *Backfill           `json:"backfill,omitempty"`
	// Recorded is when crew began to record each conversation. It outlives what
	// was recorded: words deleted since, and passing questions never kept, are
	// no reason to read a conversation again.
	Recorded map[string]time.Time `json:"recorded,omitempty"`
	// PastRead are the earlier conversations read already: what the developer
	// deleted of one does not come back.
	PastRead []string `json:"past_read,omitempty"`
	// PastFailed are those that could not be read, whichever request it was.
	PastFailed []Past `json:"past_failed,omitempty"`

	// added are the items placed since the file was read, not yet appended.
	added []Item
}

func newFile(ref string) *File {
	return &File{Ref: ref, Next: 1, NextItem: 1, NextUndo: 1, Sessions: map[string]*Session{}, Entries: []*Entry{}}
}

// Entry is entry n, or nil.
func (f *File) Entry(n int) *Entry {
	for _, e := range f.Entries {
		if e.N == n {
			return e
		}
	}
	return nil
}

func (f *File) session(key string) *Session {
	s := f.Sessions[key]
	if s == nil {
		s = &Session{}
		f.Sessions[key] = s
	}
	return s
}

func (f *File) newEntry(title string, at time.Time, owner string) *Entry {
	e := &Entry{N: f.Next, Rev: 1, Title: title, State: Open, Started: at, Updated: at, Owner: owner, Steps: []Step{}, Items: []int{}, Fresh: []int{}}
	f.Next++
	f.Entries = append(f.Entries, e)
	return e
}

// continuedBy is the entries that carry entry n on.
func (f *File) continuedBy(n int) []int {
	out := []int{}
	for _, e := range f.Entries {
		if e.Continues == n {
			out = append(out, e.N)
		}
	}
	return out
}

var spaces = regexp.MustCompile(`\s+`)

// CleanTitle makes a title one short line. Titles go back into sessions'
// prompts in crew's own voice, so nothing in one can pass for markup or end
// the quotes around it. Pure.
func CleanTitle(s string) string { return cleanLine(s, MaxTitle) }

func cleanLine(s string, max int) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '<' || r == '>' || r == '"':
			return -1
		case unicode.IsControl(r):
			return ' '
		// Joiners, direction marks and tags: there, and not to be seen.
		case unicode.Is(unicode.Cf, r):
			return -1
		}
		return r
	}, s)
	return clip(strings.TrimSpace(spaces.ReplaceAllString(s, " ")), max)
}

// clip shortens s to at most max runes, at a word when there is one, with an
// ellipsis. Pure.
func clip(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	cut := string(r[:max-1])
	if i := strings.LastIndexByte(cut, ' '); i > len(cut)/2 {
		cut = cut[:i]
	}
	return strings.TrimRight(cut, " ,.;:") + "…"
}

func contains(list []int, n int) bool {
	for _, v := range list {
		if v == n {
			return true
		}
	}
	return false
}
