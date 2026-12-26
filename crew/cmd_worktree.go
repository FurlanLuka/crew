package main

import (
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/app"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/dirsize"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/voice"
	"github.com/FurlanLuka/crew/crew/internal/words"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// mustParseWorktreeRef parses a ref that must name a worktree explicitly, since
// creating or removing one is not something to guess at.
func mustParseWorktreeRef(arg, verb string) workspace.Ref {
	ref, err := workspace.ParseRef(arg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if ref.Worktree == "" {
		fmt.Fprintf(os.Stderr, "Usage: crew %s worktree <workspace>/<name>\n", verb)
		os.Exit(1)
	}
	return ref
}

func cmdAddWorktree() {
	if len(os.Args) < 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew add worktree <workspace>/<name> [--pull] [--no-install] [--no-smoke] [--wait]\n")
		os.Exit(1)
	}

	ref := mustParseWorktreeRef(os.Args[3], "add")
	f := parseSetupFlags(os.Args[4:], false)

	ws, err := workspace.Load(ref.Workspace)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: workspace '%s' not found\n", ref.Workspace)
		os.Exit(1)
	}
	// Refused before the base table: nothing is fetched or said for a
	// worktree that will not be made.
	if err := workspace.WorktreeAddRefusal(*ws, ref.Worktree); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	printBases(ws.AllMembers(), f.pull, fmt.Sprintf("crew add worktree %s --pull fast-forwards the local bases first.", ref))

	if notice := workspace.TrashNotice(); notice != "" {
		fmt.Fprintf(human, "\n  %s\n", notice)
	}
	fmt.Fprintf(human, "\nCreating %s\n", ref)
	if err := workspace.AddWorktree(ref.Workspace, ref.Worktree, f.checkoutOptions()); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	landOn(ref, fmt.Sprintf("Created %s", ref), f.wait)
}

// setupFlags is what every command that starts runners takes.
type setupFlags struct {
	install, smoke, pull, wait bool
	projects                   []string // the filter, where one is allowed
}

func (f setupFlags) checkoutOptions() workspace.CheckoutOptions {
	// No install, nothing to smoke.
	return workspace.CheckoutOptions{Install: f.install, Smoke: f.smoke && f.install}
}

// parseSetupFlags reads --no-install / --no-smoke / --pull / --wait and,
// where allowed, bare project names. Exits on anything else.
func parseSetupFlags(args []string, projects bool) setupFlags {
	f, err := parseSetupArgs(args, projects)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	return f
}

// parseSetupArgs is parseSetupFlags without the exit. Pure.
func parseSetupArgs(args []string, projects bool) (setupFlags, error) {
	f := setupFlags{install: true, smoke: true}
	for _, arg := range args {
		switch {
		case arg == "--no-install":
			f.install = false
		case arg == "--no-smoke":
			f.smoke = false
		case arg == "--pull":
			f.pull = true
		case arg == "--wait":
			f.wait = true
		case strings.HasPrefix(arg, "-"):
			return f, fmt.Errorf("unknown flag '%s'", arg)
		case projects:
			f.projects = append(f.projects, arg)
		default:
			return f, fmt.Errorf("unexpected argument '%s'", arg)
		}
	}
	return f, nil
}

// watchSetup waits for a worktree's runners, redrawing their table every
// second in a terminal and printing it once at the end otherwise, and
// returns the final status.
func watchSetup(ref workspace.Ref) workspace.Status {
	tty := isTerminal() && !jsonOutput
	frames := []string{"⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"}
	drawn, i := 0, 0
	st, err := workspace.WatchSetup(ref, time.Second, func(st workspace.Status) {
		if !tty {
			return
		}
		if drawn > 0 {
			fmt.Fprintf(human, "\033[%dA\033[J", drawn)
		}
		table := workspace.RenderSetupTable(st, frames[i%len(frames)], time.Now())
		fmt.Fprint(human, table)
		drawn = strings.Count(table, "\n")
		i++
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if !tty {
		fmt.Fprint(human, workspace.RenderSetupTable(st, "…", time.Now()))
	}
	return st
}

// printBases is the base-branch table every worktree creation opens with:
// pulled first when asked and stale, the stale warning with the way to
// pull otherwise. On the human stream, like all narration.
func printBases(members []workspace.WorkspaceProject, pull bool, pullHint string) {
	statuses := workspace.BaseStatuses(members)
	if pull && workspace.Stale(statuses) {
		fmt.Fprintf(human, "Pulling latest…\n")
		for _, err := range workspace.UpdateBases(statuses) {
			fmt.Fprintf(os.Stderr, "  ! %v\n", err)
		}
		statuses = workspace.BaseStatuses(members)
	}
	fmt.Fprintf(human, "Branching from\n\n%s", workspace.FormatBaseStatuses(statuses))
	if warn := workspace.StaleWarning(statuses); warn != "" {
		fmt.Fprintf(human, "\n  %s\n", warn)
		if !pull {
			fmt.Fprintf(human, "  %s\n", pullHint)
		}
	}
}

// cmdLsBases is the base table a new worktree branches from, on its own:
// each project's base, how far behind origin it is (fetched now), and the
// branch the canonical checkout is on. crew add worktree --pull pulls.
func cmdLsBases() {
	if len(os.Args) != 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew ls bases <project>\n")
		os.Exit(1)
	}
	ws, err := workspace.Load(os.Args[3])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: workspace '%s' not found\n", os.Args[3])
		os.Exit(1)
	}
	statuses := baseRows(workspace.BaseStatuses(ws.AllMembers()))
	if jsonOutput {
		printJSON(statuses)
		return
	}
	fmt.Print(workspace.FormatBaseStatuses(statuses))
	if warn := workspace.StaleWarning(statuses); warn != "" {
		fmt.Fprintf(human, "\n  %s\n  crew add worktree %s/<name> --pull fast-forwards the local bases first.\n", warn, ws.Name)
	}
}

// baseRows is the table as a list, never null. Pure.
func baseRows(statuses []workspace.BaseStatus) []workspace.BaseStatus {
	if statuses == nil {
		return []workspace.BaseStatus{}
	}
	return statuses
}

// landOn is where creation ends. The runners are going: the status line,
// their table as it stands, the way to watch and crew's page — or, with
// --wait, the runners watched to the end, the summary, and exit 1 while
// anything is recorded so a script can tell. It never opens a TUI: the
// browser is where a worktree is followed.
func landOn(ref workspace.Ref, created string, wait bool) {
	res, err := workspace.Resolve(ref)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	projects := projectsOut(res)
	if !wait {
		if jsonOutput {
			printJSON(startedDoc(ref, projects))
			return
		}
		table := ""
		if st, err := workspace.SetupStatus(ref); err == nil && len(st.Projects) > 0 {
			table = workspace.RenderSetupTable(st, "▸", time.Now())
		}
		fmt.Print(renderStarted(ref, created, len(res.Projects), table, voice.PageURL()))
		return
	}
	reportVerdict(ref, func(st workspace.Status, h *workspace.Health) (map[string]any, string) {
		if workspace.IsCheck(ref) && h == nil {
			// The target went with the pass; there is nothing to launch.
			return map[string]any{"ref": ref.String(), "passed": true, "health": nil}, renderVerdict(ref, nil, "")
		}
		return finishedDoc(ref, projects, h), renderCreationSummary(res, created, h)
	})
}

// projOut is a project in a creation document.
type projOut struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

func projectsOut(res *workspace.Resolved) []projOut {
	out := make([]projOut, 0, len(res.Projects))
	for _, p := range res.Projects {
		out = append(out, projOut{p.Name, p.Path})
	}
	return out
}

// startedDoc is the --json creation document without --wait: the runners
// are going, no health yet. Pure.
func startedDoc(ref workspace.Ref, projects []projOut) map[string]any {
	return map[string]any{"ref": ref.String(), "running": true, "projects": projects}
}

// finishedDoc is the --wait --json creation document: what was made and
// what is recorded. Pure.
func finishedDoc(ref workspace.Ref, projects []projOut, h *workspace.Health) map[string]any {
	return map[string]any{"ref": ref.String(), "projects": projects, "health": h}
}

// reportVerdict is how every waited-for command ends: the runners watched
// to the end, the worktree's record read fresh (a verify of one project
// leaves the others' record standing), then the document on --json or
// the text — and exit 1 while anything is recorded, so a script can tell.
func reportVerdict(ref workspace.Ref, render func(workspace.Status, *workspace.Health) (doc map[string]any, text string)) {
	st := watchSetup(ref)
	h := recordedHealth(ref)
	doc, text := render(st, h)
	if jsonOutput {
		printJSON(doc)
	} else {
		fmt.Print(text)
	}
	if h != nil {
		os.Exit(1)
	}
}

// renderStarted is the no-wait ending: the runners are going, their table
// as it stands (when there is one yet), how to watch them, and crew's page
// when it runs. Pure.
func renderStarted(ref workspace.Ref, created string, projects int, table, pageURL string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s — %s installing in the background.\n", created, words.Count(projects, "repo"))
	b.WriteString(table)
	fmt.Fprintf(&b, "  crew setup status %s [--wait]   what each runner has done; --wait stays until every one is done\n  crew setup logs %s <repo>    what an install is printing\n", ref, ref)
	if pageURL != "" {
		fmt.Fprintf(&b, "  %s   follow it in crew\n", pageURL)
	}
	return b.String()
}

// renderCreationSummary is the waited-for ending: what was made, every
// issue, and the way out — or the launch line when nothing is recorded.
func renderCreationSummary(res *workspace.Resolved, created string, h *workspace.Health) string {
	var b strings.Builder
	fmt.Fprintf(&b, "\n%s%s\n\n", created, healthSuffix(h))
	for _, p := range res.Projects {
		fmt.Fprintf(&b, "  %s\t%s\n", p.Name, p.Path)
	}
	if h != nil {
		b.WriteString("\n" + renderIssues(h) + fixHint(res.Ref))
		return b.String()
	}
	fmt.Fprintf(&b, "\ncrew launch %s\n", res.Ref)
	return b.String()
}

func healthSuffix(h *workspace.Health) string {
	if h == nil {
		return ""
	}
	return " — " + h.Summary()
}

func printIssues(h *workspace.Health) { fmt.Fprint(human, renderIssues(h)) }

// renderIssues is each issue with its stage and the last few lines of
// evidence, the way the terminal shows it.
func renderIssues(h *workspace.Health) string {
	var b strings.Builder
	for _, issue := range h.Issues {
		fmt.Fprintf(&b, "  ! %-9s %s\n", issue.Stage, issue.Name())
		lines := strings.Split(strings.TrimRight(issue.Detail, "\n"), "\n")
		if len(lines) > 4 {
			lines = lines[len(lines)-4:]
		}
		for _, line := range lines {
			if line != "" {
				fmt.Fprintf(&b, "      %s\n", line)
			}
		}
	}
	return b.String()
}

// cmdSetup is three commands: `crew setup <ref> [<project>…]` re-runs the
// installs (one runner per project), `crew setup status <ref>` shows the
// runners, `crew setup logs <ref> <project>` tails one.
func cmdSetup() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew setup <project>[/<workstream>] [<repo>…] [--no-smoke] [--wait]\n       crew setup status <project>[/<workstream>] [--wait]\n       crew setup logs <project>[/<workstream>] <project> [--lines=N]\n")
		os.Exit(1)
	}
	switch os.Args[2] {
	case "status":
		cmdSetupStatus()
		return
	case "logs":
		cmdSetupLogs()
		return
	}
	res := mustResolve(os.Args[2])
	f := parseSetupFlags(os.Args[3:], true)

	fmt.Fprintf(human, "Setting up %s\n", res.Ref)
	err := workspace.Setup(res.Ref, workspace.CheckoutOptions{Install: true, Smoke: f.smoke}, f.projects)
	if errors.Is(err, workspace.ErrServersRunning) {
		fmt.Fprintf(os.Stderr, "Error: %s's servers are running — the smoke would restart them. crew dev stop %s first, or --no-smoke.\n", res.Ref, res.Ref)
		os.Exit(1)
	}
	exitOnRunnerError(err)
	finishRunners(res.Ref, f.wait, "checks out")
}

// exitOnRunnerError turns a refusal to start runners into the exit every
// caller wants.
func exitOnRunnerError(err error) {
	if err == nil {
		return
	}
	fmt.Fprintf(os.Stderr, "Error: %v\n", err)
	os.Exit(1)
}

// finishRunners is how setup and verify end: the status line with the
// runners going, or — with --wait — the table to the end, the issues, and
// exit 1 while anything is recorded.
func finishRunners(ref workspace.Ref, wait bool, passed string) {
	if !wait {
		if jsonOutput {
			printJSON(map[string]any{"ref": ref.String(), "running": true})
			return
		}
		fmt.Printf("Started — one runner per project.\n  crew setup status %s [--wait]\n", ref)
		return
	}
	reportVerdict(ref, func(st workspace.Status, h *workspace.Health) (map[string]any, string) {
		return jsonStatus(st, h), renderVerdict(ref, h, passed)
	})
}

// renderVerdict is the waited-for text of setup and verify: the issues
// and the way out, or the pass line. Pure.
func renderVerdict(ref workspace.Ref, h *workspace.Health, passed string) string {
	if h != nil {
		return "\n" + renderIssues(h) + fixHint(ref)
	}
	if workspace.IsCheck(ref) {
		return "\n" + workspace.CheckPassedLine(ref.Worktree) + "\n"
	}
	return fmt.Sprintf("\n%s %s\n", ref, passed)
}

// recordedHealth reads the worktree's record fresh, after the runners
// wrote it.
func recordedHealth(ref workspace.Ref) *workspace.Health {
	res, err := workspace.Resolve(ref)
	if err != nil {
		return nil
	}
	return res.Health
}

// jsonStatus is the runners' status as data, every list a list — a reader
// should never branch on null.
func jsonStatus(st workspace.Status, h *workspace.Health) map[string]any {
	return map[string]any{"ref": st.Ref.String(), "running": st.Running(), "failed": st.Failed(), "projects": statusProjects(st), "health": h}
}

// statusProjects is the runner rows with every list a list, [] when there
// are none. Pure.
func statusProjects(st workspace.Status) []workspace.ProjectStatus {
	projects := make([]workspace.ProjectStatus, 0, len(st.Projects))
	for _, p := range st.Projects {
		if p.Steps == nil {
			p.Steps = []workspace.RunStep{}
		}
		if p.Issues == nil {
			p.Issues = []workspace.Issue{}
		}
		projects = append(projects, p)
	}
	return projects
}

// mustSetupRef is mustResolve for the two commands that read result files:
// a passed check has no record left, but its ✓ table is still there to
// show, so a check ref needs no resolve — only the syntax.
func mustSetupRef(arg string) workspace.Ref {
	ref, err := workspace.ParseRef(arg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if workspace.IsCheck(ref) && ref.Worktree != "" {
		return ref
	}
	return mustResolve(arg).Ref
}

// cmdSetupStatus: what each runner has done. Exit 2 while any is alive,
// 1 once all stopped with a failure, 0 otherwise; --wait stays to the end.
func cmdSetupStatus() {
	if len(os.Args) < 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew setup status <project>[/<workstream>] [--wait]\n")
		os.Exit(1)
	}
	ref := mustSetupRef(os.Args[3])
	f := parseSetupFlags(os.Args[4:], false)
	var st workspace.Status
	if f.wait {
		st = watchSetup(ref)
	} else {
		var err error
		st, err = workspace.SetupStatus(ref)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(1)
		}
	}
	if jsonOutput {
		printJSON(jsonStatus(st, recordedHealth(ref)))
		os.Exit(st.ExitCode())
	}
	if !f.wait {
		if len(st.Projects) == 0 {
			fmt.Printf("no setup has run on %s\n", ref)
			return
		}
		fmt.Print(workspace.RenderSetupTable(st, "▸", time.Now()))
	}
	if h := recordedHealth(ref); h != nil && !st.Running() {
		fmt.Println()
		printIssues(h)
		printFixHint(ref)
	}
	// A check's ✓ table is all that is left of it — say where the rest went.
	if workspace.IsCheck(ref) && st.Passed() && !workspace.CheckExists(ref.Worktree) {
		fmt.Println(workspace.CheckPassedLine(ref.Worktree))
	}
	os.Exit(st.ExitCode())
}

// cmdSetupLogs tails one runner's log: its steps and what its install
// printed — live while it runs. <project>/<server> is what that server
// printed while the runner tried it.
func cmdSetupLogs() {
	if len(os.Args) < 5 {
		fmt.Fprintf(os.Stderr, "Usage: crew setup logs <project>[/<workstream>] <repo>[/<server>] [--lines=N]\n")
		os.Exit(1)
	}
	ref := mustSetupRef(os.Args[3])
	proj, server, _ := strings.Cut(os.Args[4], "/")
	lines := 50
	for _, arg := range os.Args[5:] {
		switch {
		case strings.HasPrefix(arg, "--lines="):
			lines = intFlag("--lines", strings.TrimPrefix(arg, "--lines="), true)
		default:
			fmt.Fprintf(os.Stderr, "Unknown flag '%s'\n", arg)
			os.Exit(1)
		}
	}
	// Cleaned whole before it is counted: a progress bar's redraws are one
	// line once cleaned, many before.
	text, err := readSetupLog(ref, proj, server, 0)
	if err != nil {
		if server != "" {
			fmt.Fprintf(os.Stderr, "Error: no log for %s/%s on %s — a server has one once setup or verify tried it\n", proj, server, ref)
		} else {
			fmt.Fprintf(os.Stderr, "Error: no runner log for %s on %s — crew setup status %s\n", proj, ref, ref)
		}
		os.Exit(1)
	}
	if jsonOutput {
		printJSON(logsDoc(ref, proj, server, text, lines))
		return
	}
	fmt.Println(strings.Join(cleanTail(text, lines), "\n"))
}

func readSetupLog(ref workspace.Ref, proj, server string, n int) (string, error) {
	if server != "" {
		return workspace.SmokeLogs(ref, proj, server, n)
	}
	return workspace.SetupLogs(ref, proj, n)
}

// logsDoc is `setup logs --json`: the last n lines as a list, cleaned the
// way `dev logs --json` cleans them, never null. server is there only for
// a server's log. Pure.
func logsDoc(ref workspace.Ref, proj, server, text string, n int) map[string]any {
	doc := map[string]any{"ref": ref.String(), "project": proj, "lines": cleanTail(text, n)}
	if server != "" {
		doc["server"] = server
	}
	return doc
}

// printSmokeTails shows the last log lines of each server that died, and
// a note per idle one.
func printSmokeTails(results []workspace.SmokeResult) {
	for _, r := range workspace.SmokeFailures(results) {
		if r.State() == workspace.SmokeUnreached {
			fmt.Fprintf(human, "      running but nothing listens on :%d\n", r.Port)
		}
		for _, line := range strings.Split(r.Tail, "\n") {
			if line != "" {
				fmt.Fprintf(human, "      %s\n", line)
			}
		}
	}
	for _, note := range workspace.SmokeNotes(results) {
		fmt.Fprintf(human, "  · %s\n", note)
	}
}

// printFixHint is the way out of a recorded failure, printed wherever one
// is reported.
func printFixHint(ref workspace.Ref) { fmt.Fprint(human, fixHint(ref)) }

func fixHint(ref workspace.Ref) string {
	return fmt.Sprintf("    crew fix %s     Claude in the workstream with this failure\n    crew verify %s  finish what is missing and check again\n", ref, ref)
}

// printHealthWarning is the CLI's version of the locked page: say what is
// recorded and how to clear it, then carry on — warn, never block.
func printHealthWarning(res *workspace.Resolved) { fmt.Fprint(os.Stderr, healthWarningLine(res)) }

func healthWarningLine(res *workspace.Resolved) string {
	if res.Health == nil {
		return ""
	}
	return fmt.Sprintf("! %s: %s — crew fix %s / crew verify %s\n", res.Ref, res.Health.Summary(), res.Ref, res.Ref)
}

// startVerifyOrExit starts the verify's runners and turns a refusal into
// the exit every caller wants; the running-servers case names the way out.
func startVerifyOrExit(res *workspace.Resolved, only []string) {
	err := workspace.Verify(res, workspace.CheckoutOptions{Install: true, Smoke: true}, only)
	if errors.Is(err, workspace.ErrServersRunning) {
		fmt.Fprintf(os.Stderr, "Error: %s's servers are running — a verify restarts them. crew dev stop %s first.\n", res.Ref, res.Ref)
		os.Exit(1)
	}
	exitOnRunnerError(err)
}

func cmdVerify() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew verify <project>[/<workstream>] [<repo>…] [--wait]\n")
		os.Exit(1)
	}
	res := mustResolve(os.Args[2])
	f := parseSetupFlags(os.Args[3:], true)
	fmt.Fprintf(human, "Verifying %s\n", res.Ref)
	startVerifyOrExit(res, f.projects)
	finishRunners(res.Ref, f.wait, "checks out — unlocked")
}

// fixAction is what crew fix does first, decided from what is known.
type fixAction int

const (
	fixNothingToCheck fixAction = iota // nothing recorded, no servers: say so
	fixVerifyFirst                     // nothing recorded: verify, then decide
	fixCheckRunning                    // nothing recorded, servers up: check them as they run
	fixNow                             // a failure is recorded: straight to Claude
)

func fixPlan(health *workspace.Health, hasServers, running bool) fixAction {
	switch {
	case health != nil:
		return fixNow
	case running:
		return fixCheckRunning
	case hasServers:
		return fixVerifyFirst
	default:
		return fixNothingToCheck
	}
}

// cmdFix opens Claude on the worktree with the recorded failure in front of
// it. Nothing recorded → verify first, so it is one command either way.
// --print hands the same prompt to whoever is already running — an agent
// fixing it itself needs the evidence, not another Claude.
func cmdFix() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew fix <project>[/<workstream>] [--print]\n")
		os.Exit(1)
	}
	printPrompt := false
	for _, arg := range os.Args[3:] {
		switch arg {
		case "--print":
			printPrompt = true
		default:
			fmt.Fprintf(os.Stderr, "Unknown flag '%s'\n", arg)
			os.Exit(1)
		}
	}
	if !printPrompt && !jsonOutput && !isTerminal() {
		// No terminal means a script or an agent: opening Claude is not an
		// option, the prompt itself is what they need. Same as --print.
		fmt.Fprintf(os.Stderr, "no terminal — printing the fix prompt (crew fix %s --print)\n", os.Args[2])
		printPrompt = true
	}
	if printPrompt {
		// stdout is the prompt and nothing else; a capturing agent must not
		// get the verify narration inside it.
		human = os.Stderr
	}

	res := mustResolve(os.Args[2])
	if jsonOutput {
		// The record as it stands; a check is crew verify --json's job.
		if res.Health == nil {
			fmt.Fprintf(os.Stderr, "nothing recorded on %s — crew verify %s --json checks\n", res.Ref, res.Ref)
			printJSON(workspace.Health{Issues: []workspace.Issue{}})
			return
		}
		printJSON(res.Health)
		return
	}
	health := res.Health
	running := dev.Running(res.Slug)
	switch fixPlan(res.Health, hasServers(res), running) {
	case fixNow:
		// Something recorded and servers up: the record plus what they are
		// doing right now.
		if running {
			health = workspace.MergeHealth(res.Health, workspace.CheckHealth(workspace.CheckServers(res)))
		}
	case fixNothingToCheck:
		fmt.Fprintf(human, "nothing recorded on %s, and no dev servers to check\n", res.Ref)
		return
	case fixCheckRunning:
		// A verify would restart what is running; look at it as it is.
		fmt.Fprintf(human, "Nothing recorded on %s — checking the running servers…\n\n", res.Ref)
		results := workspace.CheckServers(res)
		printSmokeTails(results)
		if health = workspace.CheckHealth(results); health == nil {
			fmt.Fprintf(human, "\nnothing wrong with what is running on %s\n", res.Ref)
			return
		}
		fmt.Fprintln(human)
	case fixVerifyFirst:
		// The fix needs the verdict, so this is the one verify that waits.
		fmt.Fprintf(human, "Nothing recorded on %s — verifying…\n\n", res.Ref)
		startVerifyOrExit(res, nil)
		watchSetup(res.Ref)
		if health = recordedHealth(res.Ref); health == nil {
			fmt.Fprintf(human, "\nnothing recorded — %s checks out\n", res.Ref)
			return
		}
		fmt.Fprintln(human)
	}
	if printPrompt {
		fmt.Print(workspace.RenderFixPrompt(res, health, workspace.FixAnomalies(res)))
		return
	}
	cmd, err := workspace.FixCommandFor(res, health, workspace.FixAnomalies(res))
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if err := os.Chdir(cmd.Dir); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	debug.Log("claude", "fix: exec %s in %s", strings.Join(cmd.Args, " "), cmd.Dir)
	if err := syscall.Exec(cmd.Path, cmd.Args, os.Environ()); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
}

func hasServers(res *workspace.Resolved) bool {
	for _, p := range res.Projects {
		if len(p.DevServers) > 0 {
			return true
		}
	}
	return false
}

func cmdRmWorktree() {
	args, dryRun := extractFlag(os.Args, "--dry-run")
	if len(args) != 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm worktree <workspace>/<name> [--dry-run]\n")
		os.Exit(1)
	}

	ref := mustParseWorktreeRef(args[3], "rm")
	if dryRun {
		printRemovalCost(workspace.WorktreeRemovalCost(ref))
		return
	}
	if err := workspace.RemoveWorktree(ref.Workspace, ref.Worktree); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Removed worktree %s\n", ref)
}

func cmdLsWorktrees() {
	var names []string
	args, withSize := extractFlag(os.Args, "--size")
	if len(args) > 3 {
		names = []string{args[3]}
	} else {
		all, err := workspace.List()
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(1)
		}
		names = all
	}

	out := []worktreeOut{}
	for _, wsName := range names {
		// The pre-8.0 lists never showed chats here: crew ls chats has them.
		if wsName == workspace.ChatProject {
			continue
		}
		ws, err := workspace.Load(wsName)
		if err != nil {
			continue
		}
		for _, ref := range workspace.Refs(ws) {
			row := worktreeJSONRow(ref, dev.Running(ref.Slug()), workspace.SetupRunning(ref))
			if wt, err := workspace.WorktreeOf(ws, ref); err == nil {
				row = withHealth(row, wt.Health)
			}
			// A walk; a worktree with a full build inside takes a while.
			if withSize {
				row.SizeBytes = dirsize.Of(row.Path)
			}
			out = append(out, row)
		}
	}

	// Kept checks are checkouts with ports and health too — "what do I have
	// checked out" includes them. Listed after the workspaces' worktrees;
	// with a workspace argument, only when it is `check`.
	if len(args) <= 3 || args[3] == workspace.CheckWorkspace {
		checks, _ := workspace.ListChecks()
		for _, c := range checks {
			sm := workspace.CheckSummary(c)
			row := withHealth(worktreeOut{Ref: sm.Name, Path: sm.Path, DevRunning: sm.DevRunning, Installing: sm.Installing}, c.Worktree.Health)
			if withSize {
				row.SizeBytes = dirsize.Of(row.Path)
			}
			out = append(out, row)
		}
	}

	if jsonOutput {
		printJSON(out)
		return
	}
	for _, wt := range out {
		fmt.Println(worktreeRow(wt.Ref, wt.Path, wt.SizeBytes, withSize, wt.DevRunning, wt.Installing, wt.Health))
	}
}

// cmdCheck is `crew check repo <name>` (`check project`, its pre-8.0
// spelling): prove the repo reproduces from nothing — a fresh checkout of
// its canonical clone through the setup runner, as the target check/<name>.
// Ends the way add worktree does.
func cmdCheck() {
	if len(os.Args) < 4 || (os.Args[2] != "repo" && os.Args[2] != "project") {
		fmt.Fprintf(os.Stderr, "Usage: crew check repo <name> [--pull] [--no-smoke] [--wait] | crew check repo <name> --status\n")
		os.Exit(1)
	}
	if os.Args[2] == "project" {
		oldWordNote("crew check project", "crew check repo")
	}
	name := os.Args[3]
	if rest, status := extractFlag(os.Args[4:], "--status"); status {
		if len(rest) > 0 {
			fmt.Fprintf(os.Stderr, "Error: --status takes nothing else, got '%s'\n", rest[0])
			os.Exit(1)
		}
		if project.Get(name) == nil {
			fmt.Fprintf(os.Stderr, "Error: repo '%s' not found\n", name)
			os.Exit(1)
		}
		doc := checkStatusDoc(name, workspace.InspectCheck(name))
		if jsonOutput {
			printJSON(doc)
			return
		}
		fmt.Println(checkStatusLine(doc, time.Now()))
		return
	}
	f := parseSetupFlags(os.Args[4:], false)
	p := project.Get(name)
	if p == nil {
		fmt.Fprintf(os.Stderr, "Error: repo '%s' not found\n", name)
		os.Exit(1)
	}
	// StartCheck refuses this too; asking first spares the base fetch.
	if ref := workspace.CheckRef(name); workspace.SetupRunning(ref) {
		fmt.Fprintf(os.Stderr, "Error: %v\n", workspace.SetupRunningError(ref))
		os.Exit(1)
	}
	printBases([]workspace.WorkspaceProject{{Name: name}}, f.pull,
		fmt.Sprintf("crew check repo %s --pull fast-forwards the local base first.", name))
	fmt.Fprintln(human)
	if err := workspace.StartCheck(name, workspace.CheckoutOptions{Install: true, Smoke: f.smoke}); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	landOn(workspace.CheckRef(name), fmt.Sprintf("Checking %s", name), f.wait)
}

// checkStatus is crew check project <name> --status: a project's check at
// rest — none, running, passed (and whether it smoked), or failed with its
// record — read the one safe way (InspectCheck).
type checkStatus struct {
	Project  string                    `json:"project"`
	State    string                    `json:"state"`
	Verdict  workspace.Verdict         `json:"verdict,omitempty"`
	At       *time.Time                `json:"at,omitempty"`
	Smoked   bool                      `json:"smoked"`
	Health   *workspace.Health         `json:"health"`
	Projects []workspace.ProjectStatus `json:"projects"`
}

// checkStatusDoc shapes InspectCheck's reading. Pure.
func checkStatusDoc(name string, info workspace.CheckInfo) checkStatus {
	doc := checkStatus{Project: name, State: info.State.String(), Smoked: info.Smoked, Health: info.Health, Projects: []workspace.ProjectStatus{}}
	if !info.At.IsZero() {
		at := info.At
		doc.At = &at
	}
	if info.Status != nil {
		doc.Projects = statusProjects(*info.Status)
	}
	switch info.State {
	case workspace.CheckPassed:
		doc.Verdict = workspace.VerdictPassed
		if info.Status != nil {
			doc.Verdict = workspace.VerdictFor(*info.Status, info.Smoked)
		}
	case workspace.CheckFailed:
		doc.Verdict = workspace.VerdictFailed
	}
	return doc
}

// checkStatusLine is the text form: project, state, verdict, when. Pure.
func checkStatusLine(d checkStatus, now time.Time) string {
	cols := []string{d.Project, d.State}
	if d.Verdict != workspace.VerdictNone && string(d.Verdict) != d.State {
		cols = append(cols, string(d.Verdict))
	}
	if d.At != nil {
		cols = append(cols, workspace.AgoAt(*d.At, now))
	}
	if d.Health != nil {
		cols = append(cols, d.Health.Summary())
	}
	return strings.Join(cols, "\t")
}

// worktreeRow is one line of crew ls worktrees: the size column only when
// asked for, then "dev" or "installing", then the recorded failure, so a
// healthy layout without --size is unchanged.
func worktreeRow(ref, path string, sizeBytes int64, withSize, running, installing bool, health string) string {
	cols := []string{ref, path}
	if withSize {
		cols = append(cols, app.FormatBytes(sizeBytes))
	}
	switch {
	case running:
		cols = append(cols, "dev")
	case installing:
		cols = append(cols, "installing")
	default:
		cols = append(cols, "")
	}
	if health != "" {
		cols = append(cols, health)
	}
	return strings.Join(cols, "\t")
}

func cmdAddBinding() {
	if len(os.Args) < 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew add binding <repo>[/<server>] --var=<VAR> --url=<proj>[/<server>]\n")
		fmt.Fprintf(os.Stderr, "       crew add binding <project>[/<server>] --var=<VAR> --value=<template>\n")
		fmt.Fprintf(os.Stderr, "       crew add binding <project>[/<server>] --scan [--apply]\n")
		os.Exit(1)
	}

	owner := mustBindingOwner(os.Args[3])
	a, err := parseBindingArgs(os.Args[4:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	if a.scan {
		runBindingScan(owner, a.apply)
		return
	}

	value, err := bindingValue(a.url, a.host, a.port, a.value)
	if a.dryRun {
		runBindingDryRun(owner, project.Binding{Var: a.varName, Value: value, Server: owner.Target.Server}, err)
		return
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if a.varName == "" {
		fmt.Fprintf(os.Stderr, "Error: --var is required\n")
		os.Exit(1)
	}

	if err := project.AddBinding(owner.Target.Project, project.Binding{Var: a.varName, Value: value, Server: owner.Target.Server}); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Bound %s for %s to %s\n", a.varName, owner.Target, value)
}

// bindingArgs is what the flags of `crew add binding` say.
type bindingArgs struct {
	varName, value, url, host, port string
	scan, apply, dryRun             bool
}

func parseBindingArgs(args []string) (bindingArgs, error) {
	var a bindingArgs
	for _, arg := range args {
		switch {
		case arg == "--scan":
			a.scan = true
		case arg == "--apply":
			a.apply = true
		case arg == "--dry-run":
			a.dryRun = true
		case strings.HasPrefix(arg, "--var="):
			a.varName = strings.TrimPrefix(arg, "--var=")
		case strings.HasPrefix(arg, "--value="):
			a.value = strings.TrimPrefix(arg, "--value=")
		case strings.HasPrefix(arg, "--url="):
			a.url = strings.TrimPrefix(arg, "--url=")
		case strings.HasPrefix(arg, "--port="):
			a.port = strings.TrimPrefix(arg, "--port=")
		case strings.HasPrefix(arg, "--host="):
			a.host = strings.TrimPrefix(arg, "--host=")
		default:
			return a, fmt.Errorf("unknown flag '%s'", arg)
		}
	}
	return a, nil
}

// bindingOwner is the `<project>[/<server>]` a binding belongs to, resolved
// once: the project, the target, and the server's dir for a scoped scan.
type bindingOwner struct {
	Proj   *project.Project
	Target dev.ProjectServer
	Dir    string
}

// mustBindingOwner: the project must be in the pool and, for a scoped
// owner, the server one of its dev servers — what add and scan need. A
// removal takes mustBindingProject instead: a scope whose server is gone
// must still be removable.
func mustBindingOwner(arg string) bindingOwner {
	owner := mustBindingProject(arg)
	if owner.Target.Server != "" {
		ds, err := project.FindServer(owner.Proj.Name, owner.Proj.DevServers, owner.Target.Server)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(1)
		}
		owner.Dir = ds.Dir
	}
	return owner
}

// mustBindingProject parses `<project>[/<server>]` and finds the project;
// the server is taken as written.
func mustBindingProject(arg string) bindingOwner {
	target, err := dev.ParseTarget(arg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	p := project.Get(target.Project)
	if p == nil {
		fmt.Fprintf(os.Stderr, "Error: project '%s' not found\n", target.Project)
		os.Exit(1)
	}
	return bindingOwner{Proj: p, Target: dev.ProjectServer{Project: target.Project, Server: target.Server}}
}

// bindingValue turns the --url/--host/--port shorthands, or --value, into the
// template to store. Exactly one may be given; the shorthands take a bare
// "proj[/server]" and spell the token through dev.TokenFor.
func bindingValue(url, host, port, value string) (string, error) {
	given := 0
	for _, s := range []string{url, host, port, value} {
		if s != "" {
			given++
		}
	}
	if given != 1 {
		return "", fmt.Errorf("give one of --url, --host, --port or --value")
	}
	if value != "" {
		return value, nil
	}
	arg, accessor := url, dev.AccessorURL
	switch {
	case host != "":
		arg, accessor = host, dev.AccessorHost
	case port != "":
		arg, accessor = port, dev.AccessorPort
	}
	target, err := dev.ParseTarget(arg)
	if err != nil {
		return "", fmt.Errorf("--%s=%s: %w", accessor, arg, err)
	}
	return dev.TokenFor(target, accessor), nil
}

func cmdRmBinding() {
	if len(os.Args) < 5 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm binding <repo>[/<server>] <var>\n")
		os.Exit(1)
	}

	owner, varName := mustBindingProject(os.Args[3]), os.Args[4]
	if err := project.RemoveBinding(owner.Target.Project, dev.BindingKey{Var: varName, Server: owner.Target.Server}); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Removed binding %s from %s%s\n", varName, owner.Target, stillBoundNote(owner.Proj.Bindings, varName, owner.Target.Server))
}

// stillBoundNote says which other scopes still bind the var once one was
// removed from these (pre-removal) bindings, so a bare removal is not
// mistaken for a full one. Pure.
func stillBoundNote(bindings []project.Binding, varName, removedServer string) string {
	var left []string
	for _, b := range bindings {
		if b.Var != varName || b.Server == removedServer {
			continue
		}
		if b.Server == "" {
			left = append(left, "all servers")
		} else {
			left = append(left, b.Server)
		}
	}
	if len(left) == 0 {
		return ""
	}
	return " (still bound for " + strings.Join(left, ", ") + ")"
}

func cmdLsBindings() {
	if len(os.Args) < 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew ls bindings <repo> [--check=<project>/<workstream>] [--preview]\n")
		os.Exit(1)
	}

	projName := os.Args[3]
	checkRef, preview := "", false
	for _, arg := range os.Args[4:] {
		switch {
		case strings.HasPrefix(arg, "--check="):
			checkRef = strings.TrimPrefix(arg, "--check=")
		case arg == "--preview":
			preview = true
		default:
			fmt.Fprintf(os.Stderr, "Unknown flag '%s'\n", arg)
			os.Exit(1)
		}
	}

	p := project.Get(projName)
	if p == nil {
		fmt.Fprintf(os.Stderr, "Error: project '%s' not found\n", projName)
		os.Exit(1)
	}

	// Without --check the binding is shown as declared; with it, resolved
	// against a real worktree, which is what makes an edge that won't resolve
	// everywhere visible at declaration time instead of at start time.
	resolved := map[dev.BindingKey]dev.Resolution{}
	if checkRef != "" {
		t := mustResolveTarget(checkRef, projName)
		for _, r := range t.Rows {
			resolved[r.Key()] = r
		}
	}

	rows := bindingRows(p.Bindings, resolved)
	if preview {
		printPreviewRows(previewRows(rows, workspace.PreviewBindings(projName, p.Bindings)))
		return
	}
	if jsonOutput {
		printJSON(rows)
		return
	}
	for _, row := range rows {
		fmt.Println(row.line())
	}
}

// bindingRow is one line of crew ls bindings. Server is always present —
// "" for project-wide — so a reader sees one shape whatever the project.
type bindingRow struct {
	Var    string `json:"var"`
	Server string `json:"server"`
	Value  string `json:"value"`
	Result string `json:"result,omitempty"`
}

// bindingRows pairs each binding with its resolution, by identity: a
// project-wide and a scoped binding on one var each get their own. Pure.
func bindingRows(bindings []project.Binding, resolved map[dev.BindingKey]dev.Resolution) []bindingRow {
	out := []bindingRow{}
	for _, b := range bindings {
		row := bindingRow{Var: b.Var, Server: b.Server, Value: b.Value}
		if r, ok := resolved[b.Key()]; ok {
			row.Result = bindingResult(r)
		}
		out = append(out, row)
	}
	return out
}

// line is the tab-separated row: var, server or "-", template, and the
// resolved value when a --check ref was given.
func (r bindingRow) line() string {
	server := r.Server
	if server == "" {
		server = "-"
	}
	s := r.Var + "\t" + server + "\t" + r.Value
	if r.Result != "" {
		s += "\t" + r.Result
	}
	return s
}

func bindingResult(r dev.Resolution) string {
	if r.Resolved() {
		return r.Value
	}
	return "left alone — " + r.Detail
}

// runBindingScan reads a project's env files and proposes bindings for the
// values already pointing at ports crew allocates.
//
// This is what a project with no bindings should see first: the work is mostly
// done by the time you look, so setup is confirming what crew found rather
// than declaring six edges by hand.
func runBindingScan(owner bindingOwner, apply bool) {
	projName, p := owner.Target.Project, owner.Proj

	// A scoped scan reads the server's own dir in every checkout — that dir
	// alone; the root is what the bare scan reads.
	subdir := owner.Dir
	dirs := workspace.ProjectCheckouts(projName)
	proposals := dev.ProposeBindings(project.ScanEnv(dirs, subdir), project.ConfiguredPorts())

	declared := project.BoundFor(p.Bindings, owner.Target.Server)

	// One row per proposal, decided before anything prints, so the JSON and
	// text forms cannot drift.
	var add func(dev.Proposal) error
	if apply {
		add = func(prop dev.Proposal) error {
			return project.AddBinding(projName, project.Binding{Var: prop.Var, Value: prop.Template, Server: owner.Target.Server})
		}
	}
	rows := scanRows(proposals, declared, add)
	applied := 0
	for _, r := range rows {
		if r.Status == "added" {
			applied++
		}
	}

	if jsonOutput {
		printJSON(rows)
		return
	}
	where := projName
	if subdir != "" {
		where = owner.Target.String() + " (" + subdir + ")"
	}
	if len(rows) == 0 {
		fmt.Printf("Scanned %s of %s — nothing in their env files points at a port crew allocates.\n", words.Count(len(dirs), "checkout"), where)
		return
	}
	fmt.Printf("Scanned %s of %s\n\n", words.Count(len(dirs), "checkout"), where)
	for _, r := range rows {
		switch r.Status {
		case "already bound":
			fmt.Printf("  · %-22s %-24s already bound\n", r.Var, r.Value)
		case "ambiguous":
			fmt.Printf("  ? %-22s %-24s %s\n", r.Var, r.Value, r.Detail)
		case "failed":
			fmt.Printf("  ! %-22s %s\n", r.Var, r.Detail)
		default:
			fmt.Printf("  ✓ %-22s %-24s → %s\n", r.Var, r.Value, r.Template)
		}
	}

	if apply {
		fmt.Printf("\nAdded %s to %s.\n", words.Count(applied, "binding"), owner.Target)
		return
	}
	fmt.Printf("\nRe-run with --apply to add these, or pick them one by one on crew's page (run crew).\n")
}

// scanRow is one crew add binding --scan row.
type scanRow struct {
	Var      string `json:"var"`
	Value    string `json:"value"`
	Port     int    `json:"port,omitempty"`
	Template string `json:"template,omitempty"`
	Status   string `json:"status"` // already bound | ambiguous | proposed | added | failed
	Detail   string `json:"detail,omitempty"`
}

// scanRows decides each proposal: bound already, ambiguous, or proposed —
// or, with add (--apply), added or failed. Pure given add.
func scanRows(proposals []dev.Proposal, declared map[string]bool, add func(dev.Proposal) error) []scanRow {
	rows := make([]scanRow, 0, len(proposals))
	for _, prop := range proposals {
		row := scanRow{Var: prop.Var, Value: prop.Value, Port: prop.Port, Template: prop.Template}
		switch {
		case declared[prop.Var]:
			row.Status = "already bound"
		case prop.Ambiguous:
			row.Status, row.Detail = "ambiguous", fmt.Sprintf("two projects configured on :%d — pick one by hand", prop.Port)
		case add != nil:
			if err := add(prop); err != nil {
				row.Status, row.Detail = "failed", err.Error()
			} else {
				row.Status = "added"
			}
		default:
			row.Status = "proposed"
		}
		rows = append(rows, row)
	}
	return rows
}

// Overrides are the top precedence rung; a worktree pins a variable and the
// binding is ignored there. `crew add override` is also the acknowledgement
// for a binding that legitimately never resolves in one worktree — it stops
// printing as an anomaly on every start.
func cmdAddOverride() {
	if len(os.Args) < 5 {
		fmt.Fprintf(os.Stderr, "Usage: crew add override <project>/<workstream> <VAR>=<value>\n")
		fmt.Fprintf(os.Stderr, "       crew add override <workspace>/<worktree> <project>.<VAR>=<value>\n")
		os.Exit(1)
	}

	res := mustResolve(os.Args[3])
	key, value, found := strings.Cut(os.Args[4], "=")
	if !found || key == "" {
		fmt.Fprintf(os.Stderr, "Error: expected <VAR>=<value>, got '%s'\n", os.Args[4])
		os.Exit(1)
	}

	if err := workspace.SetOverride(res.Ref, key, value); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Override %s in %s\n", key, res.Ref)
}

func cmdRmOverride() {
	if len(os.Args) < 5 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm override <project>/<workstream> <VAR>\n")
		os.Exit(1)
	}

	res := mustResolve(os.Args[3])
	if _, ok := res.Overrides[os.Args[4]]; !ok {
		fmt.Fprintf(os.Stderr, "Error: %s has no override for %s\n", res.Ref, os.Args[4])
		os.Exit(1)
	}
	if err := workspace.ClearOverride(res.Ref, os.Args[4]); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Removed override %s from %s\n", os.Args[4], res.Ref)
}

func cmdLsOverrides() {
	if len(os.Args) < 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew ls overrides <project>/<workstream>\n")
		os.Exit(1)
	}

	res := mustResolve(os.Args[3])
	if jsonOutput {
		printJSON(overridesDoc(res.Overrides))
		return
	}
	keys := make([]string, 0, len(res.Overrides))
	for k := range res.Overrides {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		fmt.Printf("%s\t%s\n", k, res.Overrides[k])
	}
}

// overridesDoc is what ls overrides --json prints: none set is {}, never null, so a reader can tell
// "nothing set" from "no answer".
func overridesDoc(overrides map[string]string) map[string]string {
	if overrides == nil {
		return map[string]string{}
	}

	return overrides
}

// cmdRename is crew rename worktree <ws>/<wt> <new-name>; the rules are
// workspace.RenameWorktree's. Synchronous, so no --wait.
func cmdRename() {
	from, newName, err := parseRenameArgs(os.Args[2:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\nUsage: crew rename worktree <workspace>/<worktree> <new-name>\n", err)
		os.Exit(1)
	}
	from = mustResolve(from.String()).Ref
	to, warnings, err := workspace.RenameWorktree(from, newName)
	switch {
	case errors.Is(err, workspace.ErrServersRunning):
		fmt.Fprintf(os.Stderr, "Error: %s's servers are running — they hold the old paths. crew dev stop %s first.\n", from, from)
		os.Exit(1)
	case errors.Is(err, workspace.ErrSetupRunning):
		fmt.Fprintf(os.Stderr, "Error: %s is still installing — crew setup status %s, then rename.\n", from, from)
		os.Exit(1)
	case err != nil:
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if remoteReportsOwed() {
		warnings = append(warnings, remoteReportsLine(from, to))
	}
	if jsonOutput {
		printJSON(renameDoc(from, to, warnings))
		return
	}
	fmt.Printf("Renamed %s → %s\n", from, to)
	for _, w := range warnings {
		fmt.Fprintf(human, "! %s\n", w)
	}
	fmt.Fprintf(human, "shells, editors and agents opened on the old paths still hold them — crew claude %s / crew edit %s reopen on the new ones\n", to, to)
	fmt.Fprintf(human, "crew verify %s re-checks it if anything baked the old path\n", to)
}

// remoteRunning is whether this machine runs the remote daemon now. A var
// so tests decide.
var remoteRunning = voice.RemoteRunning

// isRemote is whether this machine is, or may be, a remote a main drives:
// its daemon runs, or its folder (~/.crew/voiceos/remote/) is here — a
// lasting sign that outlives a stopped daemon. A laptop that tried remote
// once warns too; the line says "may".
func isRemote() bool {
	if remoteRunning() {
		return true
	}
	info, err := os.Stat(voice.RemoteDir())
	return err == nil && info.IsDir()
}

// remoteReportsOwed is when a rename warns about other machines' tasks: a
// main with machines listed (a remote's tasks may report to the old name) or
// a remote a main drives (the main's tasks may name it). crew cannot see or
// rewrite another machine's records, so it says so rather than guess; a
// machine list it cannot read may list some, so it warns.
func remoteReportsOwed() bool {
	if isRemote() {
		return true
	}
	machines, err := voice.ReadMachines()
	if err != nil {
		debug.Log("voice", "rename: machines not read, warning anyway: %v", err)
		return true
	}
	return len(machines) > 0
}

// remoteReportsLine is what a rename says then. Pure.
func remoteReportsLine(from, to workspace.Ref) string {
	return fmt.Sprintf("tasks on other machines may report to %s and are not updated — their reports go to the old name; ask there for anything they owe %s", from, to)
}

// parseRenameArgs reads `worktree <ws>[/<wt>] <new-name>`: the one noun
// there is, the ref (bare when the workspace has one worktree), the name.
// Pure.
func parseRenameArgs(args []string) (workspace.Ref, string, error) {
	if len(args) == 0 || (args[0] != "worktree" && args[0] != "workstream") {
		what := "nothing"
		if len(args) > 0 {
			what = "'" + args[0] + "'"
		}
		return workspace.Ref{}, "", fmt.Errorf("crew rename takes 'workstream', not %s — crew rename workstream <project>/<workstream> <new-name>", what)
	}
	if len(args) < 3 {
		return workspace.Ref{}, "", errors.New("a worktree and its new name are needed")
	}
	if len(args) > 3 {
		return workspace.Ref{}, "", fmt.Errorf("unexpected argument '%s'", args[3])
	}
	ref, err := workspace.ParseRef(args[1])
	if err != nil {
		return workspace.Ref{}, "", err
	}
	return ref, args[2], nil
}

// renameOut is crew rename worktree --json.
type renameOut struct {
	From     string   `json:"from"`
	To       string   `json:"to"`
	Warnings []string `json:"warnings"`
}

func renameDoc(from, to workspace.Ref, warnings []string) renameOut {
	if warnings == nil {
		warnings = []string{}
	}
	return renameOut{From: from.String(), To: to.String(), Warnings: warnings}
}

// worktreeOut is one crew ls worktrees --json row. The server parses it; the
// golden file voiceos/testdata/ls-worktrees.json pins the shape both sides use.
type worktreeOut struct {
	Ref        string `json:"ref"`
	Path       string `json:"path"`
	DevRunning bool   `json:"dev_running"`
	// Installing: setup runners are alive on it — crew setup status.
	Installing bool              `json:"installing"`
	SizeBytes  int64             `json:"size_bytes,omitempty"`
	Health     string            `json:"health,omitempty"`
	Issues     []workspace.Issue `json:"issues,omitempty"`
}

// withHealth adds what is recorded: the summary and every issue. Pure.
func withHealth(row worktreeOut, h *workspace.Health) worktreeOut {
	row.Health = h.Summary()
	if h != nil {
		row.Issues = h.Issues
	}
	return row
}

// worktreeJSONRow is the identity part of a crew ls worktrees --json row;
// health and size are added by the caller.
func worktreeJSONRow(ref workspace.Ref, devRunning, installing bool) worktreeOut {
	return worktreeOut{Ref: ref.String(), Path: workspace.WorktreeDir(ref), DevRunning: devRunning, Installing: installing}
}
