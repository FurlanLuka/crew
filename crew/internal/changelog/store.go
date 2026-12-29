package changelog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/atomicfile"
	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
)

// A changelog is a folder: changelog.json holds the entries and is the one
// commit point; items-<gen>.jsonl holds what was recorded, only ever appended
// to. The json says how much of it counts, so a line left by a write that
// stopped halfway is cut off by the next one. Deleting an entry writes the
// items anew under the next generation.

const recordName = "changelog.json"

// Dir is where every workstream's changelog lives.
func Dir() string { return filepath.Join(config.ConfigDir, "changelog") }

// Folder is where one changelog is.
func Folder(key string) string { return filepath.Join(Dir(), key) }

func itemsPath(key string, gen int) string {
	return filepath.Join(Folder(key), fmt.Sprintf("items-%d.jsonl", gen))
}

// Exists reports whether key has a changelog.
func Exists(key string) bool {
	_, err := os.Stat(filepath.Join(Folder(key), recordName))
	return err == nil
}

// Load reads key's changelog; one that is not there yet is empty. ref is its
// workstream, "" for the one it was written under.
func Load(key, ref string) (*File, error) {
	data, err := os.ReadFile(filepath.Join(Folder(key), recordName))
	if errors.Is(err, os.ErrNotExist) {
		return newFile(ref), nil
	}
	if err != nil {
		return nil, err
	}
	f := newFile(ref)
	if err := json.Unmarshal(data, f); err != nil {
		return nil, fmt.Errorf("changelog %s: %w", filepath.Join(Folder(key), recordName), err)
	}
	if ref != "" {
		// What its workstream is called now, whatever the file was written under.
		f.Ref = ref
	}
	if f.Sessions == nil {
		f.Sessions = map[string]*Session{}
	}
	return f, nil
}

// Items reads what was recorded, by number.
func Items(key string, f *File) (map[int]Item, error) {
	out := map[int]Item{}
	data, err := os.ReadFile(itemsPath(key, f.ItemsGen))
	if errors.Is(err, os.ErrNotExist) && f.ItemsLen == 0 {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > f.ItemsLen {
		data = data[:f.ItemsLen]
	}
	for _, line := range bytes.Split(data, []byte("\n")) {
		var it Item
		if len(line) == 0 || json.Unmarshal(line, &it) != nil {
			continue
		}
		out[it.Seq] = it
	}
	return out, nil
}

// Lock holds key's changelog until the release is called.
func Lock(key string) (func(), error) {
	if err := os.MkdirAll(Dir(), 0o700); err != nil {
		return nil, err
	}
	return atomicfile.Lock(filepath.Join(Dir(), key+".lock"))
}

// UpdateLocked reads key's changelog, changes it and writes it back, under a
// Lock the caller holds. An error from change leaves the files as they were.
func UpdateLocked(key, ref string, change func(*File) error) error {
	f, err := Load(key, ref)
	if err != nil {
		return err
	}
	if err := change(f); err != nil {
		return err
	}
	return save(key, f)
}

func save(key string, f *File) error {
	if err := os.MkdirAll(Folder(key), 0o700); err != nil {
		return err
	}
	if len(f.added) > 0 {
		size, err := appendItems(itemsPath(key, f.ItemsGen), f.ItemsLen, f.added)
		if err != nil {
			return err
		}
		f.ItemsLen, f.added = size, nil
	}
	data, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if err := atomicfile.Write(filepath.Join(Folder(key), recordName), data, 0o600); err != nil {
		return err
	}
	clearLeftovers(key, f.ItemsGen)
	return nil
}

// clearLeftovers deletes what the record no longer names: items of an earlier
// generation hold deleted words, and a write that was cut short leaves a copy.
func clearLeftovers(key string, gen int) {
	entries, err := os.ReadDir(Folder(key))
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.Name() == recordName || e.Name() == filepath.Base(itemsPath(key, gen)) {
			continue
		}
		if err := os.Remove(filepath.Join(Folder(key), e.Name())); err != nil {
			debug.Log("changelog", "%s: a leftover file was not removed: %v", key, err)
		}
	}
}

// appendItems writes items after the first size bytes, dropping whatever an
// unfinished write left past them, and returns the new size.
func appendItems(path string, size int64, items []Item) (int64, error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	if err := file.Truncate(size); err != nil {
		return 0, err
	}
	data, err := encodeItems(items)
	if err != nil {
		return 0, err
	}
	if _, err := file.WriteAt(data, size); err != nil {
		return 0, err
	}
	// On disk before the record that counts them.
	if err := file.Sync(); err != nil {
		return 0, err
	}
	return size + int64(len(data)), file.Close()
}

func encodeItems(items []Item) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, it := range items {
		if err := enc.Encode(it); err != nil {
			return nil, err
		}
	}
	return b.Bytes(), nil
}

// DropEntryLocked deletes entry n and its words from disk, under a Lock the
// caller holds. It cannot be undone, and neither can what came before it:
// the undo could hold the same words.
func DropEntryLocked(key, ref string, n int) (*Entry, error) {
	f, err := Load(key, ref)
	if err != nil {
		return nil, err
	}
	gone := f.Entry(n)
	if gone == nil {
		return nil, noEntry(n)
	}
	items, err := Items(key, f)
	if err != nil {
		return nil, err
	}
	f.drop(n)
	var kept []Item
	for _, it := range items {
		if !contains(gone.Items, it.Seq) {
			kept = append(kept, it)
		}
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].Seq < kept[j].Seq })
	data, err := encodeItems(kept)
	if err != nil {
		return nil, err
	}
	f.ItemsGen++
	f.ItemsLen = int64(len(data))
	if err := atomicfile.Write(itemsPath(key, f.ItemsGen), data, 0o600); err != nil {
		return nil, err
	}
	if err := save(key, f); err != nil {
		return nil, err
	}
	return gone, nil
}

// Move carries a changelog to its workstream's new key, under both keys'
// locks. One already at the new key is never merged with or replaced.
func Move(from, to string) error {
	if !Exists(from) {
		return nil
	}
	if _, err := os.Stat(Folder(to)); err == nil {
		return fmt.Errorf("a changelog is already at %s", Folder(to))
	}
	return os.Rename(Folder(from), Folder(to))
}

// Archive keeps the changelog of a workstream that is being removed, under a
// key of its own: a workstream made again with that name starts afresh, and
// what was done in this one is still found.
func Archive(slug dev.Slug, now time.Time) error {
	key := string(slug)
	if !Exists(key) {
		return nil
	}
	release, err := Lock(key)
	if err != nil {
		return err
	}
	defer release()
	// Another command may have archived it while this one waited.
	if !Exists(key) {
		return nil
	}
	f, err := Load(key, "")
	if err != nil {
		return err
	}
	f.archive(now)
	if err := save(key, f); err != nil {
		return err
	}
	archived := key + archiveMark + now.UTC().Format(archiveTime)
	debug.Log("changelog", "%s archived as %s", key, archived)
	return Move(key, archived)
}

const (
	archiveMark = "~"
	archiveTime = "20060102T150405Z"
)

var archivedKey = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*~[0-9]{8}T[0-9]{6}Z$`)

// IsArchived reports whether key names a removed workstream's changelog. It
// is also what keeps a key off the command line inside Dir. Pure.
func IsArchived(key string) bool { return archivedKey.MatchString(key) }

// LastRemoved is when a workstream of this name was last removed, its
// changelog kept; zero when none was.
func LastRemoved(slug dev.Slug) time.Time {
	var last time.Time
	for _, key := range Keys() {
		name, at, isArchived := strings.Cut(key, archiveMark)
		if !isArchived || name != string(slug) {
			continue
		}
		if t, err := time.Parse(archiveTime, at); err == nil && t.After(last) {
			last = t
		}
	}
	return last
}

// RemoveAll deletes a whole changelog.
func RemoveAll(key string) error {
	release, err := Lock(key)
	if err != nil {
		return err
	}
	defer release()
	return os.RemoveAll(Folder(key))
}

// Keys is every changelog there is, removed workstreams' too.
func Keys() []string {
	entries, _ := os.ReadDir(Dir())
	out := []string{}
	for _, e := range entries {
		if e.IsDir() && Exists(e.Name()) {
			out = append(out, e.Name())
		}
	}
	return out
}

// archive settles a changelog nothing will be added to. Pure.
func (f *File) archive(now time.Time) {
	at := now.UTC()
	f.Removed = &at
	f.Sessions = map[string]*Session{}
	f.Undo, f.Backfill, f.PastRead, f.Recorded = nil, nil, nil, nil
	for _, e := range f.Entries {
		if e.State == Open {
			e.State = Left
		}
		e.Closing, e.Restate, e.Fresh = false, false, []int{}
	}
}

func noEntry(n int) error { return fmt.Errorf("no entry %d in this changelog", n) }

// Paused is why the write-ups are waiting, for the page to say: "" when they
// are not. One file for the machine: the login and its limit are its own.
type Paused struct {
	Reason string    `json:"reason"`
	At     time.Time `json:"at"`
}

// PausedReasons are what crew's server can say of its own writing.
var PausedReasons = []string{"limit", "login", "error"}

func pausedPath() string { return filepath.Join(Dir(), "paused.json") }

// SetPaused records why, or with "" that writing goes on.
func SetPaused(reason string, now time.Time) error {
	if reason == "" {
		err := os.Remove(pausedPath())
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if err := os.MkdirAll(Dir(), 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(Paused{Reason: reason, At: now.UTC()})
	if err != nil {
		return err
	}
	return atomicfile.Write(pausedPath(), data, 0o600)
}

// ReadPaused is why the write-ups are waiting, or "".
func ReadPaused() string {
	data, err := os.ReadFile(pausedPath())
	if err != nil {
		return ""
	}
	var p Paused
	if json.Unmarshal(data, &p) != nil {
		return ""
	}
	return strings.TrimSpace(p.Reason)
}
