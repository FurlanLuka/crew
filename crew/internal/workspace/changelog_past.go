package workspace

import (
	"path/filepath"
	"strconv"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/transcript"
)

// sessionDirs is where a workstream's sessions run and ran, under every name
// it had: the main one in its folder or its one repo, each task in its copy.
func sessionDirs(ref Ref, wt *Worktree) (map[string][]string, error) {
	res, err := Resolve(ref)
	if err != nil {
		return nil, err
	}
	dirs := map[string][]string{}
	if wt.Dir != "" {
		dirs[changelog.Main] = []string{wt.Dir}
	}
	for _, name := range append([]string{ref.Worktree}, wt.Was...) {
		as := Ref{Workspace: ref.Workspace, Worktree: name}
		dirs[changelog.Main] = append(dirs[changelog.Main], WorktreeDir(as))
		for _, p := range res.Projects {
			if !p.Direct {
				dirs[changelog.Main] = append(dirs[changelog.Main], WorktreePath(as, p.Name))
			}
		}
	}
	// Among several repos the session runs in the folder above them, never in
	// one that is the developer's own checkout.
	if !res.MultiProject() && len(res.Projects) == 1 && res.Projects[0].Direct {
		dirs[changelog.Main] = append(dirs[changelog.Main], res.Projects[0].Path)
	}
	tasks, err := task.Load(ref.Slug())
	if err != nil {
		return nil, err
	}
	for _, t := range tasks.Tasks {
		// A repo-less workstream's tasks work in its own folder, which cannot
		// say whose conversation is whose: they stay the main session's.
		copyOf := task.ScratchPath(t.ID)
		key := strconv.Itoa(t.N)
		dirs[key] = []string{copyOf}
		for _, p := range res.Projects {
			dirs[key] = append(dirs[key], filepath.Join(copyOf, p.Name))
		}
	}
	return dirs, nil
}

// pastOf is every conversation Claude Code still has of a workstream's
// sessions. One over before a workstream of the same name was removed is
// that one's.
func pastOf(ref Ref, wt *Worktree) ([]changelog.Past, error) {
	dirs, err := sessionDirs(ref, wt)
	if err != nil {
		return nil, err
	}
	removed := changelog.LastRemoved(ref.Slug())
	out := []changelog.Past{}
	seen := map[string]bool{}
	for session, list := range dirs {
		for _, dir := range list {
			for _, c := range transcript.Find(config.ClaudeConfigDir, dir) {
				if seen[c.ID] || c.To.Before(removed) {
					continue
				}
				seen[c.ID] = true
				out = append(out, changelog.Past{Conversation: c.ID, Session: session, Path: c.Path, From: c.From, To: c.To, Bytes: c.Bytes})
			}
		}
	}
	return out, nil
}

// EarlierConversations are those of a workstream the changelog does not
// have. ask has crew's server read them.
func EarlierConversations(ref Ref, since time.Time, ask bool) ([]changelog.Past, error) {
	now, wt, err := currentRef(ref)
	if err != nil {
		return nil, err
	}
	found, err := pastOf(now, wt)
	if err != nil {
		return nil, err
	}
	if !ask {
		f, items, err := Changelog(ref)
		if err != nil {
			return nil, err
		}
		return f.Unread(found, items, since), nil
	}
	var left []changelog.Past
	err = UpdateChangelog(ref, func(f *changelog.File, items map[int]changelog.Item) error {
		if left = f.Unread(found, items, since); len(left) == 0 {
			return nil
		}
		return f.Ask(left, time.Now())
	})
	return left, err
}

// StopEarlier has crew's server read no more of them: how many it leaves.
func StopEarlier(ref Ref) (int, error) {
	n := 0
	return n, UpdateChangelog(ref, func(f *changelog.File, _ map[int]changelog.Item) (err error) {
		n, err = f.StopReading()
		return err
	})
}
