// Package transcript finds the conversations Claude Code kept of a folder:
// one file each, ~/.claude/projects/<the folder's path>/<id>.jsonl. It reads
// only where and when a conversation began; what was said in it is for crew's
// server, which knows the format.
package transcript

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Conversation is one of a folder's conversations.
type Conversation struct {
	ID    string
	Path  string
	From  time.Time
	To    time.Time
	Bytes int64
}

// maxFolderName: Claude Code cuts a longer one there and adds a hash.
const maxFolderName = 200

var notInFolderName = regexp.MustCompile(`[^A-Za-z0-9]`)

// Find is every conversation begun in dir, kept under Claude's configDir.
// One Claude Code has no words of the developer in is none.
func Find(configDir, dir string) []Conversation {
	var out []Conversation
	seen := map[string]bool{}
	for _, path := range spellings(dir) {
		for _, folder := range folders(filepath.Join(configDir, "projects"), path) {
			if seen[folder] {
				continue
			}
			seen[folder] = true
			files, _ := filepath.Glob(filepath.Join(folder, "*.jsonl"))
			for _, file := range files {
				if c, ok := read(file, dir); ok {
					out = append(out, c)
				}
			}
		}
	}
	return out
}

// spellings are dir as it is written and as the disk has it: Claude Code
// names the folder after the second (/tmp is /private/tmp on a Mac).
func spellings(dir string) []string {
	real, err := filepath.EvalSymlinks(dir)
	if err != nil || real == dir {
		return []string{dir}
	}
	return []string{dir, real}
}

func folders(projects, dir string) []string {
	name := notInFolderName.ReplaceAllString(dir, "-")
	if len(name) <= maxFolderName {
		return []string{filepath.Join(projects, name)}
	}
	found, _ := filepath.Glob(filepath.Join(projects, name[:maxFolderName]+"-*"))
	return found
}

// line is what tells where and when a message was sent.
type line struct {
	Type      string          `json:"type"`
	Cwd       string          `json:"cwd"`
	Timestamp time.Time       `json:"timestamp"`
	IsMeta    bool            `json:"isMeta"`
	Forked    json.RawMessage `json:"forkedFrom"`
}

// read looks for the first words of a conversation: what a fork copied from
// another is that one's. Two folders can have one name, so the message says
// which it was sent in.
func read(path, dir string) (Conversation, bool) {
	c := Conversation{ID: strings.TrimSuffix(filepath.Base(path), ".jsonl"), Path: path}
	info, err := os.Stat(path)
	// agent-*: a helper's own
	if err != nil || !info.Mode().IsRegular() || strings.HasPrefix(c.ID, "agent-") {
		return c, false
	}
	c.To, c.Bytes = info.ModTime().UTC(), info.Size()
	file, err := os.Open(path)
	if err != nil {
		return c, false
	}
	defer file.Close()
	r := bufio.NewReaderSize(file, 1<<16)
	for {
		data, err := r.ReadBytes('\n')
		if bytes.Contains(data, []byte(`"type":"user"`)) {
			var l line
			if json.Unmarshal(data, &l) == nil && l.Type == "user" && !l.IsMeta && l.Forked == nil {
				c.From = l.Timestamp.UTC()
				return c, isIn(l.Cwd, dir) && !c.From.IsZero()
			}
		}
		if err != nil {
			return c, false
		}
	}
}

func isIn(cwd, dir string) bool {
	for _, d := range spellings(dir) {
		if cwd == d {
			return true
		}
	}
	return false
}
