package changelog

import (
	"errors"
	"slices"
	"sort"
	"time"
)

// Conversations held before the changelog was: the developer asks for them,
// crew's server reads each with a model, and what it finds comes in here as
// entries of their own, summed up like any other.

// Past is one conversation still to be read.
type Past struct {
	Conversation string    `json:"conversation"`
	Session      string    `json:"session"`
	Path         string    `json:"path"`
	From         time.Time `json:"from"`
	To           time.Time `json:"to"`
	Bytes        int64     `json:"bytes"`
}

// Backfill is the last request to read earlier conversations, and how far it is.
type Backfill struct {
	At     time.Time `json:"at"`
	Total  int       `json:"total"`
	Read   int       `json:"read"`
	Failed int       `json:"failed"`
	Left   []Past    `json:"left"`
}

// PastJob is a conversation for crew's server to read now.
type PastJob struct {
	Ref string `json:"ref"`
	Past
	// Until is where to stop: from there on it is recorded as it goes.
	Until time.Time `json:"until"`
}

// Imported is what a conversation came to. Failed: it could not be read.
type Imported struct {
	Conversation string  `json:"conversation"`
	Failed       bool    `json:"failed"`
	Pieces       []Piece `json:"pieces"`
}

// Piece is one piece of work found in a conversation, with what happened in it.
type Piece struct {
	Title string  `json:"title"`
	Items []Event `json:"items"`
}

// recording notes when crew began to record a conversation.
func (f *File) recording(id string, at time.Time) {
	if id == "" {
		return
	}
	if from, known := f.Recorded[id]; known && !at.Before(from) {
		return
	}
	if f.Recorded == nil {
		f.Recorded = map[string]time.Time{}
	}
	f.Recorded[id] = at.UTC()
}

// recordedAtOnce: a conversation whose first words are this close to the
// first recorded ones was recorded from its beginning.
const recordedAtOnce = time.Minute

// Unread is the conversations of found that hold something the changelog
// does not, the oldest first. since leaves out those over before it. Pure.
func (f *File) Unread(found []Past, since time.Time) []Past {
	out := []Past{}
	for _, p := range found {
		from, known := f.Recorded[p.Conversation]
		isRecorded := known && from.Before(p.From.Add(recordedAtOnce))
		if isRecorded || p.To.Before(since) || slices.Contains(f.PastRead, p.Conversation) {
			continue
		}
		out = append(out, p)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].From.Before(out[j].From) })
	return out
}

// Ask has those conversations read, in place of what an earlier request left.
func (f *File) Ask(left []Past, now time.Time) error {
	if err := f.refuseRemoved(); err != nil {
		return err
	}
	f.Backfill = &Backfill{At: now.UTC(), Total: len(left), Left: left}
	return nil
}

// IsReading: earlier conversations are still to be read.
func (f *File) IsReading() bool { return f.Backfill != nil && len(f.Backfill.Left) > 0 }

// ErrNotReading: there is no request to stop.
var ErrNotReading = errors.New("no earlier conversations are being read")

// StopReading leaves the rest of a request unread and says how many that is.
// What was read stays.
func (f *File) StopReading() (int, error) {
	if !f.IsReading() {
		return 0, ErrNotReading
	}
	n := len(f.Backfill.Left)
	f.Backfill.Total -= n
	f.Backfill.Left = []Past{}
	return n, nil
}

// NextPast is the conversation to read now, or nil. One crew does not record
// is read to where it is by now: the developer may have gone on with it
// elsewhere since they asked. Pure.
func (f *File) NextPast(now time.Time) *PastJob {
	if f.Removed != nil || !f.IsReading() {
		return nil
	}
	job := PastJob{Ref: f.Ref, Past: f.Backfill.Left[0], Until: now.UTC()}
	if from, known := f.Recorded[job.Conversation]; known && from.Before(job.Until) {
		job.Until = from
	}
	return &job
}

// Import makes an entry of each piece of work a conversation held. Each is
// over as far as that conversation goes, so its first write-up says how it
// ended and which other it belongs with. ErrStale: nobody waits for it (it
// was stopped, or came in already).
func (f *File) Import(in Imported) error {
	if f.Backfill == nil {
		return ErrStale
	}
	at := slices.IndexFunc(f.Backfill.Left, func(p Past) bool { return p.Conversation == in.Conversation })
	if at < 0 {
		return ErrStale
	}
	past := f.Backfill.Left[at]
	f.Backfill.Left = slices.Delete(f.Backfill.Left, at, at+1)
	if in.Failed {
		// Not among those read, so asking again tries it again.
		f.Backfill.Failed++
		f.PastFailed = append(withoutPast(f.PastFailed, in.Conversation), past)
		return nil
	}
	f.Backfill.Read++
	f.PastFailed = withoutPast(f.PastFailed, in.Conversation)
	f.PastRead = append(f.PastRead, in.Conversation)
	for _, piece := range in.Pieces {
		f.importPiece(past, piece)
	}
	return nil
}

func withoutPast(list []Past, conversation string) []Past {
	return slices.DeleteFunc(slices.Clone(list), func(p Past) bool { return p.Conversation == conversation })
}

func (f *File) importPiece(past Past, piece Piece) {
	var items []Item
	from, isRecorded := f.Recorded[past.Conversation]
	for _, ev := range piece.Items {
		// Recorded meanwhile, by a session that went on with it: here already.
		if !ev.Kind.valid() || ev.At.IsZero() || (isRecorded && !ev.At.Before(from)) {
			continue
		}
		ev.Conversation = past.Conversation
		items = append(items, itemOf(ev, ev.Kind, past.Session))
	}
	title := CleanTitle(piece.Title)
	if title == "" {
		title = firstWords(items)
	}
	if len(items) == 0 || title == "" {
		return
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].At.Before(items[j].At) })
	e := f.newEntry(title, items[0].At, past.Session)
	f.file(e, items)
	e.Closing = true
}
