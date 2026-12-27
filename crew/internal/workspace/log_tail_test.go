package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func smallTail(t *testing.T, window, guard int64) {
	t.Helper()
	oldWindow, oldGuard := tailWindow, tailGuard
	tailWindow, tailGuard = window, guard
	t.Cleanup(func() { tailWindow, tailGuard = oldWindow, oldGuard })
}

func lastOf(lines []string, n int) []string {
	return lines[max(0, len(lines)-n):]
}

// The tail is what the whole file would have given, whatever its lines are.
func TestReadLogTailMatchesTheWholeFile(t *testing.T) {
	numbered := func(n int) string {
		var b strings.Builder
		for i := range n {
			fmt.Fprintf(&b, "line %d ✓\n", i)
		}
		return b.String()
	}
	tests := []struct {
		name, text string
	}{
		{"empty", ""},
		{"shorter than a read", "one\ntwo\n"},
		{"many lines", numbered(2000)},
		{"no newline at the end", numbered(2000) + "last"},
		{"most lines dropped by the cleaning", numbered(50) + strings.Repeat("\x1b[2K\n", 3000) + "end\n"},
		{"one line longer than several reads", numbered(50) + strings.Repeat("é", 3000) + "\nend\n"},
		{"a value over several lines", numbered(300) + "export KEY='" + strings.Repeat("part\n", 10) + "'\n" + numbered(20)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			smallTail(t, 512, 128)
			path := filepath.Join(t.TempDir(), "web.log")
			if err := os.WriteFile(path, []byte(tt.text), 0o600); err != nil {
				t.Fatal(err)
			}
			for _, n := range []int{0, 1, 5, 25, 300} {
				text, from, err := ReadLogTail(path, n, CleanLogLines)
				if err != nil {
					t.Fatal(err)
				}
				if tt.text[from:] != text {
					t.Fatalf("n=%d: from %d is not where the text starts", n, from)
				}
				got, want := CleanLogLines(text), CleanLogLines(tt.text)
				if n > 0 {
					got, want = lastOf(got, n), lastOf(want, n)
				}
				if !slices.Equal(got, want) {
					t.Fatalf("n=%d: got %q, want %q", n, got, want)
				}
			}
		})
	}
}

// A log only starts over with its server: reading its end must not cost its whole length.
func TestReadLogTailReadsOnlyTheEnd(t *testing.T) {
	path := filepath.Join(t.TempDir(), "web.log")
	if err := os.WriteFile(path, []byte(strings.Repeat("a line the server wrote\n", 400_000)), 0o600); err != nil {
		t.Fatal(err)
	}
	text, _, err := ReadLogTail(path, 300, CleanLogLines)
	if err != nil {
		t.Fatal(err)
	}
	if int64(len(text)) > tailWindow {
		t.Fatalf("read %d bytes for 300 lines", len(text))
	}
}
