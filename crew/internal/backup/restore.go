package backup

import (
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
)

// FilePlan is what putting a backup's state back does to the files: every
// backed-up file written as it was, and the records a later version added
// removed — project files made since, schema.json, tasks and tools. Anything
// else made since (the server's notes, research, journal) is the developer's
// and stays; files a backup never keeps (checkouts, logs, media) are left
// alone too.
type FilePlan struct {
	Write  []string `json:"write"`
	Delete []string `json:"delete"`
}

// PlanFiles is the file half of a restore. Pure over the two lists of state
// files (slash-separated, under ~/.crew).
func PlanFiles(backedUp, current []string) FilePlan {
	kept := map[string]bool{}
	for _, f := range backedUp {
		kept[f] = true
	}
	plan := FilePlan{Write: append([]string{}, backedUp...), Delete: []string{}}
	for _, f := range current {
		if !kept[f] && removedOnRestore(f) {
			plan.Delete = append(plan.Delete, f)
		}
	}
	sort.Strings(plan.Write)
	sort.Strings(plan.Delete)
	return plan
}

// removedOnRestore reports whether a state file that did not exist at backup
// time is one of crew's own records, which a restore removes. Pure.
func removedOnRestore(rel string) bool {
	switch {
	case rel == "schema.json", rel == "tools.json":
		return true
	case strings.HasPrefix(rel, "tasks/"):
		return true
	case strings.HasPrefix(rel, "workspaces/") && strings.HasSuffix(rel, ".json") && strings.Count(rel, "/") == 1:
		return true
	}
	return false
}

// CurrentState lists the files a backup taken now would keep — the other
// side of PlanFiles.
func CurrentState() ([]string, error) {
	var files []string
	err := filepath.WalkDir(config.ConfigDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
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
		if !d.IsDir() && d.Type().IsRegular() {
			files = append(files, rel)
		}
		return nil
	})
	return files, err
}

// ApplyFiles carries out a file plan from backup id: writes first, then the
// deletes, so a failure midway never leaves a file missing that the backup
// had.
func ApplyFiles(id string, plan FilePlan) error {
	for _, rel := range plan.Write {
		dst := filepath.Join(config.ConfigDir, filepath.FromSlash(rel))
		if _, err := copyFile(StatePath(id, rel), dst+".restore"); err != nil {
			return err
		}
		if err := os.Rename(dst+".restore", dst); err != nil {
			return err
		}
	}
	for _, rel := range plan.Delete {
		if err := os.Remove(filepath.Join(config.ConfigDir, filepath.FromSlash(rel))); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	debug.Log("backup", "restored %s: %d written, %d removed", id, len(plan.Write), len(plan.Delete))
	return nil
}

// UnknownVersion is the version of a backup whose crew is not known: the
// 8.0 migration's, after an update that kept no copy of what it replaced.
const UnknownVersion = "pre-8.0"

// StateDir is the folder holding backup id's copy of ~/.crew.
func StateDir(id string) string { return filepath.Join(Dir(), id, "state") }

// Newest is the newest backup taken by version, "" when there is none.
func Newest(version string) (Manifest, bool) {
	list, err := List()
	if err != nil {
		return Manifest{}, false
	}
	for _, m := range list {
		if version == "" || m.Version == version {
			return m, true
		}
	}
	return Manifest{}, false
}
