package changelog

import (
	"sort"
	"strings"
	"time"
	"unicode"
)

// Match is where a search found an entry.
type Match struct {
	Where string    `json:"where"` // title | summary | step | message
	Text  string    `json:"text"`
	At    time.Time `json:"at"`
}

// Found is one entry a search turned up.
type Found struct {
	Entry *Entry
	Match Match
	score int
}

// snippet is how much of a long text a result shows around its first word.
const snippet = 160

// Search is the entries that hold every word, the best first: a title beats a
// summary, a summary what was said on the way. Pure.
func (f *File) Search(words []string, items map[int]Item) []Found {
	want := []string{}
	for _, w := range words {
		for _, part := range strings.Fields(strings.ToLower(w)) {
			want = append(want, part)
		}
	}
	if len(want) == 0 {
		return nil
	}
	var out []Found
	for _, e := range f.Entries {
		if found, ok := e.match(want, items); ok {
			out = append(out, found)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].score != out[j].score {
			return out[i].score > out[j].score
		}
		return out[i].Entry.Updated.After(out[j].Entry.Updated)
	})
	return out
}

type field struct {
	where, text string
	at          time.Time
	weight      int
}

func (e *Entry) match(want []string, items map[int]Item) (Found, bool) {
	fields := []field{{"title", e.Title, e.Started, 8}, {"summary", e.Summary + " " + e.Outcome, e.Updated, 4}}
	for _, s := range e.Steps {
		fields = append(fields, field{"step", s.Text, s.At, 2})
	}
	for _, seq := range e.Items {
		if it, ok := items[seq]; ok {
			fields = append(fields, field{"message", it.Text, it.At, 1})
		}
	}
	missing := map[string]bool{}
	for _, w := range want {
		missing[w] = true
	}
	score, best, bestHits := 0, field{}, 0
	for _, fd := range fields {
		text, hits := strings.ToLower(fd.text), 0
		for _, w := range want {
			if strings.Contains(text, w) {
				hits++
				delete(missing, w)
			}
		}
		if hits == 0 {
			continue
		}
		if s := hits * fd.weight; s > score {
			score = s
		}
		if hits > bestHits {
			best, bestHits = fd, hits
		}
	}
	if len(missing) > 0 {
		return Found{}, false
	}
	return Found{Entry: e, Match: Match{Where: best.where, Text: around(best.text, want), At: best.at}, score: score}, true
}

// around is the part of text near the first word found, on one line. Pure.
func around(text string, want []string) string {
	line := []rune(strings.TrimSpace(spaces.ReplaceAllString(text, " ")))
	if len(line) <= snippet {
		return string(line)
	}
	// Lowered rune by rune, so a position in one is a position in the other.
	low := make([]rune, len(line))
	for i, r := range line {
		low[i] = unicode.ToLower(r)
	}
	at := len(line)
	for _, w := range want {
		if i := strings.Index(string(low), w); i >= 0 {
			if n := len([]rune(string(low)[:i])); n < at {
				at = n
			}
		}
	}
	if at == len(line) {
		at = 0
	}
	start := at - snippet/3
	if start < 0 {
		start = 0
	}
	end := start + snippet
	if end > len(line) {
		end = len(line)
	}
	out := strings.TrimSpace(string(line[start:end]))
	if start > 0 {
		out = "…" + out
	}
	if end < len(line) {
		out += "…"
	}
	return out
}
