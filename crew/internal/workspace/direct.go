package workspace

import (
	"fmt"
	"os"

	"github.com/FurlanLuka/crew/crew/internal/exec"
)

// directOwners maps each repo some workstream holds in direct mode to that
// workstream's ref — one sweep of the project files. A direct repo is its
// one canonical checkout, so only one workstream anywhere may hold it.
func directOwners() map[string]string {
	owners := map[string]string{}
	names, err := List()
	if err != nil {
		return owners
	}
	for _, name := range names {
		ws, err := Load(name)
		if err != nil {
			continue
		}
		for _, ref := range Refs(ws) {
			for _, wp := range ws.membersOf(ref.Worktree) {
				if IsDirect(wp) {
					owners[wp.Name] = ref.String()
				}
			}
		}
	}
	return owners
}

// assertNoOtherDirect returns an error if any workstream other than ref
// already holds projName in direct mode. Two workstreams sharing one
// canonical checkout would clobber each other's branch state.
func assertNoOtherDirect(projName string, ref Ref) error {
	return directRefusalOwner(projName, ref.String(), directOwners())
}

func directRefusalOwner(projName, ownerRef string, owners map[string]string) error {
	if owner, ok := owners[projName]; ok && owner != ownerRef {
		return fmt.Errorf("repo '%s' is already used directly by %s — only one workstream at a time can use a repo directly", projName, owner)
	}
	return nil
}

// directRefusal is why a repo could not join the workstream ownerRef in
// direct mode — "" when it can: another workstream holds it directly, or the
// path is not a git repo with commits. Read by validateSpecs. Pure.
func directRefusal(projName, ownerRef string, owners map[string]string, repoErr error) string {
	if err := directRefusalOwner(projName, ownerRef, owners); err != nil {
		return err.Error()
	}
	if repoErr != nil {
		return fmt.Sprintf("repo '%s' cannot be used in direct mode: %v", projName, repoErr)
	}
	return ""
}

// AssertDirectProjectsAvailable runs the direct-mode collision check across
// every direct-mode project in res. Call this before starting dev servers,
// launching editors, or doing any other work that assumes the canonical repo
// is bound to ws and not somewhere else.
func AssertDirectProjectsAvailable(res *Resolved) error {
	for _, p := range res.Projects {
		if !p.Direct {
			continue
		}
		if err := assertNoOtherDirect(p.Name, res.Ref); err != nil {
			return err
		}
	}
	return nil
}

// assertGitRepo verifies that path is a git repository with a HEAD ref. Used
// when adding a project in direct mode — the agent prompt and dev workflows
// assume a real repo there.
func assertGitRepo(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("path %s: %w", path, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("path %s is not a directory", path)
	}
	if _, err := exec.RunGitCommand(path, "rev-parse", "--git-dir"); err != nil {
		return fmt.Errorf("path %s is not a git repository", path)
	}
	if _, err := exec.RunGitCommand(path, "rev-parse", "HEAD"); err != nil {
		return fmt.Errorf("repository at %s has no commits (HEAD is unborn)", path)
	}
	return nil
}
