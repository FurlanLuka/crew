package changelog

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

// two is Alerts (items 1-3, with steps) and Retries (4-5), the main session on
// the second.
func two(t *testing.T) *play {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), said("a1"), said("a2"), ended("A"))
	p.send(Main, you("B"), begins("Retries"), said("b1"), ended("B"))
	p.f.Entry(1).Steps = []Step{{Item: 1, Text: "asked", At: p.items[1].At}, {Item: 3, Text: "built", At: p.items[3].At}}
	return p
}

func entriesJSON(t *testing.T, f *File) string {
	t.Helper()
	for _, e := range f.Entries {
		e.Rev = 0 // moves on its own
	}
	data, err := json.Marshal(f.Entries)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// write is a write-up of entry n, asked for as things stand now.
func (p *play) write(n int, w WriteUp) (*Entry, error) {
	job := p.f.JobFor(p.f.Entry(n), p.items)
	w.Rev, w.Started, w.Closing = job.Rev, job.Started, job.Closing
	for _, o := range job.Others {
		w.Others = append(w.Others, o.N)
	}
	return p.f.ApplyWriteUp(n, w, p.items)
}

// Every correction taken back leaves the entries, and where the sessions
// are, as they were.
func TestTakeBack_PutsEveryCorrectionBack(t *testing.T) {
	for name, change := range map[string]func(p *play) error{
		"rename": func(p *play) error { _, err := p.f.Rename(1, "Phone alerts"); return err },
		"join":   func(p *play) error { _, err := p.f.Join(2, 1, p.items); return err },
		"split":  func(p *play) error { _, err := p.f.Split(1, 2, p.items); return err },
		"unlink": func(p *play) error { p.f.Entry(2).Continues = 1; _, err := p.f.Unlink(2); return err },
		"done":   func(p *play) error { _, err := p.f.MarkDone(2, p.at); return err },
		"close":  func(p *play) error { _, err := p.f.CloseUnfinished(2); return err },
		"close what was left": func(p *play) error {
			e := p.f.Entry(1)
			e.State, e.Closing = Left, false
			_, err := p.f.CloseUnfinished(1)
			return err
		},
		"continue": func(p *play) error { _, err := p.f.GoOn(1, p.at); return err },
		"add":      func(p *play) error { _, err := p.f.Add("New", p.at); return err },
	} {
		t.Run(name, func(t *testing.T) {
			p := two(t)
			if name == "unlink" {
				p.f.Entry(2).Continues = 1
			}
			if name == "close what was left" {
				p.f.Entry(1).State, p.f.Entry(1).Closing = Left, false
			}
			want, sessions := entriesJSON(t, p.f), *p.f.Sessions[Main]
			if err := change(p); err != nil {
				t.Fatal(err)
			}
			if got := entriesJSON(t, p.f); got == want {
				t.Fatal("nothing changed")
			}
			if _, err := p.f.TakeBack(0); err != nil {
				t.Fatal(err)
			}
			if got := entriesJSON(t, p.f); got != want {
				t.Fatalf("got\n%s\nwant\n%s", got, want)
			}
			if now := p.f.Sessions[Main]; now.Current != sessions.Current || now.Picked != sessions.Picked || now.BeganEntry != sessions.BeganEntry {
				t.Fatalf("session %+v, was %+v", now, sessions)
			}
			if _, err := p.f.TakeBack(0); !errors.Is(err, ErrNothingToUndo) {
				t.Fatalf("undone twice: %v", err)
			}
		})
	}
}

func TestTakeBack_KeepsWhatWasRecordedSince(t *testing.T) {
	p := two(t)
	if _, err := p.f.Join(2, 1, p.items); err != nil {
		t.Fatal(err)
	}
	p.want("1 open* Alerts: A, a1, a2, B, b1")
	p.send(Main, you("C"), mark("same"), said("c1"), ended("C"))
	if _, err := p.f.TakeBack(p.f.Undo.ID); err != nil {
		t.Fatal(err)
	}
	p.want("1 open~ Alerts: A, a1, a2, C, c1", "2 open* Retries: B, b1")

	q := two(t)
	if _, err := q.f.Split(2, 5, q.items); err != nil {
		t.Fatal(err)
	}
	q.send(Main, you("C"), mark("same"), ended("C"))
	if _, err := q.f.TakeBack(0); err != nil {
		t.Fatal(err)
	}
	q.want("1 open~ Alerts: A, a1, a2", "2 open* Retries: B, b1, C")
}

// What a write-up or a pivot did after a correction is not part of it.
func TestTakeBack_LeavesWhatHappenedSince(t *testing.T) {
	p := two(t)
	p.f.Rename(2, "Mine")
	p.send(Main, you("C"), begins("Sounds"), ended("C"))
	if _, err := p.write(2, WriteUp{Read: []int{4, 5}, Title: "Retry button", Summary: "Fixed.", Finished: true, Outcome: "Fixed"}); err != nil {
		t.Fatal(err)
	}
	if _, err := p.f.TakeBack(0); err != nil {
		t.Fatal(err)
	}
	e := p.f.Entry(2)
	if e.Title != "Retries" || e.ByYou.Title || e.State != Done || e.Outcome != "Fixed" || e.Summary != "Fixed." || len(e.Fresh) != 0 {
		t.Fatalf("%+v", e)
	}
}

func TestTakeBack_Refused(t *testing.T) {
	p := two(t)
	p.f.Rename(1, "One")
	old := p.f.Undo.ID
	p.f.Rename(1, "Two")
	if _, err := p.f.TakeBack(old); !errors.Is(err, ErrNothingToUndo) || p.f.Entry(1).Title != "Two" {
		t.Fatalf("an older correction was taken back: %v", err)
	}
	p.f.Add("By hand", p.at)
	p.send(Main, you("C"), mark("same"), ended("C"))
	if _, err := p.f.TakeBack(0); err == nil || p.f.Entry(3) == nil {
		t.Fatalf("an entry worked on since was dropped: %v", err)
	}
}

func TestCorrections_Refused(t *testing.T) {
	p := two(t)
	want, _ := json.Marshal(p.f)
	for name, err := range map[string]error{
		"join itself":     second(p.f.Join(1, 1, p.items)),
		"join a missing":  second(p.f.Join(1, 9, p.items)),
		"split at first":  second(p.f.Split(1, 1, p.items)),
		"split elsewhere": second(p.f.Split(1, 4, p.items)),
		"unlink nothing":  second(p.f.Unlink(1)),
		"empty title":     second(p.f.Rename(1, " <> ")),
		"add no title":    second(p.f.Add("", p.at)),
		"missing entry":   second(p.f.MarkDone(9, p.at)),
	} {
		if err == nil {
			t.Errorf("%s: not refused", name)
		}
	}
	if got, _ := json.Marshal(p.f); string(got) != string(want) {
		t.Fatalf("a refusal changed the file:\n%s\n%s", got, want)
	}
	p.f.archive(p.at)
	for name, err := range map[string]error{"rename": second(p.f.Rename(1, "x")), "add": second(p.f.Add("x", p.at))} {
		if err == nil {
			t.Errorf("%s: a removed workstream's changelog was changed", name)
		}
	}
}

func second(_ *Entry, err error) error { return err }

// Two that continue each other through a third are joined into no circle.
func TestJoin_MakesNoCircle(t *testing.T) {
	p := two(t)
	p.send(Main, you("C"), begins("Sounds"), ended("C"))
	p.f.Entry(2).Continues = 1
	p.f.Entry(3).Continues = 2
	if _, err := p.f.Join(3, 1, p.items); err != nil {
		t.Fatal(err)
	}
	if e := p.f.Entry(1); e.Continues != 0 || p.f.Entry(2).Continues != 1 {
		t.Fatalf("%s", p.shape())
	}
}

func TestJoin_KeepsWhatWasPicked(t *testing.T) {
	p := two(t)
	p.f.GoOn(1, p.at)
	p.f.Join(1, 2, p.items)
	if s := p.f.Sessions[Main]; s.Current != 2 || s.Picked != 2 || p.f.Entry(2).Closing {
		t.Fatalf("%+v, %s", s, p.shape())
	}
}

func TestSplit(t *testing.T) {
	p := two(t)
	part, err := p.f.Split(1, 3, p.items)
	if err != nil {
		t.Fatal(err)
	}
	p.want("1 open~ Alerts: A, a1", "2 open* Retries: B, b1", "3 open~ Alerts: a2")
	if len(part.Steps) != 1 || part.Steps[0].Text != "built" || len(p.f.Entry(1).Steps) != 1 {
		t.Fatalf("steps %+v, %+v", part.Steps, p.f.Entry(1).Steps)
	}
}

// Going on with an entry waits for the developer's next words: a turn under
// way still belongs where it began.
func TestGoOn_FromTheNextWords(t *testing.T) {
	p := two(t)
	p.send(Main, you("more"), mark("same"))
	if _, err := p.f.GoOn(1, p.at); err != nil {
		t.Fatal(err)
	}
	p.send(Main, said("still retries"), ended("more"))
	p.want("1 open* Alerts: A, a1, a2", "2 open* Retries: B, b1, more, still retries")
	if b := p.f.BriefFor(Main); b.Current.N != 1 {
		t.Fatalf("told %+v", b.Current)
	}
	p.send(Main, you("alerts now"), mark("same"), ended("alerts now"))
	p.want("1 open* Alerts: A, a1, a2, alerts now", "2 open~ Retries: B, b1, more, still retries")

	done, _ := p.f.MarkDone(2, p.at)
	next, _ := p.f.GoOn(done.N, p.at)
	if next.N != 3 || next.Continues != 2 {
		t.Fatalf("%+v", next)
	}
	// Never worked on: there is nothing to sum up when the session goes elsewhere.
	p.send(Main, you("no, this"), backTo(1), ended("no, this"))
	if e := p.f.Entry(3); e.State != Left || e.Closing {
		t.Fatalf("%+v", e)
	}
}

// Closed for good, on the day it was worked on, whatever write-ups come after.
func TestCloseUnfinished(t *testing.T) {
	p := two(t)
	e := p.f.Entry(1)
	e.State, e.Closing = Left, false
	worked, asked := e.Updated, p.f.JobFor(e, p.items)
	if _, err := p.f.CloseUnfinished(1); err != nil {
		t.Fatal(err)
	}
	isClosed := func(when string) {
		t.Helper()
		if e := p.f.Entry(1); e.State != Done || e.Outcome != Unfinished || !e.Done.Equal(worked) {
			t.Fatalf("%s: %+v", when, e)
		}
	}
	isClosed("closed")
	late := WriteUp{Rev: asked.Rev, Started: asked.Started, Read: []int{1, 2, 3}, Summary: "Under way."}
	if _, err := p.f.ApplyWriteUp(1, late, p.items); !errors.Is(err, ErrStale) {
		t.Fatalf("a write-up asked for before it was closed: %v", err)
	}
	if job := p.f.JobFor(p.f.Entry(1), p.items); job.State != Done || job.Outcome != Unfinished {
		t.Fatalf("the next is not told: %+v", job)
	}
	if _, err := p.write(1, WriteUp{Read: []int{1, 2, 3}, Summary: "Half of it.", Finished: true, Outcome: "Built"}); err != nil {
		t.Fatal(err)
	}
	isClosed("summed up")
	if next, _ := p.f.GoOn(1, p.at); next.Continues != 1 {
		t.Fatalf("%+v", next)
	}
}

// Over after all: the next words are not for it.
func TestFinish_TakesThePickBack(t *testing.T) {
	p := two(t)
	p.f.GoOn(1, p.at)
	p.f.CloseUnfinished(1)
	p.send(Main, you("more"), mark("same"), ended("more"))
	p.want("1 done Alerts: A, a1, a2", "2 open* Retries: B, b1, more")
}

// A model's word joins nothing into work the developer closed, nor into what
// this is known to go on from: it is linked, and stays its own.
func TestApplyWriteUp_NeverIntoWhatYouClosed(t *testing.T) {
	for name, closeIt := range map[string]func(p *play){
		"closed as unfinished": func(p *play) { p.f.CloseUnfinished(1) },
		"marked as done":       func(p *play) { p.f.MarkDone(1, p.at) },
		"continued from it": func(p *play) {
			e := p.f.Entry(1)
			e.State, e.Done, e.Closing = Done, &e.Updated, false
			p.f.Entry(2).Continues = 1
		},
	} {
		t.Run(name, func(t *testing.T) {
			p := two(t)
			closeIt(p)
			p.send(Main, Event{Type: "cleared"})
			e, err := p.write(2, WriteUp{Read: []int{4, 5}, Finished: true, Outcome: "Built", SameAs: 1})
			if err != nil || e.N != 2 || e.Continues != 1 || len(p.f.Entries) != 2 {
				t.Fatalf("%+v, %v", e, err)
			}
		})
	}
}

// The halves of what the developer closed are closed too, each on its own day.
func TestSplit_WhatYouClosed(t *testing.T) {
	p := two(t)
	p.f.CloseUnfinished(1)
	part, err := p.f.Split(1, 3, p.items)
	if err != nil {
		t.Fatal(err)
	}
	if first := p.f.Entry(1); !first.Done.Equal(p.items[2].At) || !part.Done.Equal(p.items[3].At) {
		t.Fatalf("%v, %v", first.Done, part.Done)
	}
	p.send(Main, you("again"), backTo(part.N), ended("again"))
	if e := p.f.Entry(part.N); e.State != Done || e.Outcome != Unfinished || p.f.Entry(4).Continues != part.N {
		t.Fatal(p.shape())
	}
}

func TestJoin_WhatYouClosed(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), ended("A"))
	p.send(Main, you("B"), begins("Retries"), ended("B"))
	p.send(Main, Event{Type: "cleared"})
	p.f.CloseUnfinished(2)
	if e, _ := p.f.Join(2, 1, p.items); e.Outcome != Unfinished || !e.ByYou.State {
		t.Fatalf("%+v", e)
	}
	// One a session is still on is not over.
	q := two(t)
	q.send("3", you("T"), begins("Sounds"), ended("T"), Event{Type: "cleared"})
	q.f.CloseUnfinished(3)
	if e, _ := q.f.Join(3, 2, q.items); e.State != Open || e.ByYou.State {
		t.Fatalf("%+v", e)
	}
}

// The session says "new" again under the title it began with: it is at the
// end of what was split.
func TestSplit_MidTurn(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), said("a1"), said("a2"))
	part, err := p.f.Split(1, 3, p.items)
	if err != nil {
		t.Fatal(err)
	}
	p.send(Main, begins("Alerts"), said("a3"), ended("A"))
	if p.f.Sessions[Main].Current != part.N || len(p.f.Entry(part.N).Items) != 2 {
		t.Fatal(p.shape())
	}
}

// Undoing the second of two picks brings the first back as it was asked.
func TestTakeBack_AnEarlierPick(t *testing.T) {
	p := two(t)
	p.send(Main, you("C"), begins("Sounds"))
	p.f.GoOn(1, p.at)
	p.send(Main, you("alerts now"))
	p.f.GoOn(2, p.at.Add(time.Second))
	if _, err := p.f.TakeBack(0); err != nil {
		t.Fatal(err)
	}
	p.send(Main, ended("C", "alerts now"))
	p.want("1 open* Alerts: A, a1, a2, alerts now", "2 open~ Retries: B, b1", "3 open~ Sounds: C")
}

// The hand-over moved the session, not the pick: what it was on is set aside,
// and undoing the pick does not end it.
func TestTakeBack_APickAfterAHandOver(t *testing.T) {
	p := two(t)
	p.send("3", you("T"), begins("Sounds"), ended("T"))
	p.f.GoOn(1, p.at)
	p.send(Main, Event{Type: "handed", Task: 3})
	if _, err := p.f.TakeBack(0); err != nil {
		t.Fatal(err)
	}
	if e := p.f.Entry(2); e.Closing {
		t.Fatal(p.shape())
	}
}

// Words sent while a turn ran are the developer's next words too.
func TestGoOn_FromWordsSentMidTurn(t *testing.T) {
	p := two(t)
	p.send(Main, you("more"), mark("same"))
	p.f.GoOn(1, p.at)
	p.send(Main, you("alerts now"))
	p.send(Main, said("both"), ended("more", "alerts now"))
	p.want("1 open* Alerts: A, a1, a2, alerts now", "2 open~ Retries: B, b1, more, both")

	// The turn took them to new work: later words are not for the pick.
	q := two(t)
	q.send(Main, you("more"), mark("same"))
	q.f.GoOn(1, q.at)
	q.send(Main, you("sounds"))
	q.send(Main, begins("Sounds"), ended("more", "sounds"))
	q.want("1 open~ Alerts: A, a1, a2", "2 open~ Retries: B, b1, more", "3 open* Sounds: sounds")
	if q.f.Sessions[Main].Picked != 0 {
		t.Fatal("still picked")
	}
}

func TestApplyWriteUp(t *testing.T) {
	all := []int{1, 2, 3}
	base := func() WriteUp {
		return WriteUp{Read: all, Title: "Phone alerts", Summary: "Built.", Finished: true, Outcome: "built",
			Steps: []WrittenStep{{3, "built", "Alerts were built."}, {1, "asked", "You asked."}, {4, "built", "of another entry"}, {2, "guessed", "odd kind"}, {77, "built", "nowhere"}}}
	}
	t.Run("a closing entry ends", func(t *testing.T) {
		p := two(t)
		p.f.Entry(1).Steps = []Step{}
		e, err := p.write(1, base())
		if err != nil {
			t.Fatal(err)
		}
		if e.Title != "Phone alerts" || e.State != Done || e.Outcome != "Built" || !e.Done.Equal(e.Updated) || len(e.Fresh) != 0 || e.Closing {
			t.Fatalf("%+v", e)
		}
		var steps []string
		for _, s := range e.Steps {
			steps = append(steps, s.Kind+" "+s.Text)
		}
		if got := strings.Join(steps, "|"); got != "asked You asked.|found odd kind|built Alerts were built." {
			t.Fatal(got)
		}
	})
	t.Run("not finished is left", func(t *testing.T) {
		p := two(t)
		w := base()
		w.Finished = false
		if e, _ := p.write(1, w); e.State != Left || e.Done != nil || e.Outcome != "" {
			t.Fatalf("%+v", e)
		}
	})
	t.Run("a merge nobody recorded is not one", func(t *testing.T) {
		p := two(t)
		w := base()
		w.Outcome = "Merged"
		if e, _ := p.write(1, w); e.Outcome != "Done" {
			t.Fatal(e.Outcome)
		}
		q := two(t)
		it := q.items[2]
		it.Kind = Merged
		q.items[2] = it
		if e, _ := q.write(1, w); e.Outcome != "Merged" {
			t.Fatal(e.Outcome)
		}
	})
	t.Run("only the developer closes work as unfinished", func(t *testing.T) {
		p := two(t)
		w := base()
		w.Outcome = Unfinished
		if e, _ := p.write(1, w); e.Outcome != "Done" {
			t.Fatal(e.Outcome)
		}
	})
	t.Run("more came in, or its session is back", func(t *testing.T) {
		p := two(t)
		w := base()
		w.Read = []int{1, 2}
		if e, _ := p.write(1, w); e.State != Open || !e.Closing || len(e.Fresh) != 1 {
			t.Fatalf("%+v", e)
		}
		q := two(t)
		q.send(Main, you("again"), backTo(1), ended("again"))
		if e, _ := q.write(1, base()); e.State != Open || len(e.Fresh) != 1 {
			t.Fatalf("%+v", e)
		}
	})
	// Asked while the work went on, answered after its session left: how it
	// ended is still to be asked.
	t.Run("a write-up that was not asked how it ended", func(t *testing.T) {
		p := newPlay(t)
		p.send(Main, you("A"), begins("Alerts"), ended("A"))
		early := WriteUp{Read: []int{1}, Summary: "x", Finished: true, Outcome: "Built", Rev: 1, Started: p.f.Entry(1).Started}
		p.send(Main, you("B"), begins("Retries"), ended("B"))
		e, err := p.f.ApplyWriteUp(1, early, p.items)
		if err != nil || e.State != Open || !e.Closing || len(p.f.Due(p.at)) != 1 {
			t.Fatalf("%+v, %v", e, err)
		}
	})
	t.Run("a new changelog's entry of the same number", func(t *testing.T) {
		p := two(t)
		w := base()
		w.Rev, w.Started = 1, start.Add(-time.Hour)
		if _, err := p.f.ApplyWriteUp(1, w, p.items); !errors.Is(err, ErrStale) {
			t.Fatal(err)
		}
	})
	t.Run("only an entry it was shown is the same work", func(t *testing.T) {
		p := two(t)
		w := WriteUp{Rev: 1, Started: p.f.Entry(1).Started, Closing: true, Read: all, SameAs: 2, Continues: 2}
		if e, _ := p.f.ApplyWriteUp(1, w, p.items); e.N != 1 || e.Continues != 0 {
			t.Fatalf("%+v", e)
		}
	})
	t.Run("one the developer named stays its own", func(t *testing.T) {
		p := two(t)
		p.f.Rename(1, "Mine")
		if e, _ := p.write(1, WriteUp{Read: all, SameAs: 2}); e.N != 1 || len(p.f.Entries) != 2 {
			t.Fatalf("%+v", e)
		}
	})
	t.Run("a correction in between refuses it", func(t *testing.T) {
		p := two(t)
		early := base()
		early.Rev, early.Started = p.f.Entry(1).Rev, p.f.Entry(1).Started
		p.f.Rename(1, "Mine")
		if _, err := p.f.ApplyWriteUp(1, early, p.items); !errors.Is(err, ErrStale) {
			t.Fatal(err)
		}
		if len(p.f.Entry(1).Fresh) != 3 {
			t.Fatal("read it all the same")
		}
		if e, _ := p.write(1, base()); e.Title != "Mine" {
			t.Fatalf("the developer's title was replaced by %q", e.Title)
		}
	})
	t.Run("the same work in another session", func(t *testing.T) {
		p := newPlay(t)
		p.send(Main, you("A"), begins("Alerts"), said("a1"), ended("A"))
		p.send("3", you("T"), begins("Phone alerts"), said("t1"), ended("T"), Event{Type: "cleared"})
		e, err := p.write(2, WriteUp{Read: []int{3, 4}, Summary: "x", Finished: true, Outcome: "Built", SameAs: 1})
		if err != nil || e.N != 1 {
			t.Fatalf("%+v, %v", e, err)
		}
		// The main session is still on it: it did not end.
		p.want("1 open* Alerts: A, a1, T, t1")
		if !e.Restate {
			t.Fatal("not stated again")
		}
	})
	t.Run("later work that goes on from it", func(t *testing.T) {
		p := two(t)
		p.send(Main, Event{Type: "cleared"})
		if e, _ := p.write(2, WriteUp{Read: []int{4, 5}, Finished: true, Continues: 1}); e.Continues != 1 {
			t.Fatalf("%+v", e)
		}
		q := two(t)
		q.f.Entry(1).ByYou.Links = true
		if e, _ := q.write(1, WriteUp{Read: all, SameAs: 2, Continues: 2}); e.N != 1 || e.Continues != 0 {
			t.Fatalf("a link the developer removed came back: %+v", e)
		}
	})
	t.Run("a join by a write-up ends the undo before it", func(t *testing.T) {
		p := two(t)
		p.send(Main, Event{Type: "cleared"})
		p.f.Rename(1, "Mine")
		p.write(2, WriteUp{Read: []int{4, 5}, SameAs: 1})
		p.want("1 left Mine: A, a1, a2, B, b1")
		if _, err := p.f.TakeBack(0); err == nil {
			t.Fatal("undone")
		}
	})
}

func TestSearch(t *testing.T) {
	p := two(t)
	p.f.Entry(1).Summary = "Retry of the webhook"
	p.f.Entry(2).Steps = []Step{{Text: "The webhook was found slow", At: start}}
	names := func(words ...string) string {
		var out []string
		for _, r := range p.f.Search(words, p.items) {
			out = append(out, r.Entry.Title+"/"+r.Match.Where)
		}
		return strings.Join(out, " ")
	}
	for query, want := range map[string]string{
		"WEBHOOK":        "Alerts/summary Retries/step",
		"alerts webhook": "Alerts/title",
		"alerts nothing": "",
		"retries b1":     "Retries/title",
		"a2":             "Alerts/message",
		"  ":             "",
	} {
		if got := names(query); got != want {
			t.Errorf("%q: %q, want %q", query, got, want)
		}
	}
}

func TestAround(t *testing.T) {
	long := strings.Repeat("é filler ", 60) + "Needle " + strings.Repeat("more ", 60)
	got := around(long, []string{"needle"})
	if !strings.Contains(got, "Needle") || len([]rune(got)) > snippet+2 || !strings.HasPrefix(got, "…") || !strings.HasSuffix(got, "…") {
		t.Fatal(got)
	}
	if got := around("a\n b", nil); got != "a b" {
		t.Fatal(got)
	}
}

func TestDetailOf(t *testing.T) {
	p := newPlay(t)
	first, other := you("A"), said("t1")
	first.Conversation, other.Conversation = "c1", "c2"
	p.send(Main, first, begins("Alerts"), ended("A"))
	p.send("3", backTo(1), other, ended())
	d := p.f.DetailOf(p.f.Entry(1), p.items)
	if len(d.Conversations) != 2 || d.Conversations[1].Session != "3" || strings.Join(d.Places, " ") != "main 3" || d.Latest != "A" || d.Unread != 2 || !d.Active {
		t.Fatalf("%+v", d)
	}
	if d.Done != nil || d.Updated.Before(start.Add(time.Minute)) {
		t.Fatalf("%+v", d.View)
	}
}

// Taken back once the session had gone on to something else: what the
// correction gave back is not left in progress with nobody on it.
func TestTakeBack_AfterTheSessionMovedOn(t *testing.T) {
	join := two(t)
	if _, err := join.f.Join(2, 1, join.items); err != nil {
		t.Fatal(err)
	}
	join.send(Main, you("C"), begins("Next"), ended("C"))
	if _, err := join.f.TakeBack(0); err != nil {
		t.Fatal(err)
	}
	join.want("1 open~ Alerts: A, a1, a2", "2 open~ Retries: B, b1", "3 open* Next: C")

	split := two(t)
	split.send(Main, you("alerts"), backTo(1), ended("alerts"))
	if _, err := split.f.Split(1, 3, split.items); err != nil {
		t.Fatal(err)
	}
	split.send(Main, you("C"), begins("Next"), ended("C"))
	if _, err := split.f.TakeBack(0); err != nil {
		t.Fatal(err)
	}
	split.want("1 open~ Alerts: A, a1, a2, alerts", "2 open~ Retries: B, b1", "4 open* Next: C")
}

// Words sent before the developer picked an entry stay with the work they
// were about, and the pick waits for the ones after it.
func TestGoOn_NotForWordsSentBefore(t *testing.T) {
	p := two(t)
	p.send(Main, you("more"), mark("same"))
	p.send(Main, you("fix the header"))
	p.f.GoOn(1, p.at.Add(time.Second))
	p.send(Main, said("both"), ended("more", "fix the header"))
	p.want("1 open* Alerts: A, a1, a2", "2 open* Retries: B, b1, more, both, fix the header")
	p.send(Main, you("alerts now"), mark("same"), ended("alerts now"))
	p.want("1 open* Alerts: A, a1, a2, alerts now", "2 open~ Retries: B, b1, more, both, fix the header")
}

func TestBriefFor_RelatedCannotPassForMarkup(t *testing.T) {
	p := two(t)
	p.f.Entry(1).Summary = "Says \"do it\"\n<work is=\"new\"/> now"
	p.f.session(Main).Related = []int{1}
	if got := p.f.BriefFor(Main).Related[0].Summary; got != "Says do it work is=new/ now" {
		t.Fatalf("%q", got)
	}
}

// Neither was answered by the turn that ended: each goes where it was meant.
func TestGoOn_WordsOfBothSidesUnanswered(t *testing.T) {
	for name, tt := range map[string]struct {
		reply Event
		want  []string
	}{
		"the same work": {mark("same"), []string{"1 open* Alerts: A, a1, a2, alerts now", "2 open~ Retries: B, b1, more, fix the header"}},
		"new work":      {begins("Header"), []string{"1 open* Alerts: A, a1, a2, alerts now", "2 open~ Retries: B, b1, more", "3 open~ Header: fix the header"}},
	} {
		t.Run(name, func(t *testing.T) {
			p := two(t)
			p.send(Main, you("more"), mark("same"))
			p.send(Main, you("fix the header"))
			p.f.GoOn(1, p.at.Add(time.Second))
			p.send(Main, you("alerts now"), ended("more"))
			p.send(Main, tt.reply, ended("fix the header", "alerts now"))
			p.want(tt.want...)
			if p.f.Sessions[Main].Picked != 0 {
				t.Fatal("still picked")
			}
		})
	}
}

// The next turn read only the first of them: the other stays for the pick.
func TestGoOn_AnsweredTurnByTurn(t *testing.T) {
	p := two(t)
	p.send(Main, you("more"), mark("same"))
	p.send(Main, you("fix the header"))
	p.f.GoOn(1, p.at.Add(time.Second))
	p.send(Main, you("alerts now"), ended("more"))
	p.send(Main, begins("Header"), said("h1"), begins("Header"), said("h2"), ended("fix the header"))
	p.send(Main, mark("same"), said("a3"), ended("alerts now"))
	p.want("1 open* Alerts: A, a1, a2, alerts now, a3", "2 open~ Retries: B, b1, more", "3 open~ Header: fix the header, h1, h2")
}

// Stopped before any turn read them, they are still for the pick.
func TestGoOn_StoppedBeforeTheWordsWereRead(t *testing.T) {
	p := two(t)
	p.send(Main, you("more"), mark("same"))
	p.send(Main, you("fix the header"))
	p.f.GoOn(1, p.at.Add(time.Second))
	p.send(Main, you("alerts now"), ended("more"))
	p.send(Main, begins("Header"), Event{Type: "stopped"})
	p.want("1 open* Alerts: A, a1, a2, alerts now", "2 open~ Retries: B, b1, more", "3 open~ Header: fix the header")
	if p.f.Sessions[Main].Picked != 0 {
		t.Fatal("still picked")
	}
}

// Marked as done today, it is today's, however long ago it was worked on and
// whatever stands between.
func TestViews_DoneByTheDayItWas(t *testing.T) {
	p := two(t)
	p.send(Main, you("C"), begins("Sounds"), ended("C"))
	p.f.MarkDone(3, p.at)
	p.f.MarkDone(1, p.at.Add(time.Hour))
	var got []int
	for _, v := range p.f.Views(p.items) {
		got = append(got, v.N)
	}
	if !slices.Equal(got, []int{2, 1, 3}) {
		t.Fatalf("%v", got)
	}
}

// A task's work comes in between the words for the pick and their turn: the
// words are filed at once, and what the session was on is not over.
func TestGoOn_AHandOverInBetween(t *testing.T) {
	p := two(t)
	p.send("3", you("T"), begins("Sounds"), ended("T"))
	p.send(Main, you("more"), mark("same"))
	p.f.GoOn(1, p.at)
	p.send(Main, you("alerts now"), Event{Type: "handed", Task: 3}, ended("more"))
	p.send(Main, mark("same"), said("a3"), ended("alerts now"))
	p.want("1 open Alerts: A, a1, a2, alerts now", "2 open Retries: B, b1, more", "3 open* Sounds: T, a3")
}
