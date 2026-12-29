package changelog

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

var start = time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)

// play drives sessions the way the server does, one minute apart.
type play struct {
	t     *testing.T
	f     *File
	at    time.Time
	n     int
	items map[int]Item
}

func newPlay(t *testing.T) *play {
	return &play{t: t, f: newFile("store-front/main"), at: start, items: map[int]Item{}}
}

func (p *play) send(key string, evs ...Event) {
	p.t.Helper()
	for i := range evs {
		p.at = p.at.Add(time.Minute)
		evs[i].At = p.at
	}
	p.n++
	p.f.Record(key, Batch{ID: fmt.Sprint("b", p.n), Events: evs})
	p.keep()
}

// keep is what the store does with new items.
func (p *play) keep() {
	for _, it := range p.f.added {
		p.items[it.Seq] = it
	}
	p.f.added = nil
}

func you(text string) Event  { return Event{Type: "you", Text: text, Message: text} }
func said(text string) Event { return Event{Type: "item", Kind: Said, Text: text} }
func did(kind Kind, text string) Event {
	return Event{Type: "item", Kind: kind, Text: text}
}
func mark(is string) Event           { return Event{Type: "mark", Is: is} }
func begins(title string) Event      { return Event{Type: "mark", Is: "new", Title: title} }
func backTo(n int) Event             { return Event{Type: "mark", Is: "back", Entry: n} }
func ended(answered ...string) Event { return Event{Type: "turn_ended", Answered: &answered} }

// shape is the changelog as a test reads it: "1 open* Alerts: ask, reply"
// (* a session is on it, ~ it is closing, < it continues).
func (p *play) shape() string {
	var out []string
	for _, e := range p.f.Entries {
		var texts []string
		for _, seq := range e.Items {
			texts = append(texts, p.items[seq].Text)
		}
		line := fmt.Sprintf("%d %s", e.N, e.State)
		if p.f.isOn(e.N) {
			line += "*"
		}
		if e.Closing {
			line += "~"
		}
		if e.Continues != 0 {
			line += fmt.Sprintf("<%d", e.Continues)
		}
		out = append(out, line+" "+e.Title+": "+strings.Join(texts, ", "))
	}
	return strings.Join(out, "\n")
}

func (p *play) want(lines ...string) {
	p.t.Helper()
	if got := p.shape(); got != strings.Join(lines, "\n") {
		p.t.Fatalf("got\n%s\nwant\n%s", got, strings.Join(lines, "\n"))
	}
}

func TestRecord_AReplyPlacesTheWords(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("add alerts"))
	p.want()
	p.send(Main, begins("Alerts"), said("on it"), did(Commit, "alerts"), mark("same"), said("built"), ended("add alerts"))
	p.want("1 open* Alerts: add alerts, on it, alerts, built")

	p.send(Main, you("why two rows?"), mark("aside"), said("because"), ended("why two rows?"))
	p.want("1 open* Alerts: add alerts, on it, alerts, built")

	p.send(Main, you("now retries"), begins("Retries"), said("sure"), ended("now retries"))
	p.want("1 open~ Alerts: add alerts, on it, alerts, built", "2 open* Retries: now retries, sure")

	p.send(Main, you("alerts again"), backTo(1), said("back"), ended("alerts again"))
	p.want("1 open* Alerts: add alerts, on it, alerts, built, alerts again, back", "2 open~ Retries: now retries, sure")
}

// Words sent while a turn runs belong to the reply that reads them, and the
// running work goes on where it was.
func TestRecord_WordsSentMidTurn(t *testing.T) {
	first := func(t *testing.T) *play {
		p := newPlay(t)
		p.send(Main, you("A"), begins("Alerts"), said("working"))
		p.send(Main, you("B"))
		p.send(Main, did(Commit, "alerts"))
		p.want("1 open* Alerts: A, working, alerts")
		return p
	}
	t.Run("the turn ends without reading them", func(t *testing.T) {
		p := first(t)
		p.send(Main, mark("same"), said("alerts done"), ended("A"))
		p.want("1 open* Alerts: A, working, alerts, alerts done")
		p.send(Main, begins("Retries"), said("retries next"), ended("B"))
		p.want("1 open~ Alerts: A, working, alerts, alerts done", "2 open* Retries: B, retries next")
	})
	t.Run("the turn reads them and turns to new work", func(t *testing.T) {
		p := first(t)
		p.send(Main, begins("Retries"), said("both"), ended("A", "B"))
		p.want("1 open~ Alerts: A, working, alerts", "2 open* Retries: B, both")
	})
	t.Run("the turn reads them as the same work", func(t *testing.T) {
		p := first(t)
		p.send(Main, mark("same"), said("both"), ended("A", "B"))
		p.want("1 open* Alerts: A, working, alerts, both, B")
	})
	t.Run("a Claude that does not say what it answered", func(t *testing.T) {
		p := first(t)
		p.send(Main, mark("same"), said("both"), Event{Type: "turn_ended"})
		p.want("1 open* Alerts: A, working, alerts, both, B")
	})
	t.Run("the session stops", func(t *testing.T) {
		p := first(t)
		p.send(Main, Event{Type: "stopped"})
		p.want("1 open* Alerts: A, working, alerts, B")
		p.send(Main, you("C"), begins("Next"), ended("C"))
		p.want("1 open~ Alerts: A, working, alerts, B", "2 open* Next: C")
	})
}

// A helper that comes back starts a turn of the session's own: words sent
// during it are not what it answers.
func TestRecord_ATurnNobodyAskedFor(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), ended("A"))
	p.send(Main, did(AgentDone, "found it"))
	p.send(Main, you("B"))
	p.send(Main, mark("same"), said("the helper is back"), ended())
	p.want("1 open* Alerts: A, found it, the helper is back")
	p.send(Main, begins("Retries"), said("ok"), ended("B"))
	p.want("1 open~ Alerts: A, found it, the helper is back", "2 open* Retries: B, ok")
}

func TestRecord_WithoutMarks(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("hello"), said("hi"), ended("hello"))
	p.want()
	p.send(Main, you("add alerts"), mark("same"), said("ok"), ended("add alerts"))
	p.want("1 open* add alerts: add alerts, ok")
	p.send(Main, you("why?"), mark("aside"), said("so"), ended("why?"))
	p.send(Main, you("go on"), said("done"), ended("go on"))
	p.want("1 open* add alerts: add alerts, ok, go on, done")
}

func TestRecord_MarksThatMeanTheSameEntry(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), said("one"), begins("alerts"), said("two"), ended("A"))
	p.want("1 open* Alerts: A, one, two")
	p.send(Main, you("B"), backTo(9), said("no such entry"), ended("B"))
	p.want("1 open* Alerts: A, one, two, B, no such entry")
	p.send(Main, you("C"), begins("  <b>\"\n "), said("no title"), ended("C"))
	if len(p.f.Entries) != 2 || p.f.Entries[1].Title != "b" {
		t.Fatalf("%s", p.shape())
	}
}

func TestRecord_FinishedWorkPickedUpAgain(t *testing.T) {
	for _, tt := range []struct {
		name  string
		after time.Duration
		byYou bool
		want  []string
	}{
		{"a moment later it had not ended", time.Hour + 59*time.Minute, false, []string{"1 open* Alerts: A, B, ok", "2 open~ Retries: R"}},
		{"later it is a new piece", 2*time.Hour + time.Minute, false, []string{"1 done Alerts: A", "2 open~ Retries: R", "3 open*<1 Alerts: B, ok"}},
		{"ended by the developer it stays ended", time.Minute, true, []string{"1 done Alerts: A", "2 open~ Retries: R", "3 open*<1 Alerts: B, ok"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := newPlay(t)
			p.send(Main, you("A"), begins("Alerts"), ended("A"))
			p.send(Main, you("R"), begins("Retries"), ended("R"))
			e := p.f.Entry(1)
			done := p.at
			e.State, e.Done, e.Closing, e.ByYou.State = Done, &done, false, tt.byYou
			p.at = p.at.Add(tt.after - 2*time.Minute)
			p.send(Main, you("B"), backTo(1), said("ok"), ended("B"))
			p.want(tt.want...)
		})
	}
}

func TestRecord_DoneWhileItsSessionIsOnIt(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), said("built"))
	if _, err := p.f.MarkDone(1, p.at); err != nil {
		t.Fatal(err)
	}
	p.send(Main, mark("same"), said("all done"), ended("A"))
	p.want("1 done* Alerts: A, built, all done")
	p.send(Main, you("one more thing"), mark("same"), said("ok"), ended("one more thing"))
	p.want("1 done Alerts: A, built, all done", "2 open*<1 Alerts: one more thing, ok")
}

// The main session goes on with a task's entry; its own stays open, and
// neither closes by it.
func TestRecord_HandedOver(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), ended("A"))
	p.send("3", you("T"), begins("Retries"), said("built"), ended("T"))
	p.send(Main, Event{Type: "handed", Task: 3}, mark("same"), did(Merged, "retries"), ended())
	p.want("1 open Alerts: A", "2 open* Retries: T, built, retries")
	if owner := p.f.Entry(2).Owner; owner != Main {
		t.Fatalf("owner %s", owner)
	}
	p.send(Main, Event{Type: "handed", Task: 9})
	p.want("1 open Alerts: A", "2 open* Retries: T, built, retries")
}

// An entry closes when its owner leaves and nobody else is on it.
func TestRecord_LeavingWorkAnotherSessionIsOn(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), ended("A"))
	p.send("3", you("T"), backTo(1), said("part of it"), ended("T"))
	p.send(Main, you("B"), begins("Retries"), ended("B"))
	p.want("1 open* Alerts: A, T, part of it", "2 open* Retries: B")
	p.send("3", Event{Type: "cleared"})
	p.want("1 open~ Alerts: A, T, part of it", "2 open* Retries: B")
	p.send(Main, you("C"), Event{Type: "cleared"})
	p.want("1 open~ Alerts: A, T, part of it", "2 open~ Retries: B, C")
}

// The task may be closed, and its session forgotten, before the main session
// is told.
func TestRecord_HandedOverByAClosedTask(t *testing.T) {
	p := newPlay(t)
	p.send("3", you("T"), begins("Retries"), said("built"), ended("T"))
	p.f.SettleGone(p.at, func(int) bool { return false })
	p.want("1 open~ Retries: T, built")
	p.send(Main, Event{Type: "handed", Task: 3}, did(Merged, "retries"), ended())
	p.want("1 open* Retries: T, built, retries")
}

// A write-up may give the entry another title in the middle of a turn, whose
// next reply says "new" with the old one.
func TestRecord_NewSaidAgainAfterARetitle(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Alerts"), said("one"))
	p.f.Entry(1).Title = "Phone alerts"
	p.send(Main, begins("Alerts"), said("two"), ended("A"))
	p.want("1 open* Phone alerts: A, one, two")

	// Joined with another meanwhile, it is that one.
	p.send(Main, you("B"), begins("Sounds"), said("b1"))
	if _, err := p.f.Join(2, 1, p.items); err != nil {
		t.Fatal(err)
	}
	p.send(Main, begins("Sounds"), said("b2"), ended("B"))
	p.want("1 open* Phone alerts: A, one, two, B, b1, b2")
}

func TestRecord_ABatchTwiceIsOnce(t *testing.T) {
	p := newPlay(t)
	b := Batch{ID: "x", Events: []Event{you("A"), begins("Alerts"), said("ok"), ended("A")}}
	p.f.Record(Main, b)
	p.keep()
	before, _ := json.Marshal(p.f)
	p.f.Record(Main, b)
	after, _ := json.Marshal(p.f)
	if string(before) != string(after) || len(p.f.added) != 0 {
		t.Fatalf("recorded twice:\n%s\n%s", before, after)
	}
}

func TestSettleGone(t *testing.T) {
	p := newPlay(t)
	p.send("3", you("T"), begins("Retries"), said("built"), ended("T"))
	p.send("4", you("U"), begins("Alerts"), ended("U"))
	live := func(n int) bool { return n == 4 }
	if !p.f.SettleGone(p.at, live) {
		t.Fatal("nothing settled")
	}
	p.want("1 open~ Retries: T, built", "2 open* Alerts: U")
	if p.f.SettleGone(p.at, live) {
		t.Fatal("settled twice")
	}

	// Set aside by a hand-over, then a day without a word.
	q := newPlay(t)
	q.send(Main, you("A"), begins("Alerts"), ended("A"))
	q.send("3", you("T"), begins("Retries"), ended("T"))
	q.send(Main, Event{Type: "handed", Task: 3})
	all := func(int) bool { return true }
	if q.f.SettleGone(q.at.Add(23*time.Hour), all) || !q.f.SettleGone(q.at.Add(25*time.Hour), all) {
		t.Fatalf("%s", q.shape())
	}
	q.want("1 open~ Alerts: A", "2 open* Retries: T")
}

func TestDue(t *testing.T) {
	with := func(change func(*Entry)) *File {
		f := newFile("ws/main")
		e := f.newEntry("Alerts", start, Main)
		change(e)
		return f
	}
	fresh := func(n int) func(*Entry) {
		return func(e *Entry) { e.Fresh = make([]int, n) }
	}
	for _, tt := range []struct {
		name  string
		f     *File
		quiet time.Duration
		want  int
	}{
		{"nothing new", with(func(*Entry) {}), time.Hour * 48, 0},
		{"39 new, still going", with(fresh(39)), 0, 0},
		{"40 new", with(fresh(40)), 0, 1},
		{"paused 14:59", with(fresh(1)), 15*time.Minute - time.Second, 0},
		{"paused 15:00", with(fresh(1)), 15 * time.Minute, 1},
		{"closing with all of it read", with(func(e *Entry) { e.Closing = true }), 0, 1},
		{"to be stated again", with(func(e *Entry) { e.Restate = true }), 0, 1},
		{"a removed workstream's", func() *File { f := with(fresh(40)); f.Removed = &start; return f }(), 0, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := len(tt.f.Due(start.Add(tt.quiet))); got != tt.want {
				t.Fatalf("%d due, want %d", got, tt.want)
			}
		})
	}
}

// More than one write-up can read: the first may not say how it ended.
func TestJobFor_ReadsAPartOfALongStretch(t *testing.T) {
	f, items := newFile("ws/main"), map[int]Item{}
	e := f.newEntry("Alerts", start, Main)
	e.Closing = true
	for i := 1; i <= maxJobItems+5; i++ {
		e.Items, e.Fresh = append(e.Items, i), append(e.Fresh, i)
		items[i] = Item{Seq: i, Kind: Said, Text: "x"}
	}
	if job := f.JobFor(e, items); len(job.Items) != maxJobItems || job.Closing {
		t.Fatalf("%d items, closing %v", len(job.Items), job.Closing)
	}
	e.Fresh = e.Fresh[:3]
	if job := f.JobFor(e, items); len(job.Items) != 3 || !job.Closing {
		t.Fatalf("%d items, closing %v", len(job.Items), job.Closing)
	}
}

func TestBriefFor(t *testing.T) {
	p := newPlay(t)
	p.send(Main, you("A"), begins("Phone alerts for asks"), ended("A"))
	p.send(Main, you("B"), begins("Retries"), ended("B"))
	p.send(Main, you("C"), begins("Phone alerts on Android"), ended("C"))
	b := p.f.BriefFor(Main)
	if b.Current == nil || b.Current.N != 3 || len(b.Earlier) != 2 || b.Earlier[0].N != 2 {
		t.Fatalf("%+v", b)
	}
	if len(b.Related) != 1 || b.Related[0].N != 1 {
		t.Fatalf("related %+v", b.Related)
	}
	// Told once: not again with the words after.
	p.send(Main, you("D"), mark("same"), ended("D"))
	if b := p.f.BriefFor(Main); len(b.Related) != 0 {
		t.Fatalf("related again %+v", b.Related)
	}
	// A task that has not begun hears first of what the main session is on.
	if b := p.f.BriefFor("5"); b.Current != nil || b.Earlier[0].N != 3 || len(b.Earlier) != 3 {
		t.Fatalf("%+v", b)
	}
}

func TestCleanTitle(t *testing.T) {
	for in, want := range map[string]string{
		"  Phone\n alerts ":          "Phone alerts",
		`<work is="new"/>x`:          "work is=new/x",
		"Phone\u200b al\u202eerts":   "Phone alerts",
		strings.Repeat("alert ", 30): strings.TrimSpace(strings.Repeat("alert ", 13)) + "…",
	} {
		if got := CleanTitle(in); got != want {
			t.Errorf("CleanTitle(%q) = %q, want %q", in, got, want)
		}
	}
	if !reflect.DeepEqual(clip("abc", 3), "abc") {
		t.Error("clipped what fits")
	}
}

// "back" is said again in each message of a turn, as "new" is.
func TestRecord_BackToFinishedWorkSaidTwice(t *testing.T) {
	p := two(t)
	e, long := p.f.Entry(1), start.AddDate(0, 0, -2)
	e.State, e.Done, e.Closing = Done, &long, false
	p.send(Main, you("again"), backTo(1), said("one"), backTo(1), said("two"), ended("again"))
	p.want("1 done Alerts: A, a1, a2", "2 open~ Retries: B, b1", "3 open*<1 Alerts: again, one, two")
}

// A hand-over begins a turn: words sent before its reply are another's.
func TestRecord_WordsRightAfterAHandOver(t *testing.T) {
	p := two(t)
	p.send("3", you("T"), begins("Sounds"), ended("T"))
	p.send(Main, Event{Type: "handed", Task: 3}, you("the settings page"), mark("same"), said("taken over"), ended("hand-over"))
	p.send(Main, begins("Settings"), ended("the settings page"))
	p.want("1 open~ Alerts: A, a1, a2", "2 open Retries: B, b1", "3 open* Sounds: T, taken over", "4 open* Settings: the settings page")
}

// Linked to work that was only left: that is gone back to, not carried on.
func TestRecord_BackToWhatTheCurrentOneIsLinkedTo(t *testing.T) {
	p := two(t)
	p.f.Entry(1).State = Left
	p.f.Entry(2).Continues = 1
	p.send(Main, you("alerts again"), backTo(1), ended("alerts again"))
	p.want("1 open* Alerts: A, a1, a2, alerts again", "2 open~<1 Retries: B, b1")
}

// The mark said again takes in what was sent meanwhile, before the turn goes
// aside or on to something else.
func TestRecord_WordsBetweenTheSameMarkTwice(t *testing.T) {
	for name, last := range map[string]Event{"aside": mark("aside"), "other work": begins("Retries")} {
		t.Run(name, func(t *testing.T) {
			p := newPlay(t)
			p.send(Main, you("the header"), begins("Header"), you("the footer too"), begins("Header"), last, ended("the header", "the footer too"))
			if got := p.shape(); !strings.Contains(fmt.Sprint(got), "Header: the header, the footer too") {
				t.Fatal(got)
			}
		})
	}
}
