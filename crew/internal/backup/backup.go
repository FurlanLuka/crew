// Package backup copies crew's own state aside before something that could
// leave it unreadable — the 8.0 migration first — and lists what was kept.
// It copies records, never checkouts: repos, worktrees, logs and media stay
// where they are, so a backup is small and quick. Restoring is crew restore.
package backup

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
)

// Manifest is a backup's record of itself, written last: a folder without
// one is a backup that did not finish.
type Manifest struct {
	ID       string    `json:"id"`
	Version  string    `json:"version"`
	At       time.Time `json:"at"`
	Files    []string  `json:"files"`
	Binaries []string  `json:"binaries"`
	Bytes    int64     `json:"bytes"`
}

const manifestName = "manifest.json"

// Dir is where backups live.
func Dir() string { return filepath.Join(config.ConfigDir, "backups") }

// skippedDirs are folders under ~/.crew that are not state: checkouts and
// clones (huge, and kept in git), the trash, build outputs, logs and media.
// A changelog is history: put back from a copy it would lose what was done
// since, and one the developer deleted would live on in here.
var skippedDirs = map[string]bool{
	"projects": true, "trash": true, "bin": true, "backups": true,
	"dev-push": true, "dev-push-staged": true, "changelog": true,
}

// skippedNames are folders skipped wherever they appear.
var skippedNames = map[string]bool{"logs": true, "media": true, "attachments": true, "secrets": true}

// Keeps reports whether the file or folder at rel (slash-separated, under
// ~/.crew) belongs in a backup. Pure.
func Keeps(rel string, isDir bool) bool {
	parts := strings.Split(rel, "/")
	if skippedDirs[parts[0]] {
		return false
	}
	for _, p := range parts {
		if skippedNames[p] {
			return false
		}
	}
	// workspaces/<project>.json is state; workspaces/<project>/ is checkouts.
	if parts[0] == "workspaces" && len(parts) > 1 && (isDir || len(parts) > 2) {
		return false
	}
	if parts[0] == "tasks" && len(parts) > 1 && parts[1] == "scratch" {
		return false
	}
	if isDir {
		return true
	}
	name := parts[len(parts)-1]
	return !strings.HasSuffix(name, ".lock") && !strings.HasSuffix(name, ".log") && !strings.HasSuffix(name, ".tmp") && !atomicTemp(name)
}

// atomicTemp is a half-written record: crew's atomic writes stage
// ".<name>.json.<random>" beside the file and rename it over — one caught
// mid-write is neither state nor still there a moment later.
func atomicTemp(name string) bool {
	return strings.HasPrefix(name, ".") && strings.Contains(name, ".json.")
}

// Take copies crew's state and the running binaries into a new backup and
// returns its manifest. binaries are the files to keep beside the state —
// crew's own executable and the server's — so a restore needs no download.
func Take(version string, binaries []string) (Manifest, error) {
	now := time.Now().UTC()
	id, err := claimID(now.Format("20060102-150405") + "-" + safe(version))
	if err != nil {
		return Manifest{}, err
	}
	m := Manifest{ID: id, Version: version, At: now, Files: []string{}, Binaries: []string{}}
	dest := filepath.Join(Dir(), m.ID)
	if err := os.MkdirAll(filepath.Join(dest, "state"), 0o700); err != nil {
		os.RemoveAll(dest)
		return Manifest{}, err
	}
	err = filepath.WalkDir(config.ConfigDir, func(path string, d fs.DirEntry, err error) error {
		// The server and the runners keep writing while a backup walks: a file
		// renamed or removed since it was listed is not state any more.
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(config.ConfigDir, path)
		if rel == "." {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if !Keeps(rel, d.IsDir()) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() || !d.Type().IsRegular() {
			return nil // sockets, links and pipes are not state
		}
		n, err := copyFile(path, filepath.Join(dest, "state", filepath.FromSlash(rel)))
		if errors.Is(err, fs.ErrNotExist) {
			os.Remove(filepath.Join(dest, "state", filepath.FromSlash(rel)))
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s: %w", rel, err)
		}
		m.Files = append(m.Files, rel)
		m.Bytes += n
		return nil
	})
	if err != nil {
		os.RemoveAll(dest)
		return Manifest{}, err
	}
	for _, bin := range binaries {
		if _, err := os.Stat(bin); err != nil {
			continue
		}
		name := filepath.Base(bin)
		n, err := copyFile(bin, filepath.Join(dest, "bin", name))
		if err != nil {
			os.RemoveAll(dest)
			return Manifest{}, fmt.Errorf("%s: %w", bin, err)
		}
		os.Chmod(filepath.Join(dest, "bin", name), 0o755)
		m.Binaries = append(m.Binaries, name)
		m.Bytes += n
	}
	sort.Strings(m.Files)
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return Manifest{}, err
	}
	if err := os.WriteFile(filepath.Join(dest, manifestName), data, 0o600); err != nil {
		os.RemoveAll(dest)
		return Manifest{}, err
	}
	debug.Log("backup", "took %s: %d files, %d binaries, %d bytes", m.ID, len(m.Files), len(m.Binaries), m.Bytes)
	return m, nil
}

// claimID makes the backup's folder under the first free id: base, then
// base-2, base-3… Two backups in one second must not share a folder — a
// failed second one would remove the first. os.Mkdir is the claim, so two
// processes never both take one.
func claimID(base string) (string, error) {
	if err := os.MkdirAll(Dir(), 0o700); err != nil {
		return "", err
	}
	for i := 1; i <= maxSameSecond; i++ {
		id := base
		if i > 1 {
			id = fmt.Sprintf("%s-%d", base, i)
		}
		err := os.Mkdir(filepath.Join(Dir(), id), 0o700)
		if err == nil {
			return id, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return "", err
		}
	}
	return "", fmt.Errorf("no free backup id for %s under %s", base, Dir())
}

// maxSameSecond is how many backups one second may hold: base, base-2 …
// base-100.
const maxSameSecond = 100

// List is every finished backup, newest first.
func List() ([]Manifest, error) {
	entries, err := os.ReadDir(Dir())
	if os.IsNotExist(err) {
		return []Manifest{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []Manifest{}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		m, err := Read(e.Name())
		if err != nil {
			continue
		}
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.After(out[j].At) })
	return out, nil
}

// Read is one backup's manifest by id.
func Read(id string) (Manifest, error) {
	if id == "" || strings.ContainsAny(id, `/\`) || id == "." || id == ".." {
		return Manifest{}, fmt.Errorf("no backup %q", id)
	}
	data, err := os.ReadFile(filepath.Join(Dir(), id, manifestName))
	if err != nil {
		return Manifest{}, fmt.Errorf("no backup %q (crew ls backups)", id)
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return Manifest{}, fmt.Errorf("backup %s: %w", id, err)
	}
	// An older crew wrote null for a backup with none.
	if m.Files == nil {
		m.Files = []string{}
	}
	if m.Binaries == nil {
		m.Binaries = []string{}
	}
	return m, nil
}

// StatePath is where a backed-up file sits inside backup id.
func StatePath(id, rel string) string {
	return filepath.Join(Dir(), id, "state", filepath.FromSlash(rel))
}

// BinaryPath is where a backed-up binary sits inside backup id.
func BinaryPath(id, name string) string { return filepath.Join(Dir(), id, "bin", name) }

func copyFile(src, dst string) (int64, error) {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return 0, err
	}
	in, err := os.Open(src)
	if err != nil {
		return 0, err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return 0, err
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm()|0o600)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(out, in)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	return n, err
}

func safe(v string) string {
	if v == "" {
		return "unknown"
	}
	return strings.Map(func(r rune) rune {
		if r == '/' || r == '\\' || r == ' ' {
			return '-'
		}
		return r
	}, v)
}
