package task

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/trash"
)

// A scratch copy is a git worktree of every repo of the workstream, taken
// from the main checkout's HEAD onto task/<id>, under one folder. Nothing
// else: no .env, no install, no ports — servers and installs belong to the
// main session, and a copy must be made in well under a second.

// RepoCheckout is one repo of the workstream: the main session's checkout
// the copy is taken from.
type RepoCheckout struct {
	Name     string
	Checkout string
}

// ScratchPath is the folder of task id's copy.
func ScratchPath(id string) string { return filepath.Join(config.ScratchDir(), id) }

// Branch is the branch every repo of task id's copy is on.
func Branch(id string) string { return "task/" + id }

// MakeScratch makes task id's copy, or finds it made: a repo already there
// is kept, so a rerun finishes what a crash left. A repo that fails takes
// back what this call made — none of the copy is left half there.
func MakeScratch(id string, repos []RepoCheckout) (Scratch, error) {
	dir := ScratchPath(id)
	sc := Scratch{Path: dir, Branch: Branch(id)}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return sc, err
	}
	type made struct {
		repo      RepoCheckout
		newBranch bool
	}
	var done []made
	undo := func() {
		for _, m := range done {
			path := filepath.Join(dir, m.repo.Name)
			exec.RunGitCommand(m.repo.Checkout, "worktree", "remove", "--force", path)
			if m.newBranch {
				exec.RunGitCommand(m.repo.Checkout, "branch", "-D", sc.Branch)
			}
		}
		if entries, _ := os.ReadDir(dir); len(entries) == 0 {
			os.Remove(dir)
		}
	}
	for _, r := range repos {
		sc.Repos = append(sc.Repos, r.Name)
		path := filepath.Join(dir, r.Name)
		if _, err := os.Stat(filepath.Join(path, ".git")); err == nil {
			continue
		}
		if _, err := os.Stat(r.Checkout); err != nil {
			undo()
			return sc, fmt.Errorf("%s: the main checkout is missing (%s) — crew setup first", r.Name, r.Checkout)
		}
		newBranch := !branchExists(r.Checkout, sc.Branch)
		// Hooks off: a repo's post-checkout hook must not fail or change crew's copy.
		args := []string{"-c", "core.hooksPath=/dev/null", "worktree", "add", "-q"}
		if newBranch {
			args = append(args, "-b", sc.Branch, path, "HEAD")
		} else {
			args = append(args, path, sc.Branch)
		}
		if _, err := exec.RunGitCommand(r.Checkout, args...); err != nil {
			undo()
			return sc, fmt.Errorf("%s: git worktree add failed: %w", r.Name, err)
		}
		done = append(done, made{r, newBranch})
		if !newBranch {
			continue
		}
		base, err := exec.RunGitCommand(r.Checkout, "rev-parse", "--verify", "--quiet", "refs/heads/"+sc.Branch)
		if err != nil {
			debug.Log("task", "%s: base of %s not read: %v", r.Name, sc.Branch, err)
			continue
		}
		if sc.Bases == nil {
			sc.Bases = map[string]string{}
		}
		sc.Bases[r.Name] = strings.TrimSpace(base)
	}
	return sc, nil
}

// DropScratch takes a copy away: the folder to the trash at once, then git
// told its worktrees are gone. The branches stay; closing the task decides
// them.
func DropScratch(path string, repos []RepoCheckout) error {
	if path == "" {
		return nil
	}
	if !config.Under(path, config.ScratchDir()) {
		return fmt.Errorf("refusing to remove %s: not a task's scratch copy", path)
	}
	if _, err := trash.Put(path); err != nil {
		return err
	}
	for _, r := range repos {
		exec.RunGitCommand(r.Checkout, "worktree", "prune")
	}
	trash.Sweep()
	return nil
}

// Merged reports whether deleting branch loses none of the task's work: it
// is gone, it is reachable from the main checkout's HEAD, or it still points
// at base — the commit it was made from, so it holds no work of its own
// however the main checkout has moved since (switched, rebased, reset). An
// empty base (a copy made before crew recorded one, or whose record write
// never landed) leaves only the HEAD check, which keeps rather than deletes.
func Merged(checkout, branch, base string) bool {
	if !branchExists(checkout, branch) {
		return true
	}
	ref := "refs/heads/" + branch
	if _, err := exec.RunGitCommand(checkout, "merge-base", "--is-ancestor", ref, "HEAD"); err == nil {
		return true
	}
	if base == "" {
		return false
	}
	tip, err := exec.RunGitCommand(checkout, "rev-parse", "--verify", "--quiet", ref)
	return err == nil && strings.TrimSpace(tip) == base
}

// DeleteBranch deletes a task branch; one already gone is fine. git refuses
// one checked out somewhere (the main checkout, for review), and says so.
func DeleteBranch(checkout, branch string) error {
	if !branchExists(checkout, branch) {
		return nil
	}
	_, err := exec.RunGitCommand(checkout, "branch", "-D", branch)
	return err
}

// BranchExists reports whether branch is in the repo of checkout.
func BranchExists(checkout, branch string) bool { return branchExists(checkout, branch) }

func branchExists(checkout, branch string) bool {
	_, err := exec.RunGitCommand(checkout, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch)
	return err == nil
}
