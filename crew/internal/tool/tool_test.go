package tool

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
)

func TestTools(t *testing.T) {
	saved := config.ConfigDir
	config.ConfigDir = t.TempDir()
	t.Cleanup(func() { config.ConfigDir = saved })

	if list, err := List(); err != nil || len(list) != 0 {
		t.Fatalf("empty: %v %v", list, err)
	}
	review, err := Add("Review PR", "Review the open PR and list what to fix.")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Add("review pr", "again"); err == nil {
		t.Error("a duplicate name (any case) was added")
	}
	for _, bad := range [][2]string{{"", "p"}, {"x", " "}, {"a name far longer than any label should be", "p"}} {
		if _, err := Add(bad[0], bad[1]); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	Add("Logs", "Read the last hour of logs.")

	last := InTask
	if got, err := Set("review pr", nil, nil, &last); err != nil || got.Last != InTask || got.ID != review.ID {
		t.Errorf("set by name: %+v %v", got, err)
	}
	bogus := "elsewhere"
	if _, err := Set(review.ID, nil, nil, &bogus); err == nil {
		t.Error("--last=elsewhere accepted")
	}
	name := "Logs"
	if _, err := Set(review.ID, &name, nil, nil); err == nil {
		t.Error("renamed onto another tool's name")
	}
	if _, err := Remove(review.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := List(); len(list) != 1 || list[0].Name != "Logs" {
		t.Errorf("left %+v", list)
	}
}

// A tool fits the task it becomes when run as one: the shared limits.
func TestLimits_FitATask(t *testing.T) {
	data, err := os.ReadFile("../../../voiceos/test/fixtures/shared/task-limits.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Title, Body, ToolName int }
	json.Unmarshal(data, &f)
	if MaxName != f.ToolName || MaxName > f.Title || MaxPrompt != f.Body {
		t.Errorf("name %d (title %d), prompt %d (body %d)", MaxName, f.Title, MaxPrompt, f.Body)
	}
	saved := config.ConfigDir
	config.ConfigDir = t.TempDir()
	t.Cleanup(func() { config.ConfigDir = saved })
	if _, err := Add("Long", strings.Repeat("x", f.Body+1)); err == nil || !strings.Contains(err.Error(), "at most 20000") {
		t.Errorf("add: %v", err)
	}
	if _, err := Add("a\nb", "p"); err == nil {
		t.Error("a two-line name was added")
	}
	if _, err := Add("Ok", strings.Repeat("x", f.Body)); err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("y", f.Body+1)
	if _, err := Set("Ok", nil, &long, nil); err == nil {
		t.Error("set took an over-limit prompt")
	}
}

// A tool an older build saved over the limits still takes --last.
func TestSet_ChecksOnlyWhatChanges(t *testing.T) {
	saved := config.ConfigDir
	config.ConfigDir = t.TempDir()
	t.Cleanup(func() { config.ConfigDir = saved })
	os.WriteFile(path(), []byte(`[{"id":"0a1b2c","name":"`+strings.Repeat("n", MaxName+5)+`","prompt":"p"}]`), 0o644)
	last := InTask
	if got, err := Set("0a1b2c", nil, nil, &last); err != nil || got.Last != InTask {
		t.Errorf("%+v %v", got, err)
	}
	bad := "a\nb"
	if _, err := Set("0a1b2c", &bad, nil, nil); err == nil {
		t.Error("a two-line name was set")
	}
}
