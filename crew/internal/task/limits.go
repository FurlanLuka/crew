package task

import (
	"fmt"
	"strings"
	"unicode/utf16"
)

// Limits are the one set of limits on a task's text, the same numbers as
// voiceos/test/fixtures/shared/task-limits.json: crew refuses what is over,
// Voice OS checks what crosses machines against them. Lengths count UTF-16
// units, as the schemas on the Voice OS side do.
var Limits = struct {
	Title, Summary, Body, FactLabel, FactValue, Facts int
}{Title: 200, Summary: 1000, Body: 20000, FactLabel: 40, FactValue: 300, Facts: 20}

// CheckText refuses a task's text over the limits, or a newline in a title
// or a fact — each is one line wherever it is shown. Pure.
func CheckText(title, summary, body string, facts []Fact) error {
	if err := oneLine("the title", title, Limits.Title); err != nil {
		return err
	}
	if n := units(summary); n > Limits.Summary {
		return fmt.Errorf("the summary is %d characters — at most %d", n, Limits.Summary)
	}
	if n := units(body); n > Limits.Body {
		return fmt.Errorf("the body is %d characters — at most %d", n, Limits.Body)
	}
	if len(facts) > Limits.Facts {
		return fmt.Errorf("%d facts — at most %d", len(facts), Limits.Facts)
	}
	for _, f := range facts {
		if err := oneLine("fact label '"+truncate(f.Label, 40)+"'", f.Label, Limits.FactLabel); err != nil {
			return err
		}
		if err := oneLine("the value of fact '"+f.Label+"'", f.Value, Limits.FactValue); err != nil {
			return err
		}
	}
	return nil
}

func oneLine(what, s string, limit int) error {
	if strings.ContainsAny(s, "\r\n") {
		return fmt.Errorf("%s has a newline — it is one line", what)
	}
	if n := units(s); n > limit {
		return fmt.Errorf("%s is %d characters — at most %d", what, n, limit)
	}
	return nil
}

func units(s string) int { return len(utf16.Encode([]rune(s))) }

// Length is s's length as the limits count it: UTF-16 units.
func Length(s string) int { return units(s) }

// truncate cuts s to at most limit UTF-16 units, an ellipsis last when cut.
func truncate(s string, limit int) string {
	if units(s) <= limit {
		return s
	}
	var out []rune
	n := 0
	for _, r := range s {
		w := len(utf16.Encode([]rune{r}))
		if n+w > limit-1 {
			break
		}
		out = append(out, r)
		n += w
	}
	return string(out) + "…"
}
