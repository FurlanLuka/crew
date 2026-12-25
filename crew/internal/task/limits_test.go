package task

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// The limits are the fixture's: the server reads the same file.
func TestLimits_MatchTheSharedFixture(t *testing.T) {
	data, err := os.ReadFile("../../../voiceos/test/fixtures/shared/task-limits.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Title, Summary, Body, FactLabel, FactValue, Facts int }
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	got := struct{ Title, Summary, Body, FactLabel, FactValue, Facts int }(Limits)
	if got != f {
		t.Errorf("limits %+v, fixture %+v", got, f)
	}
}

func TestCheckText(t *testing.T) {
	ok := []Fact{{"PR", "#412"}}
	for _, tt := range []struct {
		name                 string
		title, summary, body string
		facts                []Fact
		wantErr              string
	}{
		{"within", "Fix it", "s", "b", ok, ""},
		{"title at the limit", strings.Repeat("x", 200), "", "", nil, ""},
		{"title over", strings.Repeat("x", 201), "", "", nil, "at most 200"},
		{"title newline", "a\nb", "", "", nil, "newline"},
		{"summary may be lines", "t", "a\nb", "", nil, ""},
		{"body over", "t", "", strings.Repeat("x", 20001), nil, "at most 20000"},
		{"label over", "t", "", "", []Fact{{strings.Repeat("l", 41), "v"}}, "at most 40"},
		{"value over", "t", "", "", []Fact{{"l", strings.Repeat("v", 301)}}, "at most 300"},
		{"value newline", "t", "", "", []Fact{{"l", "a\nb"}}, "newline"},
		{"a UTF-16 pair counts two", strings.Repeat("😀", 101), "", "", nil, "at most 200"},
	} {
		err := CheckText(tt.title, tt.summary, tt.body, tt.facts)
		if tt.wantErr == "" && err != nil || tt.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tt.wantErr)) {
			t.Errorf("%s: err = %v", tt.name, err)
		}
	}
}

func TestReportTitle_CutToTheLimit(t *testing.T) {
	got := ReportTitle("store-api/main", Task{N: 7, Title: strings.Repeat("x", 200)})
	if units(got) != Limits.Title || !strings.HasPrefix(got, "store-api/main#7: x") || !strings.HasSuffix(got, "…") {
		t.Errorf("%d: %q", units(got), got)
	}
	if got := ReportTitle("a/b", Task{N: 1, Title: "Fix"}); got != "a/b#1: Fix" {
		t.Errorf("%q", got)
	}
}
