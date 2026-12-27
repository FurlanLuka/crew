package workspace

import (
	"bytes"
	"io"
	"os"
)

// A server's log is only cut when the server starts, so one that runs for days
// reaches hundreds of megabytes: a tail is read from the file's end.
var (
	// How much of the end is read first; four times as much each time it held too little.
	tailWindow int64 = 512 << 10
	// The start of what was read never counts as the tail: an export opening there is still
	// seen whole by the cleaning, so a value cut in two is not shown.
	tailGuard int64 = 128 << 10
)

// ReadLogTail is the end of a log, long enough that its last n lines, as pick
// makes them of the text, are what they would be of the whole file; from is
// where it starts in the file. All of it at n ≤ 0.
func ReadLogTail(path string, n int, pick func(text string) []string) (text string, from int64, err error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", 0, err
	}
	size := info.Size()

	for window := tailWindow; n > 0 && window < size; window *= 4 {
		from := size - window
		data, err := io.ReadAll(io.NewSectionReader(f, from, window))
		if err != nil {
			return "", 0, err
		}
		// It starts inside a line, and maybe inside a character.
		cut := bytes.IndexByte(data, '\n') + 1
		if cut == 0 || int64(cut) >= tailGuard {
			continue
		}
		guard := bytes.LastIndexByte(data[:tailGuard], '\n') + 1
		if len(pick(string(data[cut:])))-len(pick(string(data[cut:guard]))) >= n {
			return string(data[cut:]), from + int64(cut), nil
		}
	}

	// A server still writing ends where it was measured, or not at all.
	data, err := io.ReadAll(io.NewSectionReader(f, 0, size))
	return string(data), 0, err
}
