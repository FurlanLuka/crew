package workspace

import (
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/changelog"
	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/transcript"
)

// sessionDir is a folder one of a workstream's sessions runs or ran in. A
// conversation over before since was another workstream's, removed since.
type sessionDir struct {
	session string
	path    string
	since   time.Time
}

// sessionDirs is where a workstream's sessions run and ran, under every name
// it had: the main one in its folder or its one repo, each task in its copy.
func sessionDirs(ref Ref, wt *Worktree) ([]sessionDir, error) {
	res, err := Resolve(ref)
	if err != nil {
		return nil, err
	}
	var dirs []sessionDir
	names := append(append([]string{}, wt.Was...), ref.Worktree)
	for _, name := range names {
		as := Ref{Workspace: ref.Workspace, Worktree: name}
		since := later(later(changelog.LastRemoved(as.Slug()), wt.Created), wt.Named[name])
		dirs = append(dirs, sessionDir{changelog.Main, WorktreeDir(as), since})
		for _, p := range res.Projects {
			if !p.Direct {
				dirs = append(dirs, sessionDir{changelog.Main, WorktreePath(as, p.Name), since})
			}
		}
	}
	// A folder of the developer's own does not move with the name: an earlier
	// workstream on it had the name this one was made under.
	first := changelog.LastRemoved(Ref{Workspace: ref.Workspace, Worktree: names[0]}.Slug())
	if wt.Dir != "" {
		dirs = append(dirs, sessionDir{changelog.Main, wt.Dir, first})
	}
	// Among several repos the session runs in the folder above them, never in
	// one that is the developer's own checkout.
	if !res.MultiProject() && len(res.Projects) == 1 && res.Projects[0].Direct {
		dirs = append(dirs, sessionDir{changelog.Main, res.Projects[0].Path, first})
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
		dirs = append(dirs, sessionDir{session: key, path: copyOf})
		for _, p := range res.Projects {
			dirs = append(dirs, sessionDir{session: key, path: filepath.Join(copyOf, p.Name)})
		}
	}
	return dirs, nil
}

// later is the later of at and a moment on record; one not on record is none.
func later(at time.Time, recorded string) time.Time {
	if t, err := time.Parse(time.RFC3339, recorded); err == nil && t.After(at) {
		return t
	}
	return at
}

// pastOf is every conversation Claude Code still has of a workstream's
// sessions.
func pastOf(ref Ref) ([]changelog.Past, error) {
	now, wt, err := currentRef(ref)
	if err != nil {
		return nil, err
	}
	dirs, err := sessionDirs(now, wt)
	if err != nil {
		return nil, err
	}
	out := []changelog.Past{}
	seen := map[string]bool{}
	for _, dir := range dirs {
		for _, c := range transcript.Find(config.ClaudeConfigDir, dir.path) {
			if seen[c.ID] || c.To.Before(dir.since) {
				continue
			}
			seen[c.ID] = true
			out = append(out, changelog.Past{Conversation: c.ID, Session: dir.session, Path: c.Path, From: c.From, To: c.To, Bytes: c.Bytes})
		}
	}
	return out, nil
}

// EarlierConversations are those of a workstream the changelog does not have.
func EarlierConversations(ref Ref, since time.Time) ([]changelog.Past, error) {
	found, err := pastOf(ref)
	if err != nil {
		return nil, err
	}
	f, _, err := Changelog(ref)
	if err != nil {
		return nil, err
	}
	return f.Unread(found, since), nil
}

// UnreadableEarlier is how many of a workstream's conversations no request
// could read and another could still try: Claude Code deletes old ones, and a
// repo that left took its own along.
func UnreadableEarlier(f *changelog.File) int {
	if len(f.PastFailed) == 0 {
		return 0
	}
	ref, err := ParseRef(f.Ref)
	if err != nil {
		return 0
	}
	found, err := pastOf(ref)
	if err != nil {
		return 0
	}
	n := 0
	for _, p := range f.Unread(found, time.Time{}) {
		if slices.ContainsFunc(f.PastFailed, func(failed changelog.Past) bool { return failed.Conversation == p.Conversation }) {
			n++
		}
	}
	return n
}

// AskEarlier has crew's server read them, and says which.
func AskEarlier(ref Ref, since time.Time) ([]changelog.Past, error) {
	found, err := pastOf(ref)
	if err != nil {
		return nil, err
	}
	var left []changelog.Past
	err = UpdateChangelog(ref, func(f *changelog.File, _ map[int]changelog.Item) error {
		if left = f.Unread(found, since); len(left) == 0 {
			return nil
		}
		return f.Ask(left, time.Now())
	})
	return left, err
}

// StopEarlier has crew's server read no more of them: how many it leaves.
func StopEarlier(ref Ref) (int, error) {
	n := 0
	err := UpdateChangelog(ref, func(f *changelog.File, _ map[int]changelog.Item) (err error) {
		n, err = f.StopReading()
		return err
	})
	return n, err
}
