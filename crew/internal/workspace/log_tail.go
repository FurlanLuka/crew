package workspace

import (
	"io"
	"os"
	"strings"
)

// A server's log is only cut when the server starts, so one that runs for days
// reaches hundreds of megabytes: a tail is read from the file's end.
var (
	// How much of the end is read first; four times as much each time it held too little.
	tailWindow int64 = 512 << 10
	// The start of what was read never counts as the tail: an export opening there is still
	// seen whole by the cleaning, so a value cut in two is not shown.
	tailGuard = 128 << 10
)

// ReadLogTail is the end of a log, from the byte `from` on: enough of it that the
// last n lines pick makes of it are the last n it makes of the whole file, which
// it is at n ≤ 0. It holds more than n: only those last n may be shown, as what
// is before them can be the rest of a value whose export was not read. endAt says
// where the text ends for a reader that leaves an unfinished end for later; nil
// takes all of it.
func ReadLogTail(path string, n int, pick func(text string) []string, endAt func(text string) int) (text string, from int64, err error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", 0, err
	}
	if endAt == nil {
		endAt = func(text string) int { return len(text) }
	}
	size := info.Size()

	for window := tailWindow; n > 0 && window < size; window *= 4 {
		start := size - window
		data, err := io.ReadAll(io.NewSectionReader(f, start, window))
		if err != nil {
			return "", 0, err
		}
		read := string(data)
		// It starts inside a line, and maybe inside a character.
		cut := strings.IndexByte(read, '\n') + 1
		tail := read[cut:]
		tail = tail[:endAt(tail)]
		if cut > 0 && holdsTail(tail, tailGuard-cut, n, pick) {
			return tail, start + int64(cut), nil
		}
	}

	data, err := io.ReadAll(io.NewSectionReader(f, 0, size))
	if err != nil {
		return "", 0, err
	}
	text = string(data)
	return text[:endAt(text)], 0, nil
}

// holdsTail says at least n of the lines pick makes of text come after its
// guard, its first bytes up to the last line ending there. Pure.
func holdsTail(text string, guard, n int, pick func(text string) []string) bool {
	if guard <= 0 || guard >= len(text) {
		return false
	}
	head := text[:strings.LastIndexByte(text[:guard], '\n')+1]
	return len(pick(text))-len(pick(head)) >= n
}
