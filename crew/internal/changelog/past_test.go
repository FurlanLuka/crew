package changelog

import (
	"errors"
	"testing"
	"time"
)

func past(id string, from, to time.Time) Past {
	return Past{Conversation: id, Session: Main, From: from, To: to}
}

func at(ev Event, when time.Time) Event {
	ev.At, ev.Kind = when, You
	return ev
}

func TestUnread(t *testing.T) {
	hour := func(h int) time.Time { return start.Add(time.Duration(h) * time.Hour) }
	p := newPlay(t)
	p.at = hour(10)
	words := you("A")
	words.Conversation = "live"
	p.send(Main, words, begins("Alerts"), ended("A"))
	waiting := you("B")
	waiting.Conversation = "just-begun"
	p.send(Main, waiting)
	p.f.PastRead = []string{"read"}
	found := []Past{
		past("late", hour(5), hour(6)),
		past("old", hour(1), hour(2)),
		past("read", hour(1), hour(2)),
		past("live", hour(10).Add(time.Minute), hour(11)),
		past("just-begun", hour(10).Add(4*time.Minute), hour(11)),
	}
	ids := func(since time.Time) (out string) {
		for _, c := range p.f.Unread(found, since) {
			out += c.Conversation + " "
		}
		return out
	}
	if got := ids(time.Time{}); got != "old late " {
		t.Fatal(got)
	}
	if got := ids(hour(3)); got != "late " {
		t.Fatal(got)
	}
	// It went on for hours before crew recorded any of it.
	found[3].From = hour(8)
	if got := ids(time.Time{}); got != "old late live " {
		t.Fatal(got)
	}
	p.f.Ask([]Past{found[3]}, p.at)
	if job := p.f.NextPast(p.at); job == nil || !job.Until.Equal(p.items[1].At) {
		t.Fatalf("%+v", job)
	}
}

func TestImport(t *testing.T) {
	p := two(t)
	p.f.Entry(1).Closing = false
	long := start.AddDate(0, -1, 0)
	if err := p.f.Ask([]Past{past("one", long, long), past("two", long, long), past("three", long, long)}, p.at); err != nil {
		t.Fatal(err)
	}
	in := Imported{Conversation: "one", Pieces: []Piece{
		{Title: "Gift cards", Items: []Event{at(you("later"), long.Add(time.Hour)), at(you("first"), long)}},
		{Title: "Nothing in it"},
		{Title: " ", Items: []Event{at(you("Named by its words"), long), {Kind: "guess", At: long, Text: "no such kind"}}},
	}}
	if err := p.f.Import(in); err != nil {
		t.Fatal(err)
	}
	p.keep()
	p.want("1 open Alerts: A, a1, a2", "2 open* Retries: B, b1", "3 open~ Gift cards: first, later", "4 open~ Named by its words: Named by its words")
	e := p.f.Entry(3)
	if !e.Started.Equal(long) || !e.Updated.Equal(long.Add(time.Hour)) || e.Owner != Main || p.items[e.Items[0]].Conversation != "one" {
		t.Fatalf("%+v", e)
	}
	if job := p.f.JobFor(e, p.items); !job.Closing || job.Others[0].N != 4 {
		t.Fatalf("the nearest in time is not first: %+v", job.Others)
	}
	if err := p.f.Import(in); !errors.Is(err, ErrStale) || len(p.f.Entries) != 4 {
		t.Fatalf("came in twice: %v", err)
	}
	if err := p.f.Import(Imported{Conversation: "two", Failed: true}); err != nil {
		t.Fatal(err)
	}
	b := p.f.Backfill
	if b.Total != 3 || b.Read != 1 || b.Failed != 1 || len(b.Left) != 1 {
		t.Fatalf("%+v", b)
	}
	// Asked again: the one that failed is tried, the one read is not.
	if again := p.f.Unread([]Past{past("one", long, long), past("two", long, long)}, time.Time{}); len(again) != 1 || again[0].Conversation != "two" {
		t.Fatalf("%+v", again)
	}
	if n, err := p.f.StopReading(); n != 1 || err != nil || p.f.NextPast(p.at) != nil {
		t.Fatalf("%d, %v", n, err)
	}
	if _, err := p.f.StopReading(); !errors.Is(err, ErrNotReading) {
		t.Fatal(err)
	}
	if err := p.f.Import(Imported{Conversation: "three"}); !errors.Is(err, ErrStale) {
		t.Fatalf("taken after it was stopped: %v", err)
	}
}

// What is deleted stays deleted, and a passing question is not "earlier":
// neither is a reason to read a conversation crew recorded.
func TestUnread_NotWhatWasDeleted(t *testing.T) {
	in := func(ev Event, conversation string) Event {
		ev.Conversation = conversation
		return ev
	}
	p := newPlay(t)
	p.send(Main, in(you("A"), "live"), begins("Alerts"), ended("A"))
	first := p.at.Add(-2 * time.Minute)
	p.send(Main, in(you("B"), "live"), begins("Retries"), ended("B"))
	p.send(Main, in(you("why?"), "aside"), mark("aside"), ended("why?"))
	found := []Past{past("live", first, p.at), past("aside", p.at.Add(-2*time.Minute), p.at)}
	p.f.drop(1)
	if got := p.f.Unread(found, time.Time{}); len(got) != 0 {
		t.Fatalf("the first entry deleted: %+v", got)
	}
	p.f.drop(2)
	if got := p.f.Unread(found, time.Time{}); len(got) != 0 {
		t.Fatalf("all of it deleted: %+v", got)
	}
	// It began before crew did: read, up to where recording began and no further.
	found[0].From = first.Add(-time.Hour)
	p.f.Ask(p.f.Unread(found, time.Time{}), p.at)
	if job := p.f.NextPast(p.at); job == nil || !job.Until.Equal(first) {
		t.Fatalf("%+v, want until %v", job, first)
	}
}

// A session goes on with the conversation while it is being read: its words
// come from the one side or the other, never both.
func TestImport_NotWhatWasRecordedMeanwhile(t *testing.T) {
	p := newPlay(t)
	long := start.Add(-time.Hour)
	p.f.Ask([]Past{past("one", long, long)}, start)
	if job := p.f.NextPast(p.at); !job.Until.Equal(start) {
		t.Fatalf("read past the asking: %v", job.Until)
	}
	words := you("now")
	words.Conversation = "one"
	p.send(Main, words, begins("Alerts"), ended("now"))
	if err := p.f.Import(Imported{Conversation: "one", Pieces: []Piece{{Title: "Gift cards", Items: []Event{at(you("then"), long), at(you("now"), p.items[1].At)}}}}); err != nil {
		t.Fatal(err)
	}
	p.keep()
	p.want("1 open* Alerts: now", "2 open~ Gift cards: then")
}

// The earlier half of work whose later half was recorded: one entry, in the
// order it happened.
func TestImport_JoinedWithWhatWasRecorded(t *testing.T) {
	bring := func(t *testing.T) *play {
		p := newPlay(t)
		p.send(Main, you("A"), begins("Alerts"), said("a1"), ended("A"))
		p.send(Main, you("B"), begins("Retries"), ended("B"))
		long := start.Add(-time.Hour)
		p.f.Ask([]Past{past("one", long, long)}, p.at)
		if err := p.f.Import(Imported{Conversation: "one", Pieces: []Piece{{Title: "Bells", Items: []Event{at(you("old"), long), at(you("older"), long.Add(-time.Minute))}}}}); err != nil {
			t.Fatal(err)
		}
		p.keep()
		return p
	}
	p := bring(t)
	e := p.f.Entry(3)
	w := WriteUp{Rev: e.Rev, Started: e.Started, Closing: true, Others: []int{1}, Read: e.Items, Summary: "x", SameAs: 1}
	if _, err := p.f.ApplyWriteUp(3, w, p.items); err != nil {
		t.Fatal(err)
	}
	p.want("1 open~ Alerts: older, old, A, a1", "2 open* Retries: B")
	if v := p.f.ViewOf(p.f.Entry(1), p.items); v.Latest != "A" {
		t.Fatalf("latest %q", v.Latest)
	}

	// Joined by hand and taken back after more was recorded: still in order.
	p = bring(t)
	if _, err := p.f.Join(3, 1, p.items); err != nil {
		t.Fatal(err)
	}
	if _, err := p.f.Join(1, 2, p.items); err != nil {
		t.Fatal(err)
	}
	p.send(Main, you("C"), mark("same"), ended("C"))
	if _, err := p.f.TakeBack(0); err != nil {
		t.Fatal(err)
	}
	p.want("1 open~ Alerts: older, old, A, a1", "2 open* Retries: B, C")
}

// Nobody records a conversation held outside crew: it is read to where it is
// by now, not to where it was when the developer asked.
func TestNextPast_GoesOnOutsideCrew(t *testing.T) {
	p := newPlay(t)
	if err := p.f.Ask([]Past{past("terminal", start, start)}, start); err != nil {
		t.Fatal(err)
	}
	now := start.Add(2 * time.Hour)
	if job := p.f.NextPast(now); !job.Until.Equal(now) {
		t.Fatalf("%+v", job)
	}
}

// A later request, for others, does not make one that failed look read.
func TestImport_FailedUntilItIsRead(t *testing.T) {
	p := newPlay(t)
	one, two := past("one", start, start), past("two", start, start)
	p.f.Ask([]Past{one}, start)
	p.f.Import(Imported{Conversation: "one", Failed: true})
	p.f.Ask([]Past{two}, start)
	p.f.Import(Imported{Conversation: "two"})
	if len(p.f.PastFailed) != 1 || p.f.PastFailed[0].Conversation != "one" {
		t.Fatalf("%+v", p.f.PastFailed)
	}
	p.f.Ask([]Past{one}, start)
	p.f.Import(Imported{Conversation: "one"})
	if len(p.f.PastFailed) != 0 {
		t.Fatalf("%+v", p.f.PastFailed)
	}
}
