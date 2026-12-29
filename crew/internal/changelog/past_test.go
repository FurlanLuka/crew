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
		for _, c := range p.f.Unread(found, p.items, since) {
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
	if job := p.f.NextPast(p.items); job == nil || job.Until == nil || !job.Until.Equal(p.items[1].At) {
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
	if again := p.f.Unread([]Past{past("one", long, long), past("two", long, long)}, p.items, time.Time{}); len(again) != 1 || again[0].Conversation != "two" {
		t.Fatalf("%+v", again)
	}
	if n, err := p.f.StopReading(); n != 1 || err != nil || p.f.NextPast(p.items) != nil {
		t.Fatalf("%d, %v", n, err)
	}
	if _, err := p.f.StopReading(); !errors.Is(err, ErrNotReading) {
		t.Fatal(err)
	}
	if err := p.f.Import(Imported{Conversation: "three"}); !errors.Is(err, ErrStale) {
		t.Fatalf("taken after it was stopped: %v", err)
	}
}
