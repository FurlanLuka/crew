package workspace

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
)

// SmokeResult is one server's fate a few seconds after start.
type SmokeResult struct {
	Project   string `json:"project"`
	Server    string `json:"server"`
	Port      int    `json:"port"`
	Alive     bool   `json:"alive"`
	Listening bool   `json:"listening"` // something accepts on its port
	// Referenced: a binding somewhere points at this server, so a port
	// nobody listens on is a dead URL crew handed out.
	Referenced bool   `json:"referenced"`
	Tail       string `json:"tail,omitempty"`     // last few log lines, for the terminal
	Evidence   string `json:"evidence,omitempty"` // a longer tail, kept on the worktree for whoever fixes it
	// TookMs is how long the verdict took: a server that listens in two
	// seconds passes in two, one that never does fails at the ceiling.
	TookMs int64 `json:"took_ms"`
}

// SmokeState is the one verdict every reader switches on.
type SmokeState int

const (
	SmokeOK        SmokeState = iota
	SmokeDied                 // the pane's process is gone
	SmokeUnreached            // runs, nothing listens, and a binding points at it — a dead URL crew handed out
	SmokeIdle                 // runs, nothing listens, nobody points at it — a worker; a note, not a failure
)

// State is pure over the three facts the inspection reads.
func (r SmokeResult) State() SmokeState {
	switch {
	case !r.Alive:
		return SmokeDied
	case r.Listening:
		return SmokeOK
	case r.Referenced:
		return SmokeUnreached
	default:
		return SmokeIdle
	}
}

// Failed: crew only asserts the URLs it handed out, so an idle worker is
// not a failure.
func (r SmokeResult) Failed() bool {
	st := r.State()
	return st == SmokeDied || st == SmokeUnreached
}

// Took is how long the verdict took.
func (r SmokeResult) Took() time.Duration { return time.Duration(r.TookMs) * time.Millisecond }

// SmokeCeiling is how long a referenced server gets to start listening.
// A variable so tests can shorten it; there is no per-server knob — one
// ceiling, and a server that listens sooner passes sooner.
var SmokeCeiling = 60 * time.Second

const (
	smokeTick = time.Second
	// deadGrace: once the pane's shell has accepted the command
	// (shellNotReady), "not busy" still means "not forked yet" for a
	// moment; a pane never seen busy is dead only this long after that.
	// Before it the shell is still starting, however long that takes —
	// an interactive shell (so the user can Up+Enter a restart) on a
	// loaded machine took over six seconds through its rc files, and a
	// false "died" is the one verdict crew must not hand out. A pane
	// still quiet at the ceiling ends undecided and reads as died — a
	// shell that never took the command, a genuinely broken pane, not a
	// slow one; a shell that does not re-echo costs the ceiling instead
	// of the grace on a silent crash, still the right verdict.
	deadGrace = 4 * time.Second
	smokeTail = 4
	// A stack trace usually sits above the one line that says why; the
	// terminal shows the end, the recorded evidence keeps enough to read it.
	evidenceTail = 30
)

// CheckServers is one look at whatever is running now — nothing started,
// nothing stopped, nothing waited for. What `crew dev check` prints and
// what the worktree page marks its rows with. Nil when nothing runs.
func CheckServers(res *Resolved) []SmokeResult {
	routes, _ := dev.LoadRoutes(res.Slug)
	if len(routes) == 0 {
		return nil
	}
	return waitDevRoutes(res.Slug, routes, 0)
}

// WaitServers is CheckServers with the smoke's patience: `crew dev check
// --wait` right after a start.
func WaitServers(res *Resolved) []SmokeResult {
	routes, _ := dev.LoadRoutes(res.Slug)
	if len(routes) == 0 {
		return nil
	}
	return waitDevRoutes(res.Slug, routes, SmokeCeiling)
}

// waitDevRoutes is waitRoutes over the dev session's windows and logs.
func waitDevRoutes(slug dev.Slug, routes []dev.Route, ceiling time.Duration) []SmokeResult {
	window := func(r dev.Route) string { return string(slug) + "/" + r.ServerName }
	logFor := func(r dev.Route) string { return dev.LogFile(slug, r.ServerName) }
	return waitRoutes(dev.SessionName(slug), routes, window, logFor, ceiling)
}

// reached: a running server counts as listening when something accepts on
// its port — or, for one with no port, when it runs at all: there is
// nothing to reach, so alive is the whole verdict. Pure over open.
func reached(r dev.Route, alive bool, open func(int) bool) bool {
	switch {
	case !alive:
		return false
	case !r.Listens():
		return true
	}
	return open(r.InternalPort)
}

// waitRoutes polls each route's pane and port until it has a verdict, and
// keeps the log tail for the ones that failed. The session, the window a
// route runs in and where its log is are the caller's — the dev session
// and a setup runner's smoke lay them out differently.
func waitRoutes(session string, routes []dev.Route, window, logFor func(dev.Route) string, ceiling time.Duration) []SmokeResult {
	look := func(r dev.Route) (alive, listening bool) {
		alive = exec.TmuxPaneBusy(session, window(r))
		return alive, reached(r, alive, portOpen)
	}
	quiet := func(r dev.Route) bool { return shellNotReady(logFor(r)) }
	results := waitForServers(routes, referencedServers(), look, quiet, smokeTiming{ceiling: ceiling, tick: smokeTick, grace: deadGrace})
	for i, r := range routes {
		if results[i].Failed() {
			results[i].Tail = tailLog(logFor(r), smokeTail)
			results[i].Evidence = tailLog(logFor(r), evidenceTail)
		}
	}
	return results
}

// shellNotReady reads the pane's log for whether its shell has taken the
// command yet. The pty echoes the keys crew sent the moment they are
// written — one line, before the shell has finished starting — and the
// shell, once ready, re-echoes the line and ends it: the second newline
// is the shell accepting the command. Until then an idle pane is a shell
// still loading its rc files, not a command that exited.
func shellNotReady(logPath string) bool {
	f, err := os.Open(logPath)
	if err != nil {
		return false
	}
	defer f.Close()
	head := make([]byte, 64<<10)
	n, _ := io.ReadFull(f, head)
	return bytes.Count(head[:n], []byte("\n")) < 2
}

// smokeTiming is the loop's clock: how long a referenced server gets to
// listen, how often to look, and how long a pane not yet seen busy gets
// after its first output before "not busy" means "died".
type smokeTiming struct {
	ceiling, tick, grace time.Duration
}

// hasVerdict is the loop's one decision, for one look at one server. A
// port that answers is a verdict, so is a dead pane — unless it was never
// seen busy and the grace is still running, in which case the shell may
// just not have launched the command yet; a server nobody points at is
// done the moment it is alive (there is nothing to wait for). Pure.
func hasVerdict(alive, listening, referenced, seenAlive, withinGrace bool) bool {
	switch {
	case listening:
		return true
	case !alive:
		return seenAlive || !withinGrace
	default:
		return !referenced
	}
}

// waitForServers is the loop: every tick each undecided server is looked
// at again until hasVerdict says so; a referenced one that never listens
// is Unreached at the ceiling. A pane whose shell has not taken the
// command yet (shellNotReady) is a shell still starting: no verdict, and
// nothing it runs meanwhile counts as the server — a prompt's precmd
// running git reads as a busy pane, and would otherwise turn the idle
// moment after it into "died". The grace and the ceiling both run from
// the look that found the shell ready, not from the start: the ceiling is
// how long a running server gets to listen, and a shell still loading its
// rc files has not started running anything — a shell still quiet at
// twice the ceiling from the start is given up on and reads as died.
// look and quiet are the only I/O it does itself (quiet may be nil: never
// quiet); time is real. The loop ends when every server has its verdict —
// a stack that comes up in three seconds is judged in three.
func waitForServers(routes []dev.Route, referenced map[string]bool, look func(dev.Route) (alive, listening bool), quiet func(dev.Route) bool, t smokeTiming) []SmokeResult {
	start := time.Now()
	// quietCap: how long a shell may take to start before it is given up on.
	quietCap := 2 * t.ceiling
	results := make([]SmokeResult, len(routes))
	decided := make([]bool, len(routes))
	seenAlive := make([]bool, len(routes))
	readyAt := make([]time.Time, len(routes))
	for i, r := range routes {
		results[i] = SmokeResult{Project: r.Project, Server: r.ServerName, Port: r.InternalPort, Referenced: referenced[dev.PortKey(r.Project, r.ServerName)]}
	}
	for {
		pending := 0
		for i, r := range routes {
			if decided[i] {
				continue
			}
			alive, listening := look(r)
			results[i].Alive, results[i].Listening = alive, listening
			if !listening && !seenAlive[i] && quiet != nil && quiet(r) {
				if time.Since(start) < quietCap {
					pending++
				}
				continue
			}
			seenAlive[i] = seenAlive[i] || alive
			if readyAt[i].IsZero() {
				readyAt[i] = time.Now()
			}
			if hasVerdict(alive, listening, results[i].Referenced, seenAlive[i], time.Since(readyAt[i]) < t.grace) {
				decided[i] = true
				results[i].TookMs = time.Since(start).Milliseconds()
				continue
			}
			if time.Since(readyAt[i]) < t.ceiling {
				pending++
			}
		}
		if pending == 0 {
			break
		}
		time.Sleep(t.tick)
	}
	for i := range results {
		if !decided[i] {
			results[i].TookMs = time.Since(start).Milliseconds()
		}
	}
	return results
}

// CheckHealth is a check's failures as a health record that is never
// written: the page and crew fix can hand it to Claude the way a recorded
// one is, while a plain start still records nothing.
func CheckHealth(results []SmokeResult) *Health { return healthOf(smokeIssues(results)) }

// tailLog returns the last n non-empty lines of a log, stripped of terminal
// noise, so a failure can be shown without opening the logs view.
func tailLog(path string, n int) string {
	text, _, err := ReadLogTail(path, n, outputLines, nil)
	if err != nil {
		return ""
	}
	lines := outputLines(text)
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

// outputLines is what the server itself said: no blank line, no prompt. Pure.
func outputLines(text string) []string {
	var lines []string
	for _, line := range CleanLogLines(text) {
		line = strings.TrimSpace(line)
		if line == "" || isPromptNoise(line) {
			continue
		}
		lines = append(lines, line)
	}
	return lines
}

// isPromptNoise drops what a tmux pane records around the real output: the
// shell prompt, the command crew typed, and zsh's end-of-line marker.
func isPromptNoise(line string) bool {
	return line == "export" || strings.HasPrefix(line, "export ") ||
		strings.HasPrefix(line, "PORT=") ||
		strings.Contains(line, "➜") ||
		strings.HasPrefix(line, "%")
}

// stripANSI removes CSI sequences (ESC [ … final byte, bracketed paste's
// ESC [ ? 2004 h included), OSC sequences (ESC ] … BEL or ESC \), screen's
// title sequence (ESC k … ESC \, which tmux panes emit before a command's
// own output — "shboom" is what a died server's tail read as otherwise) and
// the two-byte escapes (ESC ( B, ESC =). What a captured pane is full of.
func stripANSI(s string) string {
	var out strings.Builder
	rs := []rune(s)
	for i := 0; i < len(rs); i++ {
		if rs[i] != '\x1b' {
			out.WriteRune(rs[i])
			continue
		}
		if i+1 >= len(rs) {
			break
		}
		switch rs[i+1] {
		case '[':
			i += 2
			for i < len(rs) && (rs[i] < 0x40 || rs[i] > 0x7e) {
				i++
			}
		case ']', 'k':
			i += 2
			for i < len(rs) && rs[i] != '\x07' && !(rs[i] == '\x1b' && i+1 < len(rs) && rs[i+1] == '\\') {
				i++
			}
			if i < len(rs) && rs[i] == '\x1b' {
				i++
			}
		default:
			// ESC, any intermediate bytes (ESC ( B selects a charset), then
			// the final byte.
			i++
			for i < len(rs) && rs[i] >= 0x20 && rs[i] <= 0x2f {
				i++
			}
		}
	}
	return out.String()
}

// CleanLogLines is a dev or runner log as text a page can show: escape
// sequences gone, a carriage return read the way a terminal does (what
// follows the last one overwrote the line — progress redraws), other control
// characters dropped, and a line that held nothing but control dropped with
// it. A line the shell's line editor drew (it turns bracketed paste on as it
// draws the prompt) is the prompt and its redraws, not the server's output:
// dropped too — the command crew typed is the pane's first line, and what it
// exports loses its values: a page, a prompt and a conversation read this. Pure.
func CleanLogLines(text string) []string {
	lines := []string{}
	if text == "" {
		return lines
	}
	// Before anything is cut: a value can span lines, and a narrow pane redraws
	// one from its middle.
	text = exec.RedactExports(text)
	for _, raw := range strings.Split(strings.TrimSuffix(text, "\n"), "\n") {
		if strings.Contains(raw, bracketedPasteOn) {
			continue
		}
		line := lastPrinted(stripANSI(raw))
		if line == "" && strings.TrimSpace(raw) != "" {
			continue
		}
		lines = append(lines, exec.RedactExports(line))
	}
	return lines
}

// bracketedPasteOn is what an interactive shell's line editor sends as it
// draws a prompt.
const bracketedPasteOn = "\x1b[?2004h"

// lastPrinted keeps what a terminal ends up showing of one line: the last
// carriage-return segment with anything on it, control characters (tab
// aside) removed, trailing spaces trimmed.
func lastPrinted(line string) string {
	segments := strings.Split(line, "\r")
	for i := len(segments) - 1; i >= 0; i-- {
		var b strings.Builder
		for _, r := range segments[i] {
			if r == '\t' || (r >= 0x20 && r != 0x7f) {
				b.WriteRune(r)
			}
		}
		if text := strings.TrimRight(b.String(), " \t"); strings.TrimSpace(text) != "" {
			return text
		}
	}
	return ""
}

// SmokeFailures is the subset that failed (see SmokeResult.Failed).
func SmokeFailures(results []SmokeResult) []SmokeResult {
	var failed []SmokeResult
	for _, r := range results {
		if r.Failed() {
			failed = append(failed, r)
		}
	}
	return failed
}

// SmokeNotes are the idle servers: worth a line, not a failure.
func SmokeNotes(results []SmokeResult) []string {
	var notes []string
	for _, r := range results {
		if r.State() == SmokeIdle {
			notes = append(notes, fmt.Sprintf("%s/%s running, not listening on :%d — nothing points at it", r.Project, r.Server, r.Port))
		}
	}
	return notes
}

// portOpen: does anything accept on loopback:port. A dial, not HTTP — a
// dev server may talk ws or grpc. Both loopbacks: Node 17+ resolves
// localhost to ::1 first, so a server told to bind "localhost" may only be
// on v6.
func portOpen(port int) bool {
	for _, host := range []string{"127.0.0.1", "[::1]"} {
		conn, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", host, port), 200*time.Millisecond)
		if err == nil {
			conn.Close()
			return true
		}
	}
	return false
}

// referencedServers is every "project/server" some binding in the pool
// points at. A bare {{project}} names its only server. Pure over the pool.
func referencedServers() map[string]bool {
	pool, _ := project.List()
	return referencedIn(pool)
}

func referencedIn(pool []project.Project) map[string]bool {
	byName := map[string]project.Project{}
	for _, p := range pool {
		byName[p.Name] = p
	}
	out := map[string]bool{}
	for _, p := range pool {
		for _, b := range p.Bindings {
			tokens, err := dev.ParseTokens(b.Value)
			if err != nil {
				continue
			}
			for _, tok := range tokens {
				if tok.Kind != dev.TokenTarget {
					continue
				}
				target, ok := byName[tok.Target.Project]
				if !ok {
					continue
				}
				switch {
				case tok.Target.HasServer:
					out[dev.PortKey(target.Name, tok.Target.Server)] = true
				case len(target.DevServers) == 1:
					out[dev.PortKey(target.Name, target.DevServers[0].Name)] = true
				}
			}
		}
	}
	return out
}
