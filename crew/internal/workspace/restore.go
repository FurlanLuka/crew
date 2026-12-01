package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/trash"
)

// Checkout is one repo's checkout in one workstream.
type Checkout struct {
	Ref  Ref    `json:"-"`
	Repo string `json:"repo"`
	Path string `json:"path"`
}

// MarshalJSON names the workstream the way the user writes it.
func (c Checkout) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Ref  string `json:"ref"`
		Repo string `json:"repo"`
		Path string `json:"path"`
	}{c.Ref.String(), c.Repo, c.Path})
}

// projectFilesIn reads every project file in dir the way Load does, old
// shapes upgraded in memory.
func projectFilesIn(dir string) []Workspace {
	var out []Workspace
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		var ws Workspace
		if json.Unmarshal(data, &ws) != nil {
			continue
		}
		upgradeMembers(&ws)
		out = append(out, ws)
	}
	return out
}

// FlatIn names the pre-2.0 flat workspaces among the project files in a
// backup's copy of ~/.crew. A restore refuses them: the migration moved their
// checkouts to the nested layout, and putting the flat records back would
// point them at folders that are gone.
func FlatIn(stateDir string) []string {
	var flat []string
	for _, ws := range projectFilesIn(filepath.Join(stateDir, "workspaces")) {
		if len(ws.Worktrees) == 0 && len(ws.LegacyProjects) > 0 {
			flat = append(flat, ws.Name)
		}
	}
	sort.Strings(flat)
	return flat
}

// checkoutsOf is every worktree-mode checkout the project files in dir
// record — direct repos have none of their own.
func checkoutsOf(dir string) map[string]Checkout {
	out := map[string]Checkout{}
	for _, ws := range projectFilesIn(dir) {
		ws := ws
		for _, ref := range Refs(&ws) {
			for _, wp := range ws.membersOf(ref.Worktree) {
				if IsDirect(wp) {
					continue
				}
				c := Checkout{Ref: ref, Repo: wp.Name, Path: WorktreePath(ref, wp.Name)}
				out[c.Ref.String()+"\x00"+c.Repo] = c
			}
		}
	}
	return out
}

// CheckoutsMadeSince is every checkout the current records have that the
// backed-up records in stateDir (a backup's copy of ~/.crew) do not: what
// was made after the backup, per workstream and repo, so a repo added to a
// workstream that existed then counts too. Sorted by ref, then repo.
func CheckoutsMadeSince(stateDir string) []Checkout {
	then := checkoutsOf(filepath.Join(stateDir, "workspaces"))
	var made []Checkout
	for key, c := range checkoutsOf(config.WorkspacesDir) {
		if _, ok := then[key]; !ok {
			made = append(made, c)
		}
	}
	sort.Slice(made, func(i, j int) bool {
		if made[i].Ref.String() != made[j].Ref.String() {
			return made[i].Ref.String() < made[j].Ref.String()
		}
		return made[i].Repo < made[j].Repo
	})
	return made
}

// WorkstreamsMadeSince is every workstream the current records have and the
// backed-up ones do not — their dev sessions and folders go too. Folder
// workstreams are left out: a chat migrated into one is still in the backup's
// chats.json, and its folder is the developer's, never crew's to remove.
func WorkstreamsMadeSince(stateDir string) []Ref {
	refsOf := func(dir string) map[string]Ref {
		out := map[string]Ref{}
		for _, ws := range projectFilesIn(dir) {
			for _, wt := range ws.Worktrees {
				if wt.Dir != "" {
					continue
				}
				ref := Ref{Workspace: ws.Name, Worktree: wt.Name}
				out[ref.String()] = ref
			}
		}
		return out
	}
	then := refsOf(filepath.Join(stateDir, "workspaces"))
	var made []Ref
	for key, ref := range refsOf(config.WorkspacesDir) {
		if _, ok := then[key]; !ok {
			made = append(made, ref)
		}
	}
	sort.Slice(made, func(i, j int) bool { return made[i].String() < made[j].String() })
	return made
}

// TrashMadeSince takes away what CheckoutsMadeSince and WorkstreamsMadeSince
// found: each checkout to the trash with its git worktree pruned and its
// crew/ branch deleted (cleanupWorktree), then each new workstream's dev
// session, logs and folder. Run while the current records still say where
// everything is — before the backed-up records are put back.
func TrashMadeSince(checkouts []Checkout, workstreams []Ref) {
	for _, c := range checkouts {
		debug.Log("trash", "restore: %s %s", c.Ref, c.Repo)
		cleanupWorktree(c.Ref, WorkspaceProject{Name: c.Repo})
	}
	for _, ref := range workstreams {
		removeWorktreeArtifacts(ref)
		if dirExists(WorktreeDir(ref)) {
			if _, err := trash.Put(WorktreeDir(ref)); err != nil {
				debug.Log("trash", "%s: %v", WorktreeDir(ref), err)
			}
		}
	}
	trashScratch()
	trash.Sweep()
}

// trashScratch takes every task's scratch copy away — no version before 8.0
// knows them — and has git forget them in every pool repo.
func trashScratch() {
	entries, _ := os.ReadDir(config.ScratchDir())
	for _, e := range entries {
		if _, err := trash.Put(filepath.Join(config.ScratchDir(), e.Name())); err != nil {
			debug.Log("trash", "restore: scratch %s: %v", e.Name(), err)
		}
	}
	if len(entries) == 0 {
		return
	}
	if pool, err := project.List(); err == nil {
		for _, p := range pool {
			exec.PruneWorktrees(p.Path)
		}
	}
}

// ScratchCopies counts the task scratch copies a restore takes away.
func ScratchCopies() int {
	entries, _ := os.ReadDir(config.ScratchDir())
	return len(entries)
}
