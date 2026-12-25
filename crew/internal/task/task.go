// Package task keeps a workstream's tasks: notes or agents that work beside
// its main session in throwaway scratch copies and hand their results back.
// One file per workstream, ~/.crew/tasks/<slug>.json. The package is data,
// rules and the git of a scratch copy; what needs the workstream's repos is
// passed in by workspace, which imports this package and never the reverse.
package task

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/dev"
)

// Status is where a task stands, in the developer's words.
type Status string

const (
	NotStarted Status = "not_started"
	Working    Status = "working"
	Waiting    Status = "waiting"   // on something outside: a review, a CI run
	NeedsYou   Status = "needs_you" // blocked on the developer: a limit, a question, an interrupted run
	Done       Status = "done"
)

// Statuses in the order a board shows them.
var Statuses = []Status{NotStarted, Working, Waiting, NeedsYou, Done}

// Label is the status as a person reads it.
func (s Status) Label() string {
	switch s {
	case NotStarted:
		return "Not started"
	case Working:
		return "Working"
	case Waiting:
		return "Waiting"
	case NeedsYou:
		return "Needs you"
	case Done:
		return "Done"
	}
	return string(s)
}

// ParseStatus reads a status the way it is typed: the stored word, or its
// label in any case ("needs you", "Needs-you").
func ParseStatus(s string) (Status, error) {
	norm := strings.NewReplacer(" ", "_", "-", "_").Replace(strings.ToLower(strings.TrimSpace(s)))
	for _, st := range Statuses {
		if string(st) == norm {
			return st, nil
		}
	}
	return "", fmt.Errorf("unknown status '%s' — one of not_started, working, waiting, needs_you, done", s)
}

// Fact is one line of the status block the agent fills: "PR" → "#412".
type Fact struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

// Budget is a task's spend in dollars as Claude Code reports it: Spent is
// every finished run, Run the one going now, so the last saved figure of a
// run that crashed still counts.
type Budget struct {
	Limit float64 `json:"limit,omitempty"`
	Spent float64 `json:"spent"`
	Run   float64 `json:"run,omitempty"`
}

// Rounds caps how many times a task may be started.
type Rounds struct {
	Limit int `json:"limit,omitempty"`
	Count int `json:"count"`
}

// Scratch is a task's throwaway copy: Path holds one git worktree per repo,
// each on Branch. Path is cleared when the copy goes; Branch and Repos stay
// until the task closes, which decides the branches.
type Scratch struct {
	Path   string   `json:"path,omitempty"`
	Branch string   `json:"branch"`
	Repos  []string `json:"repos"`
	// Bases is the commit each repo's branch was made from: a branch still
	// there holds no work, so close deletes it wherever the main checkout went.
	Bases map[string]string `json:"bases,omitempty"`
}

// Run is the claim of whoever runs the task now; Owner is its process.
type Run struct {
	ID      string    `json:"id"`
	Owner   int       `json:"owner"`
	Started time.Time `json:"started"`
}

// Report is the result a closed task owes the session that opened it.
// Pending until it is delivered: at once when the sender's workstream is on
// this machine, else by the server on the main machine.
type Report struct {
	To      string `json:"to"`
	Pending bool   `json:"pending"`
}

// Task is one task of a workstream. N is its handle ("task 7", <ref>#7),
// never reused; ID only names its scratch folder and branch.
type Task struct {
	ID      string   `json:"id"`
	N       int      `json:"n"`
	Title   string   `json:"title"`
	Body    string   `json:"body,omitempty"`
	Status  Status   `json:"status"`
	Summary string   `json:"summary,omitempty"`
	Facts   []Fact   `json:"facts,omitempty"`
	Budget  Budget   `json:"budget"`
	Rounds  Rounds   `json:"rounds"`
	Scratch *Scratch `json:"scratch,omitempty"`
	Session string   `json:"session,omitempty"`
	Run     *Run     `json:"run,omitempty"`
	// ForkMain: the task's first run starts from its workstream's main
	// session's conversation, compacted — the server reads it; crew only keeps it.
	ForkMain bool `json:"fork_main,omitempty"`
	// Attached is the server worker that has the task's session open, set
	// while it runs: close, removal and rename wait for it to go.
	Attached int    `json:"attached,omitempty"`
	From     string `json:"from,omitempty"`
	// About is the task a report is of: a done task crew left in the
	// sender's workstream when the one it opened closed. It owes no report.
	About string `json:"about,omitempty"`
	// AboutClosed is when the task a report is of closed, as its machine
	// recorded it: one closing is reported once, however often delivery is
	// retried.
	AboutClosed *time.Time `json:"about_closed,omitempty"`
	Handed      *time.Time `json:"handed,omitempty"`
	Report      *Report    `json:"report,omitempty"`
	Created     time.Time  `json:"created"`
	Updated     time.Time  `json:"updated"`
	Closed      *time.Time `json:"closed,omitempty"`
}

// IsClosed: the task is finished and cleaned up; only reopen changes it.
func (t Task) IsClosed() bool { return t.Closed != nil }

// File is one workstream's tasks. Next is the number the next task gets.
type File struct {
	Next  int    `json:"next"`
	Tasks []Task `json:"tasks"`
	// MovedFrom is the workstream a rename moved this file from: what tells a
	// resumed rename's file from one a removed workstream left behind.
	MovedFrom dev.Slug `json:"moved_from,omitempty"`
}

// Find is the task numbered n.
func (f *File) Find(n int) (*Task, error) {
	for i := range f.Tasks {
		if f.Tasks[i].N == n {
			return &f.Tasks[i], nil
		}
	}
	return nil, fmt.Errorf("no task %d", n)
}

// Path is the task file of one workstream.
func Path(slug dev.Slug) string { return filepath.Join(config.TasksDir(), string(slug)+".json") }

// Load reads a workstream's tasks; none yet is an empty file.
func Load(slug dev.Slug) (*File, error) {
	data, err := os.ReadFile(Path(slug))
	if errors.Is(err, os.ErrNotExist) {
		return &File{Next: 1, Tasks: []Task{}}, nil
	}
	if err != nil {
		return nil, err
	}
	var f File
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("%s: %w", Path(slug), err)
	}
	if f.Next < 1 {
		f.Next = 1
	}
	if f.Tasks == nil {
		f.Tasks = []Task{}
	}
	return &f, nil
}

// Update is every read-modify-write of a task file, under an exclusive lock
// on <slug>.json.lock — the server, the agent's own crew calls and the
// developer's write the same file. fn returning an error saves nothing.
func Update(slug dev.Slug, fn func(*File) error) error {
	unlock, err := lock(Path(slug) + ".lock")
	if err != nil {
		return err
	}
	defer unlock()
	f, err := Load(slug)
	if err != nil {
		return err
	}
	if err := fn(f); err != nil {
		return err
	}
	data, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(Path(slug), data)
}

// Move moves a workstream's task file with the workstream, as it is: marked
// in place with where it came from (moved_from, every other field kept as
// written), then renamed. Nothing there is nothing to move. A rename stopped
// between the two finds the old file marked and moves it again.
// Both locks are held, so a writer that took the old one first finishes
// before the file moves, and one that comes after waits and finds it gone.
func Move(from, to dev.Slug) error {
	unlockFrom, err := lock(Path(from) + ".lock")
	if err != nil {
		return err
	}
	defer unlockFrom()
	unlockTo, err := lock(Path(to) + ".lock")
	if err != nil {
		return err
	}
	defer unlockTo()
	if _, err := os.Stat(Path(from)); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err := patchMovedFrom(Path(from), from); err != nil {
		return err
	}
	return os.Rename(Path(from), Path(to))
}

// CheckMovable refuses a task file Move could not carry: one that cannot be
// read or parsed would be left behind under the old name, its tasks
// stranded. None is movable.
func CheckMovable(slug dev.Slug) error {
	_, err := readRaw(Path(slug))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// FinishMove clears a moved file's mark once the rename is on record: a
// later leftover under the same names must not pass as a rename's own.
func FinishMove(slug dev.Slug) error {
	unlock, err := lock(Path(slug) + ".lock")
	if err != nil {
		return err
	}
	defer unlock()
	raw, err := readRaw(Path(slug))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, ok := raw["moved_from"]; !ok {
		return nil
	}
	return patchMovedFrom(Path(slug), "")
}

// patchMovedFrom sets moved_from in the raw file ("" removes it), leaving
// every other field — ones this build does not know included — as written.
func patchMovedFrom(path string, from dev.Slug) error {
	raw, err := readRaw(path)
	if err != nil {
		return err
	}
	if from == "" {
		delete(raw, "moved_from")
	} else {
		v, _ := json.Marshal(string(from))
		raw["moved_from"] = v
	}
	data, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(path, data)
}

func readRaw(path string) (map[string]json.RawMessage, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("task file %s cannot be read: %w", path, err)
	}
	// A file holding null is an empty one, as Load reads it.
	if raw == nil {
		raw = map[string]json.RawMessage{}
	}
	return raw, nil
}

// ErrUnreadable is a task file that will not parse or can never be read (a
// folder in its place): nothing in it can be rewritten.
var ErrUnreadable = errors.New("task file unreadable")

// ErrNotRead is a task file not read just now (permissions, a timeout, an
// error not known here): whether it names the renamed workstream is unknown.
var ErrNotRead = errors.New("task file not read")

// RenameRefsIn points every task of slug's file that names from (or
// from#<n>) at to, patching the raw JSON under the file's lock so fields
// this build does not know survive; a file with nothing to change is not
// written.
func RenameRefsIn(slug dev.Slug, from, to string) error {
	unlock, err := lock(Path(slug) + ".lock")
	if err != nil {
		return fmt.Errorf("%w: %v", ErrNotRead, err)
	}
	defer unlock()
	data, err := os.ReadFile(Path(slug))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	// Only a structural error — a folder where the file should be, or a
	// path through a file — can never fix itself; like a file that will not
	// parse, it is ErrUnreadable. Anything else (EACCES, ETIMEDOUT, ESTALE, an
	// error not known here) is ErrNotRead: the caller decides whether that
	// file matters. A write that fails is returned as itself.
	if err != nil {
		if structural(err) {
			return fmt.Errorf("%w: %v", ErrUnreadable, err)
		}
		return fmt.Errorf("%w: %v", ErrNotRead, err)
	}
	out, changed, err := renameRawRefs(data, from, to)
	if err != nil {
		return fmt.Errorf("%w: %s: %v", ErrUnreadable, Path(slug), err)
	}
	if !changed {
		return nil
	}
	return writeAtomic(Path(slug), out)
}

// structural is a read error no wait or fix of permissions mends: the path
// is a folder, or runs through a file.
func structural(err error) bool {
	return errors.Is(err, syscall.EISDIR) || errors.Is(err, syscall.ENOTDIR)
}

// renameRawRefs is RenameRefs over a task file's raw JSON: from, about and
// report.to of each task. Pure.
func renameRawRefs(data []byte, from, to string) ([]byte, bool, error) {
	var file map[string]json.RawMessage
	if err := json.Unmarshal(data, &file); err != nil || file == nil {
		return data, false, err
	}
	var tasks []map[string]json.RawMessage
	if raw, ok := file["tasks"]; ok {
		if err := json.Unmarshal(raw, &tasks); err != nil {
			return data, false, err
		}
	}
	changed := false
	move := func(obj map[string]json.RawMessage, key string) {
		var v string
		if json.Unmarshal(obj[key], &v) != nil || !refersTo(v, from) {
			return
		}
		obj[key], _ = json.Marshal(to + v[len(from):])
		changed = true
	}
	for _, t := range tasks {
		if t == nil {
			continue
		}
		move(t, "from")
		move(t, "about")
		var report map[string]json.RawMessage
		if json.Unmarshal(t["report"], &report) == nil && report != nil {
			before := changed
			changed = false
			move(report, "to")
			if changed {
				t["report"], _ = json.Marshal(report)
			}
			changed = changed || before
		}
	}
	if !changed {
		return data, false, nil
	}
	file["tasks"], _ = json.Marshal(tasks)
	out, err := json.MarshalIndent(file, "", "  ")
	return out, true, err
}

// NamesRef reports whether a task's sender, report or report-of is ref or
// one of its tasks (ref#<n>). A ref on another machine (machine:ref) is not
// a local workstream's. Pure.
func NamesRef(t Task, ref string) bool {
	if refersTo(t.From, ref) || refersTo(t.About, ref) {
		return true
	}
	return t.Report != nil && refersTo(t.Report.To, ref)
}

// RenameRefs points what NamesRef finds at a renamed workstream: from and
// from#<n> become to and to#<n>. Pure.
func RenameRefs(t *Task, from, to string) {
	move := func(v string) string {
		if refersTo(v, from) {
			return to + v[len(from):]
		}
		return v
	}
	t.From, t.About = move(t.From), move(t.About)
	if t.Report != nil {
		t.Report.To = move(t.Report.To)
	}
}

func refersTo(v, ref string) bool { return v == ref || strings.HasPrefix(v, ref+"#") }

// Remove drops a workstream's task file, its tasks already closed, under
// its lock. The lock file stays: removing it would let a waiting writer and
// a new one hold different locks on one path.
func Remove(slug dev.Slug) error {
	unlock, err := lock(Path(slug) + ".lock")
	if err != nil {
		return err
	}
	defer unlock()
	if err := os.Remove(Path(slug)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// UsedIDs is every id a task file records — a closed task's kept branch is
// task/<id> too, so a new task never takes an id once used. An unreadable
// file is an error naming it: its ids are unknown, so none can be called free.
func UsedIDs() (map[string]bool, error) {
	used := map[string]bool{}
	for _, slug := range Slugs() {
		f, err := Load(slug)
		if err != nil {
			return nil, fmt.Errorf("task file %s is unreadable, so a new task id cannot be checked against it: %w", Path(slug), err)
		}
		for _, t := range f.Tasks {
			used[t.ID] = true
		}
	}
	return used, nil
}

// Slugs is every workstream with a task file.
func Slugs() []dev.Slug {
	entries, _ := os.ReadDir(config.TasksDir())
	var out []dev.Slug
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
			out = append(out, dev.Slug(strings.TrimSuffix(e.Name(), ".json")))
		}
	}
	return out
}

// NewID is a task's random id: six hex characters.
func NewID() string {
	b := make([]byte, 3)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// SplitRef reads "<project>/<workstream>#<n>" into the workstream's ref and
// the number; n is 0 when there is no #. Pure.
func SplitRef(s string) (ref string, n int, err error) {
	i := strings.LastIndex(s, "#")
	if i < 0 {
		return s, 0, nil
	}
	n, err = strconv.Atoi(s[i+1:])
	if err != nil || n < 1 {
		return "", 0, fmt.Errorf("'%s' is not a task: <project>/<workstream>#<n>", s)
	}
	return s[:i], n, nil
}

// Alive reports whether a process runs. A var so tests decide.
var Alive = func(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func lock(path string) (func(), error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		f.Close()
		return nil, err
	}
	return func() {
		syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		f.Close()
	}, nil
}

func writeAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	os.Chmod(tmp.Name(), 0o644)
	return os.Rename(tmp.Name(), path)
}
