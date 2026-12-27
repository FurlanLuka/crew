package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// Following a log larger than one read goes on right where the lines shown end.
func TestReadLogFollowing(t *testing.T) {
	old := strings.Repeat("a line the server wrote\n", 60_000) + "one\ntwo\n"
	tests := []struct {
		name, rest string
	}{
		{"a complete last line", ""},
		{"a line still being written", "thr"},
		{"an export still being typed", "export KEY='secret\npart\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "web.log")
			if err := os.WriteFile(path, []byte(old+tt.rest), 0o600); err != nil {
				t.Fatal(err)
			}
			shown, end, err := readLog(path, 2, true)
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(shown, []string{"one", "two"}) || end != int64(len(old)) {
				t.Fatalf("got %q ending at %d, want one, two at %d", shown, end, len(old))
			}
		})
	}
}
