package release

import (
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
)

// An update replaces crew and the server, and the version it replaces is the
// one a restore would want back. So before an update installs anything, the
// binaries it is about to replace are kept here, one folder per version —
// a backup taken later (the 8.0 migration's) picks them up.

// keepPrevious is how many replaced versions are kept.
const keepPrevious = 3

// PreviousDir is where replaced binaries are kept.
func PreviousDir() string { return filepath.Join(config.ConfigDir, "bin", "previous") }

// Previous is one kept version.
type Previous struct {
	Version string
	Crew    string
	Voice   string
}

// StashPrevious keeps the crew and the server binaries of version before an
// update replaces them. A version already kept is left as it is. Errors are
// logged, never returned: an update must not fail for want of a spare copy.
func StashPrevious(version, crewPath, voicePath string) {
	if version == "" {
		return
	}
	dir := filepath.Join(PreviousDir(), version)
	if _, err := os.Stat(dir); err == nil {
		return
	}
	// Copied into a staging folder renamed into place whole, so a failed copy
	// never leaves a version that looks kept and holds half a binary.
	staging := dir + ".tmp"
	os.RemoveAll(staging)
	if err := os.MkdirAll(staging, 0o755); err != nil {
		debug.Log("release", "previous %s not kept: %v", version, err)
		return
	}
	for src, name := range map[string]string{crewPath: "crew", voicePath: "voiceos"} {
		if src == "" {
			continue
		}
		if _, err := os.Stat(src); os.IsNotExist(err) {
			continue
		}
		if err := copyExecutable(src, filepath.Join(staging, name)); err != nil {
			debug.Log("release", "previous %s/%s not kept: %v", version, name, err)
			os.RemoveAll(staging)
			return
		}
	}
	if err := os.Rename(staging, dir); err != nil {
		debug.Log("release", "previous %s not kept: %v", version, err)
		os.RemoveAll(staging)
		return
	}
	debug.Log("release", "kept previous %s", version)
	prunePrevious()
}

// ListPrevious is every kept version, newest first.
func ListPrevious() []Previous {
	entries, err := os.ReadDir(PreviousDir())
	if err != nil {
		return nil
	}
	type kept struct {
		p     Previous
		mtime int64
	}
	var all []kept
	for _, e := range entries {
		if !e.IsDir() || strings.HasSuffix(e.Name(), ".tmp") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		dir := filepath.Join(PreviousDir(), e.Name())
		p := Previous{Version: e.Name()}
		if _, err := os.Stat(filepath.Join(dir, "crew")); err == nil {
			p.Crew = filepath.Join(dir, "crew")
		}
		if _, err := os.Stat(filepath.Join(dir, "voiceos")); err == nil {
			p.Voice = filepath.Join(dir, "voiceos")
		}
		all = append(all, kept{p, info.ModTime().UnixNano()})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].mtime > all[j].mtime })
	out := make([]Previous, len(all))
	for i, k := range all {
		out[i] = k.p
	}
	return out
}

// NewestBefore is the newest kept version whose major is below major — the
// version an 8.0 migration replaced. ok is false when none was kept.
func NewestBefore(major int) (Previous, bool) {
	for _, p := range ListPrevious() {
		if m, err := strconv.Atoi(strings.SplitN(p.Version, ".", 2)[0]); err == nil && m < major {
			return p, true
		}
	}
	return Previous{}, false
}

func prunePrevious() {
	all := ListPrevious()
	for i := keepPrevious; i < len(all); i++ {
		os.RemoveAll(filepath.Join(PreviousDir(), all[i].Version))
	}
}

func copyExecutable(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	return err
}

// IsReleaseVersion reports whether v names a GitHub release (7.0.6), as
// opposed to a dev build or an unknown version. Pure.
func IsReleaseVersion(v string) bool {
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return false
	}
	for _, p := range parts {
		if _, err := strconv.Atoi(p); err != nil {
			return false
		}
	}
	return true
}
