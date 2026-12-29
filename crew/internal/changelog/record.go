package changelog

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Event is one thing crew's server saw in a session, in the order it saw it.
type Event struct {
	Type string    `json:"type"` // you | mark | item | turn_ended | handed | cleared | stopped
	At   time.Time `json:"at"`

	// you, item
	Kind         Kind   `json:"kind,omitempty"`
	Text         string `json:"text,omitempty"`
	Conversation string `json:"conversation,omitempty"`
	Message      string `json:"message,omitempty"`

	// mark: what the session said its reply belongs to
	Is    string `json:"is,omitempty"` // same | new | aside | back
	Title string `json:"title,omitempty"`
	Entry int    `json:"entry,omitempty"`

	// turn_ended: the messages the turn answered; nil when Claude did not say
	Answered *[]string `json:"answered,omitempty"`

	// handed: the task whose work the main session goes on with
	Task int `json:"task,omitempty"`
}

// Batch is what the server hands over at once. Its id makes a resend after a
// lost answer harmless.
type Batch struct {
	ID     string  `json:"batch"`
	Events []Event `json:"events"`
}

// reopenWithin: work picked up again this soon was not finished after all, so
// it goes on as the same entry instead of a second one.
const reopenWithin = 2 * time.Hour

// Record applies what happened in one session. An event it cannot use is
// skipped: nothing a session does may be refused over its changelog. Pure.
func (f *File) Record(key string, b Batch) {
	s := f.session(key)
	if b.ID != "" && s.Batch == b.ID {
		return
	}
	s.Batch = b.ID
	r := recorder{f: f, s: s, key: key}
	for _, ev := range b.Events {
		f.recording(ev.Conversation, ev.At)
		r.apply(ev)
	}
}

type recorder struct {
	f   *File
	s   *Session
	key string
}

func (r *recorder) apply(ev Event) {
	switch ev.Type {
	case "you":
		r.told(ev)
	case "mark":
		r.marked(ev)
	case "item":
		r.happened(ev)
	case "turn_ended":
		r.turnEnded(ev)
	case "handed":
		r.handed(ev)
	case "cleared":
		r.settle()
		r.move(0, ev.At)
		r.s.Related = nil
	case "stopped":
		r.settle()
		r.s.Running = false
	}
}

// told: the developer's words. At rest they wait for the reply, which says
// what they are about. Sent while a turn runs, that turn may not read them:
// they wait for its end, and its own work goes on where it was.
func (r *recorder) told(ev Event) {
	it := itemOf(ev, You, r.key)
	if r.s.Running {
		r.s.Queued = append(r.s.Queued, it)
		return
	}
	if r.isForPick(it) {
		r.takePicked(ev.At)
	}
	r.s.Related = nil
	r.s.Running = true
	r.s.Waiting = append(r.s.Waiting, it)
}

// isForPick: words sent since the developer asked to go on with an entry.
func (r *recorder) isForPick(it Item) bool {
	return r.s.Picked != 0 && !it.At.Before(r.s.PickedAt)
}

// pick: the developer's next words in session key go to entry n.
func (f *File) pick(key string, n int, at time.Time) {
	s := f.session(key)
	s.Picked, s.PickedAt = n, at.UTC()
}

// takePicked: the developer's words go to the entry they asked to go on with.
func (r *recorder) takePicked(at time.Time) {
	picked := r.s.Picked
	if picked == 0 {
		return
	}
	r.s.Picked = 0
	if n := r.goOn(picked, at); n != 0 {
		r.move(n, at)
	}
}

func (r *recorder) happened(ev Event) {
	if !ev.Kind.valid() || ev.Kind == You {
		return
	}
	// A turn the session began by itself (a helper came back): words sent now
	// are not what it is answering.
	r.s.Running = true
	it := itemOf(ev, ev.Kind, r.key)
	if len(r.s.Waiting) > 0 {
		r.s.Waiting = append(r.s.Waiting, it)
		return
	}
	r.place([]Item{it})
}

func (r *recorder) marked(ev Event) {
	r.s.Running = true
	before := r.s.Current
	switch ev.Is {
	case "same":
		r.s.Aside = false
		if r.s.Current == 0 {
			// Nothing to go on with, though the session thinks there is: only the
			// developer's words can start an entry then.
			if first := firstWords(r.s.Waiting); first != "" {
				r.start(first, ev.At)
			}
		}
	case "aside":
		r.s.Aside = true
	case "new":
		r.s.Aside = false
		title := CleanTitle(ev.Title)
		if title == "" {
			title = firstWords(append(append([]Item{}, r.s.Waiting...), r.s.Queued...))
		}
		if title == "" {
			return
		}
		r.start(title, ev.At)
	case "back":
		r.s.Aside = false
		if r.carriesOn(ev.Entry) {
			// Said again in each message of a turn.
			break
		}
		if n := r.goOn(ev.Entry, ev.At); n != 0 {
			r.move(n, ev.At)
		}
	default:
		return
	}
	isElsewhere := ev.Is == "new" || ev.Is == "back"
	if len(r.s.Waiting) > 0 {
		if isElsewhere {
			r.placeElsewhere()
			return
		}
		r.placeWaiting()
		return
	}
	// The turn turned to something else: what was said meanwhile is why. The
	// same mark again, in its next message, leaves words for a pick to it.
	isAgain := r.s.Current == before && r.firstForPick(r.s.Queued) >= 0
	if isElsewhere && !isAgain && len(r.s.Queued) > 0 {
		r.dropPick(r.s.Queued)
		r.placeQueued()
	}
}

// carriesOn: the session is already on what goes on with finished entry n.
func (r *recorder) carriesOn(n int) bool {
	e, named := r.f.Entry(r.s.Current), r.f.Entry(n)
	return e != nil && named != nil && named.State == Done && e.State != Done && e.Continues == n
}

// placeElsewhere: the reply went to another piece of work than the one picked.
// Waiting words from before the pick are what it answers; the later ones stay
// for the pick until a turn has read them (turnEnded).
func (r *recorder) placeElsewhere() {
	items := r.s.Waiting
	at := r.firstForPick(items)
	if at <= 0 {
		r.dropPick(items)
		r.placeWaiting()
		return
	}
	now, later := r.splitForPick(items)
	r.s.Waiting = nil
	r.s.Queued = append(later, r.s.Queued...)
	r.place(now)
}

// splitForPick parts the developer's words for the pick from the rest.
func (r *recorder) splitForPick(items []Item) (rest, forPick []Item) {
	for _, it := range items {
		if it.Kind == You && r.isForPick(it) {
			forPick = append(forPick, it)
		} else {
			rest = append(rest, it)
		}
	}
	return rest, forPick
}

// dropPick: the words the pick was for went elsewhere, so it is not for later
// ones.
func (r *recorder) dropPick(words []Item) {
	picked := r.s.Picked
	if r.firstForPick(words) < 0 {
		return
	}
	r.s.Picked = 0
	if e := r.f.Entry(picked); e != nil {
		r.f.leave(picked, e.Owner)
	}
}

// firstForPick is where in items the words for the pick begin; -1: nowhere.
func (r *recorder) firstForPick(items []Item) int {
	return slices.IndexFunc(items, func(it Item) bool { return it.Kind == You && r.isForPick(it) })
}

func (r *recorder) turnEnded(ev Event) {
	answered := func(it Item) bool {
		if ev.Answered == nil {
			return true
		}
		for _, id := range *ev.Answered {
			if id == it.Message {
				return true
			}
		}
		return false
	}
	var early []Item
	if len(r.s.Waiting) > 0 && !answered(r.s.Waiting[0]) {
		// Another turn ended first; theirs is still to come.
		early = r.s.Waiting
		r.s.Waiting = nil
	}
	// No reply was marked: the words go where the session already was.
	r.placeWaiting()
	var read, picked, unread []Item
	var pickedAt time.Time
	for _, it := range r.s.Queued {
		isPicked := r.isForPick(it)
		if isPicked && pickedAt.IsZero() {
			pickedAt = it.At
		}
		switch {
		case !answered(it):
			unread = append(unread, it)
		case isPicked:
			picked = append(picked, it)
		default:
			read = append(read, it)
		}
	}
	r.s.Queued = nil
	r.place(read)
	early = append(early, unread...)
	isOlder := func(it Item) bool { return it.Kind == You && !r.isForPick(it) }
	if !pickedAt.IsZero() && (len(picked) > 0 || !slices.ContainsFunc(early, isOlder)) {
		// Sent after the pick, so they are for it, whichever turn reads them.
		// Words from before it that no turn has read go first (placeWaiting).
		r.takePicked(pickedAt)
	}
	r.place(picked)
	r.s.Aside = false
	r.s.Waiting = early
	r.s.Running = len(r.s.Waiting) > 0
}

// handed: the main session was given a task's finished work. It goes on with
// the task's entry; its own stays where it was, set aside and not over.
func (r *recorder) handed(ev Event) {
	if ev.Task == 0 {
		return
	}
	// It begins a turn of its own: words sent now are not what that one answers.
	r.s.Running = true
	key := strconv.Itoa(ev.Task)
	from := r.f.Sessions[key]
	at := r.f.lastOf(key)
	if from != nil && from.Current != 0 {
		at = r.f.Entry(from.Current)
	}
	if at == nil {
		return
	}
	// Words for an entry the developer picked wait for the turn that reads them.
	rest, forPick := r.splitForPick(append(slices.Clone(r.s.Waiting), r.s.Queued...))
	r.s.Waiting, r.s.Queued = rest, nil
	r.settle()
	r.s.Queued = forPick
	n := r.goOn(at.N, ev.At)
	r.s.Current = n
	if from != nil {
		from.Current = n
	}
	r.f.Entry(n).Owner = r.key
}

// lastOf is what session key worked on last: a task closed before its
// hand-over arrives has no session any more.
func (f *File) lastOf(key string) *Entry {
	for _, e := range recent(f.Entries) {
		if e.Owner == key {
			return e
		}
	}
	return nil
}

// settle places whatever waits on what the session is at.
func (r *recorder) settle() {
	r.s.Aside = false
	r.placeWaiting()
	r.placeQueued()
}

func (r *recorder) placeWaiting() {
	items := r.s.Waiting
	r.s.Waiting = nil
	r.placeByPick(items)
}

func (r *recorder) placeQueued() {
	items := r.s.Queued
	r.s.Queued = nil
	r.placeByPick(items)
}

func (r *recorder) placeByPick(items []Item) {
	if at := r.firstForPick(items); at >= 0 {
		// Those from before the pick stay with the work they were about.
		r.place(items[:at])
		r.takePicked(items[at].At)
		items = items[at:]
	}
	r.place(items)
}

// start begins a piece of work, or goes on with the unfinished one of that
// very title: a session says "new" again in each message of its turn.
func (r *recorder) start(title string, at time.Time) {
	// The one it began by that title first: a split leaves the title behind.
	if e := r.f.Entry(r.s.BeganEntry); e != nil && e.State != Done && strings.EqualFold(r.s.Began, title) {
		r.move(r.goOn(e.N, at), at)
		return
	}
	for _, e := range r.f.Entries {
		if e.State != Done && strings.EqualFold(e.Title, title) {
			r.move(r.goOn(e.N, at), at)
			return
		}
	}
	related := r.f.related(title)
	e := r.f.newEntry(title, at, r.key)
	r.move(e.N, at)
	r.s.Began, r.s.BeganEntry = title, e.N
	r.s.Related = related
}

// goOn is the entry that carries n on: n itself when it was not finished, or
// only just was; else a new one that names it, since what is done keeps its
// history. 0 when there is no n.
func (r *recorder) goOn(n int, at time.Time) int {
	e := r.f.Entry(n)
	if e == nil {
		return 0
	}
	recent := e.Done != nil && at.Sub(*e.Done) < reopenWithin && !e.ByYou.State
	if e.State == Done && !recent {
		next := r.f.newEntry(e.Title, at, r.key)
		next.Continues = n
		return next.N
	}
	e.State, e.Done, e.Outcome, e.Closing = Open, nil, "", false
	return n
}

// move puts the session on entry n (0: on none). The one it leaves is closing
// when it was this session's and nobody else is on it.
func (r *recorder) move(n int, at time.Time) {
	left := r.s.Current
	r.s.Current = n
	if left == 0 || left == n {
		return
	}
	r.f.leave(left, r.key)
}

// leave: session key is off entry n.
func (f *File) leave(n int, key string) {
	e := f.Entry(n)
	if e == nil || e.State != Open || e.Owner != key {
		return
	}
	if f.isOn(n) {
		return
	}
	if len(e.Items) == 0 {
		// Added by hand and never worked on: nothing to sum up.
		e.State = Left
		return
	}
	e.Closing = true
}

// place files items under the session's entry. A passing question is not
// kept: neither are words with no entry to go to.
func (r *recorder) place(items []Item) {
	var kept []Item
	hasWords := false
	for _, it := range items {
		if r.s.Aside && it.Kind.isTalk() {
			continue
		}
		hasWords = hasWords || it.Kind == You || it.Kind == Chose
		kept = append(kept, it)
	}
	if len(kept) == 0 || r.s.Current == 0 {
		return
	}
	e := r.f.Entry(r.s.Current)
	if e == nil {
		return
	}
	// Words on finished work begin its next piece. What a session still says
	// after the developer marked it done is the end of the old one.
	if e.State == Done && hasWords {
		r.s.Current = r.goOn(e.N, kept[0].At)
		e = r.f.Entry(r.s.Current)
	}
	if e.State == Left {
		e.State = Open
	}
	r.f.file(e, kept)
	e.Owner = r.key
	e.Closing = false
}

// file puts items in entry e, numbered as they come.
func (f *File) file(e *Entry, items []Item) {
	for _, it := range items {
		it.Seq = f.NextItem
		f.NextItem++
		f.added = append(f.added, it)
		e.Items = append(e.Items, it.Seq)
		e.Fresh = append(e.Fresh, it.Seq)
		if it.At.After(e.Updated) {
			e.Updated = it.At
		}
		// The words that began it came before the reply that named it.
		if it.At.Before(e.Started) {
			e.Started = it.At
		}
	}
}

func itemOf(ev Event, kind Kind, key string) Item {
	return Item{At: ev.At.UTC(), Kind: kind, Text: clip(strings.TrimSpace(ev.Text), maxItem), Session: key, Conversation: ev.Conversation, Message: ev.Message}
}

// firstWords is a title made of the developer's words, for work no session
// named.
func firstWords(items []Item) string {
	for _, it := range items {
		if it.Kind == You {
			line, _, _ := strings.Cut(it.Text, "\n")
			return clip(CleanTitle(line), 60)
		}
	}
	return ""
}

// SessionKey is a task number as a session's key; 0 is the main session. Pure.
func SessionKey(task int) string {
	if task == 0 {
		return Main
	}
	return strconv.Itoa(task)
}

// Validate refuses a batch no server would send.
func (b Batch) Validate() error {
	if b.ID == "" {
		return fmt.Errorf("a batch needs an id")
	}
	return nil
}
