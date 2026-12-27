package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func smallTail(t *testing.T, window int64, guard int) {
	t.Helper()
	oldWindow, oldGuard := tailWindow, tailGuard
	tailWindow, tailGuard = window, guard
	t.Cleanup(func() { tailWindow, tailGuard = oldWindow, oldGuard })
}

func lastOf(lines []string, n int) []string {
	return lines[max(0, len(lines)-n):]
}

func numbered(n int) string {
	var b strings.Builder
	for i := range n {
		fmt.Fprintf(&b, "line %d ✓\n", i)
	}
	return b.String()
}

// The tail is what the whole file would have given, whatever its lines are.
func TestReadLogTailMatchesTheWholeFile(t *testing.T) {
	tests := []struct {
		name, text string
	}{
		{"empty", ""},
		{"shorter than a read", "one\ntwo\n"},
		{"many lines", numbered(2000)},
		{"no newline at the end", numbered(2000) + "last"},
		{"most lines dropped by the cleaning", numbered(50) + strings.Repeat("\x1b[2K\n", 3000) + "end\n"},
		{"one line longer than several reads", numbered(50) + strings.Repeat("é", 3000) + "\nend\n"},
		{"a value over several lines", numbered(300) + "export KEY='" + strings.Repeat("part\n", 10) + "'; PORT=1 x\n" + numbered(20)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			smallTail(t, 512, 128)
			path := filepath.Join(t.TempDir(), "web.log")
			if err := os.WriteFile(path, []byte(tt.text), 0o600); err != nil {
				t.Fatal(err)
			}
			for _, n := range []int{0, 1, 5, 25, 300} {
				text, from, err := ReadLogTail(path, n, CleanLogLines, nil)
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
	text, _, err := ReadLogTail(path, 300, CleanLogLines, nil)
	if err != nil {
		t.Fatal(err)
	}
	if int64(len(text)) > tailWindow {
		t.Fatalf("read %d bytes for 300 lines", len(text))
	}
}

// Wherever the read starts, inside a value too, the rest of that value is never shown.
func TestReadLogTailNeverShowsACutValue(t *testing.T) {
	smallTail(t, 512, 256)
	value := "export A='" + strings.Repeat("part\n", 20) + "'; export B='" + strings.Repeat("part\n", 5) + "'; PORT=1 x\n"
	path := filepath.Join(t.TempDir(), "web.log")
	picks := map[string]func(string) []string{"clean": CleanLogLines, "output": outputLines}
	// Ends with a line still being written, which a follower leaves out.
	unfinished := func(text string) int { return strings.LastIndexByte(text, '\n') + 1 }

	for after := 200; after <= 520; after++ {
		tail := strings.Repeat("ab\n", after/3) + strings.Repeat("x", after%3)
		whole := numbered(300) + value + tail
		if err := os.WriteFile(path, []byte(whole), 0o600); err != nil {
			t.Fatal(err)
		}
		for name, pick := range picks {
			for _, endAt := range []func(string) int{nil, unfinished} {
				full := whole
				if endAt != nil {
					full = whole[:endAt(whole)]
				}
				lines := after / 3
				for _, n := range []int{lines - 40, lines - 1, lines, lines + 1, lines + 5} {
					text, _, err := ReadLogTail(path, n, pick, endAt)
					if err != nil {
						t.Fatal(err)
					}
					got := lastOf(pick(text), n)
					if !slices.Equal(got, lastOf(pick(full), n)) || slices.Contains(got, "part") {
						t.Fatalf("%s, %d bytes after, n=%d: got %q", name, after, n, got)
					}
				}
			}
		}
	}
}

// Evidence counts what the server said: a log ending in more blank lines than one read holds.
func TestTailLogPastBlankLines(t *testing.T) {
	smallTail(t, 512, 128)
	path := filepath.Join(t.TempDir(), "web.log")
	if err := os.WriteFile(path, []byte(numbered(300)+"boom\n"+strings.Repeat("\n", 2000)), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := tailLog(path, 2); got != "line 299 ✓\nboom" {
		t.Fatalf("got %q", got)
	}
}
