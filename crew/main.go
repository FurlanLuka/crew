package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	osexec "os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/FurlanLuka/crew/crew/internal/app"
	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/help"
	"github.com/FurlanLuka/crew/crew/internal/housekeeping"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/release"
	"github.com/FurlanLuka/crew/crew/internal/voice"
	"github.com/FurlanLuka/crew/crew/internal/words"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

var Version = "dev"

// jsonOutput is set once at startup from the global --json flag and read by
// list/show commands to emit JSON instead of tab-separated output.
var jsonOutput bool

// human is where progress and narration go: stdout normally, stderr under
// --json so the document on stdout stays parseable.
var human io.Writer = os.Stdout

// parseIntFlag reads a flag value strictly: Sscanf's %d would take "30x0"
// as 30. positive rejects zero and below for counts (--tail, --lines). Pure.
func parseIntFlag(raw string, positive bool) (int, error) {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || (positive && n <= 0) {
		what := "a number"
		if positive {
			what = "a positive number"
		}
		return 0, fmt.Errorf("needs %s, got '%s'", what, raw)
	}
	return n, nil
}

// intFlag is parseIntFlag for a command: the message names the flag and
// the process ends, the way every other bad argument ends.
func intFlag(name, raw string, positive bool) int {
	n, err := parseIntFlag(raw, positive)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %s %v\n", name, err)
		os.Exit(1)
	}
	return n
}

// extractFlag returns args with all occurrences of flag removed, plus whether
// it was present.
// extractFlag pulls a global flag out of argv wherever it appears.
//
// It stops at "--": everything after that belongs to a child process (see
// `crew run`), so `crew run ws/wt proj -- node --json` has to leave the child's
// flag alone rather than eating it and switching crew to JSON output.
func extractFlag(args []string, flag string) ([]string, bool) {
	out := make([]string, 0, len(args))
	found := false
	for i, a := range args {
		if a == "--" {
			out = append(out, args[i:]...)
			break
		}
		if a == flag {
			found = true
			continue
		}
		out = append(out, a)
	}
	return out, found
}

func printJSON(v any) {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(string(data))
}

func main() {
	config.Init()

	// Strip the global --json flag before computing cmd so it works in any
	// position and is not rejected by strict per-command arg parsers.
	os.Args, jsonOutput = extractFlag(os.Args, "--json")
	if jsonOutput {
		human = os.Stderr
	}

	cmd := ""
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}

	housekeeping.SweepOnStart(os.Args[1:])
	voice.BeforeLaunch = migrateBeforeLaunch
	migrateInline(os.Args[1:])
	workspace.PromptExtras = discordPromptExtras
	checkRequirementsOnStart(os.Args[1:])

	// Check for updates in background (skip for dev builds and update command)
	var updateCh chan string
	if !release.IsDevBuild(Version) && cmd != "update" {
		updateCh = make(chan string, 1)
		// Only a newer release is news: a cache from before the last update must not offer a downgrade.
		newer := func(latest string) string {
			if release.IsNewer(latest, Version) {
				return latest
			}
			return ""
		}
		cached, due := release.StartUpdateCheck(time.Now())
		if due {
			go func() { updateCh <- newer(release.FinishUpdateCheck(time.Now())) }()
		} else {
			updateCh <- newer(cached)
		}
	}
	defer func() {
		if updateCh == nil {
			return
		}
		select {
		case latest := <-updateCh:
			if latest != "" {
				fmt.Fprintf(os.Stderr, "\nUpdate available: v%s → v%s (run 'crew update')\n", Version, latest)
			}
		default:
		}
	}()

	switch cmd {
	case "--version", "-v":
		fmt.Println("crew " + Version)
		return

	case "config":
		// The settings TUI is gone; bare config is what it showed.
		if len(os.Args) == 2 {
			os.Args = append(os.Args, "show")
		}
		cmdConfig()
		return

	case "workspace", "project":
		cmdRemovedTUI(cmd)
		return

	case "add":
		cmdAdd()
		return

	case "ls":
		cmdLs()
		return

	case "chat":
		cmdChat()
		return

	case "ps":
		cmdPs()
		return

	case "kill":
		cmdKill()
		return

	case "start":
		cmdStart()
		return

	case "env":
		cmdEnv()
		return

	case "run":
		cmdRun()
		return

	case "migrate":
		cmdMigrate()
		return

	case "task":
		cmdTask()
		return

	case "tool":
		cmdTool()
		return

	case "backup":
		cmdBackup()
		return

	case "restore":
		cmdRestore()
		return

	case "_restore":
		cmdRestoreRun()
		return

	case "export":
		cmdExport()
		return

	case "import":
		cmdImport()
		return

	case "uninstall":
		cmdUninstall()
		return

	case "setup":
		cmdSetup()
		return

	case "check":
		cmdCheck()
		return

	case "_setup":
		cmdSetupRunner()
		return

	case "dev":
		cmdDev()
		return

	case "debug":
		cmdDebug()
		return

	case "launch":
		cmdLaunch()
		return

	case "duplicate":
		cmdDuplicate()
		return

	case "rename":
		cmdRename()
		return

	case "rm":
		cmdRm()
		return

	case "code":
		cmdCode()
		return

	case "open":
		cmdOpen()
		return

	case "claude":
		cmdClaude()
		return

	case "verify":
		cmdVerify()
		return

	case "fix":
		cmdFix()
		return

	case "edit":
		cmdEdit()
		return

	case "trash":
		cmdTrash()
		return

	case "clean":
		cmdClean()
		return

	case "doctor":
		cmdDoctor()
		return

	case "show":
		cmdShow()
		return

	case "server":
		cmdServer()
		return

	case "voice":
		cmdVoiceAlias()
		return

	case "update":
		cmdUpdate()
		return

	case "help":
		help.Run(os.Args[2:], jsonOutput)
		return

	case "", "--no-open":
		cmdBare(os.Args[1:])
		return

	default:
		// Try as workspace/worktree ref shortcut (launch directly)
		if ref, err := workspace.ParseRef(cmd); err == nil && workspace.Addressable(ref) {
			openWorktreePage(mustResolve(ref.String()).Ref)
		} else {
			fmt.Fprintf(os.Stderr, "Unknown command '%s'. Run 'crew help' for usage.\n", cmd)
			os.Exit(1)
		}
	}
}

// configureInBrowser is what the removed TUI entry points say after their
// table: configuration happens on crew's page now.
const configureInBrowser = "configure in the browser: run crew"

// cmdRemovedTUI is crew workspace / crew project: the TUIs that lived there
// are the web's Set up now; the words keep a non-interactive meaning — the
// table, and where to configure.
func cmdRemovedTUI(cmd string) {
	if cmd == "workspace" {
		cmdLsWorkspaces()
	} else {
		cmdLsProjects()
	}
	fmt.Fprintln(human, configureInBrowser)
}

func runTUI(page app.Page) {
	a := app.New(page)
	p := tea.NewProgram(a, tea.WithAltScreen(), tea.WithMouseCellMotion())
	m, err := p.Run()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if final, ok := m.(app.App); ok && final.ExitOutput != "" {
		fmt.Println(final.ExitOutput)
	}
}

// mustResolve turns a "<workspace>[/<worktree>]" argument into a resolved
// worktree, or exits with the parse/lookup error. Every command taking a
// workspace argument goes through here so the "which worktree did you mean"
// message is written once.
func mustResolve(arg string) *workspace.Resolved {
	ref, err := workspace.ParseRef(arg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	res, err := workspace.Resolve(ref)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	return res
}

func cmdLs() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew ls [workstreams|repos|bindings|overrides|bases|backups]\n")
		os.Exit(1)
	}

	switch os.Args[2] {
	case "projects", "repos":
		if os.Args[2] == "projects" {
			oldWordNote("crew ls projects", "crew ls repos")
		}
		cmdLsProjects()
	case "workstreams":
		cmdLsWorkstreams()
	case "backups":
		cmdLsBackups()
	case "workspaces":
		cmdLsWorkspaces()
	case "worktrees":
		cmdLsWorktrees()
	case "bindings":
		cmdLsBindings()
	case "overrides":
		cmdLsOverrides()
	case "bases":
		cmdLsBases()
	case "chats":
		cmdLsChats()
	default:
		fmt.Fprintf(os.Stderr, "Unknown ls target '%s'.\nUsage: crew ls [workstreams|repos|bindings|overrides|bases|backups]\n", os.Args[2])
		os.Exit(1)
	}
}

func cmdLsProjects() {
	projects, err := project.List()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	out := projectRows(projects, project.RemoteOf)
	if jsonOutput {
		printJSON(out)
		return
	}
	for _, p := range out {
		fmt.Println(projectLine(p.Project, p.Remote))
	}
}

// projectOut is one crew ls projects --json row: the whole pool record and
// its remote — read off each checkout, one git call per row, which a list
// can afford; it is the project's identity and the export's.
type projectOut struct {
	project.Project
	Remote string `json:"remote"`
}

// projectRows pairs each project with its remote; never null. Pure given
// remoteOf.
func projectRows(projects []project.Project, remoteOf func(project.Project) string) []projectOut {
	out := []projectOut{}
	for _, p := range projects {
		out = append(out, projectOut{Project: p, Remote: remoteOf(p)})
	}
	return out
}

// projectLine is one row of crew ls projects: name, path, remote or "-".
func projectLine(p project.Project, remote string) string {
	if remote == "" {
		remote = "-"
	}
	return p.Name + "\t" + p.Path + "\t" + remote
}

func cmdLsWorkspaces() {
	names, err := workspace.List()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	pool, err := project.List()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	out := []workspaceOut{}
	for _, name := range names {
		// The pre-8.0 lists never showed chats here: crew ls chats has them.
		if name == workspace.ChatProject {
			continue
		}
		ws, err := workspace.Load(name)
		if err != nil {
			continue
		}
		out = append(out, workspaceRow(ws, pool, func(ref workspace.Ref) bool { return dev.Running(ref.Slug()) }))
	}

	if jsonOutput {
		printJSON(out)
		return
	}
	for _, w := range out {
		fmt.Printf("%s\t%s\t%s\n", w.Name, words.Count(w.ProjectCount, "project"), strings.Join(w.Worktrees, ","))
	}
}

// workspaceOut is one crew ls workspaces --json row: its members with
// their mode, its worktrees, and the binding wires between its members —
// which resolve inside the workspace and which point at a project it lacks.
type workspaceOut struct {
	Name         string                  `json:"name"`
	ProjectCount int                     `json:"project_count"`
	Projects     []memberOut             `json:"projects"`
	Worktrees    []string                `json:"worktrees"`
	DevRunning   bool                    `json:"dev_running"`
	Wires        []workspace.BindingWire `json:"wires"`
}

type memberOut struct {
	Name string `json:"name"`
	Mode string `json:"mode"`
}

// workspaceRow builds the row; running is asked per worktree. Pure given it.
func workspaceRow(ws *workspace.Workspace, pool []project.Project, running func(workspace.Ref) bool) workspaceOut {
	members := ws.AllMembers()
	row := workspaceOut{Name: ws.Name, ProjectCount: len(members), Projects: []memberOut{}, Worktrees: []string{}, Wires: workspace.MemberWires(pool, members)}
	for _, wp := range members {
		row.Projects = append(row.Projects, memberOut{Name: wp.Name, Mode: workspace.ModeLabel(wp.Mode)})
	}
	for _, ref := range workspace.Refs(ws) {
		row.Worktrees = append(row.Worktrees, ref.Worktree)
		if running(ref) {
			row.DevRunning = true
		}
	}
	return row
}

func cmdOpen() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew open <project>\n")
		os.Exit(1)
	}

	requireTerminal("open", "crew show <ref> prints every checkout's path")
	res := mustResolve(os.Args[2])

	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/sh"
	}
	shellPath, err := osexec.LookPath(shell)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: shell not found: %v\n", err)
		os.Exit(1)
	}

	dir := res.Dir
	if err := os.Chdir(dir); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	debug.Log("open", "exec %s in %s", shellPath, dir)
	if err := syscall.Exec(shellPath, []string{shell}, os.Environ()); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
}

func cmdCode() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew code <project>[/<workstream>]\n")
		os.Exit(1)
	}

	wsName := os.Args[2]

	settings := config.LoadSettings()
	if settings.SSHHost == "" {
		fmt.Fprintf(os.Stderr, "Error: ssh_host not configured\nSet it in %s:\n  {\"ssh_host\": \"your-host-alias\"}\n", config.SettingsFilePath())
		os.Exit(1)
	}

	links, err := workspace.EditorLinks(mustResolve(wsName), settings.SSHHost)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Print(links)
}

func cmdShow() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew show <project>\n")
		os.Exit(1)
	}

	out := showRows(mustResolve(os.Args[2]))
	if jsonOutput {
		printJSON(out)
		return
	}
	for _, p := range out {
		fmt.Printf("%s\t%s\t%s\n", p.Name, p.Path, p.Mode)
	}
}

// wsProjectOut is one crew show row: the member, where it is in this
// worktree, how it got there.
type wsProjectOut struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Mode string `json:"mode"`
}

// showRows is crew show's table. Pure.
func showRows(res *workspace.Resolved) []wsProjectOut {
	out := []wsProjectOut{}
	for _, p := range res.Projects {
		mode := workspace.ModeWorktree
		if p.Direct {
			mode = workspace.ModeDirect
		}
		out = append(out, wsProjectOut{Name: p.Name, Path: p.Path, Mode: mode})
	}
	return out
}

func cmdStart() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew start <project>\n")
		os.Exit(1)
	}

	wsName := os.Args[2]

	prompt, err := workspace.GeneratePrompt(mustResolve(wsName))
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	fmt.Print(prompt)
}

// cmdDuplicate copies a worktree within its workspace. This is what
// duplicating a workspace was actually being used for — a second working copy
// of the same projects — and a worktree is now the thing that is.
func cmdDuplicate() {
	if len(os.Args) < 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew duplicate <project>[/<workstream>] <new-workstream> [--no-install] [--no-smoke] [--wait]\n")
		os.Exit(1)
	}

	src := mustResolve(os.Args[2]).Ref
	newName := os.Args[3]

	f := parseSetupFlags(os.Args[4:], false)
	fmt.Fprintf(human, "Duplicating %s → %s/%s\n", src, src.Workspace, newName)
	if err := workspace.DuplicateWorktree(src, newName, f.checkoutOptions()); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	dst := workspace.Ref{Workspace: src.Workspace, Worktree: newName}
	landOn(dst, fmt.Sprintf("Duplicated %s → %s", src, dst), f.wait)
}

func cmdRm() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm <project> | crew rm workstream <project>/<name> | crew rm repo <project>/<workstream> <repo> | crew rm project <name>\n")
		os.Exit(1)
	}

	switch os.Args[2] {
	case "project", "repo":
		if os.Args[2] == "repo" && len(os.Args) > 3 && strings.Contains(os.Args[3], "/") {
			cmdRmRepo()
			return
		}
		if os.Args[2] == "project" {
			oldWordNote("crew rm project <name>", "crew rm repo <name>")
			if len(os.Args) > 3 {
				if err := rmProjectAmbiguity(os.Args[3]); err != nil {
					fmt.Fprintf(os.Stderr, "Error: %v\n", err)
					os.Exit(1)
				}
			}
		}
		cmdRmProject()
		return
	case "workstream":
		cmdRmWorkstream()
		return
	case "workspace":
		oldWordNote("crew rm workspace <ws> <p>", "crew rm repo <project>/<workstream> <repo>")
		cmdRmWorkspaceProject()
		return
	case "worktree":
		oldWordNote("crew rm worktree", "crew rm workstream")
		cmdRmWorktree()
		return
	case "binding":
		cmdRmBinding()
		return
	case "override":
		cmdRmOverride()
		return
	}

	// Default: remove a whole project, every workstream of it.
	args, dryRun := extractFlag(os.Args, "--dry-run")
	if len(args) != 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm <project> [--dry-run]\n")
		os.Exit(1)
	}
	wsName := args[2]

	if !workspace.Exists(wsName) {
		fmt.Fprintf(os.Stderr, "Error: project '%s' not found\n", wsName)
		os.Exit(1)
	}
	if dryRun {
		printRemovalCost(workspace.WorkspaceRemovalCost(wsName))
		return
	}

	if ws, err := workspace.Load(wsName); err == nil {
		editor := exec.DetectEditor()
		for _, ref := range workspace.Refs(ws) {
			if _, err := os.Stat(workspace.CodeWorkspaceFilePath(ref)); err == nil {
				exec.CloseEditorWindow(exec.EditorProcessName(editor), string(ref.Slug()))
			}
		}
	}

	if err := workspace.Remove(wsName); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	fmt.Printf("Removed project: %s\n", wsName)
}

// rmProjectAmbiguity refuses crew rm project <name> when <name> is a
// project: since 8.0 "project" is the group, and the old spelling removes
// the repo of that name instead — or, with none, nothing the developer
// meant. Each meaning that exists is named so the developer picks.
func rmProjectAmbiguity(name string) error {
	if !workspace.Exists(name) {
		return nil
	}
	if project.Get(name) == nil {
		return fmt.Errorf("'%s' is a project, not a repo — crew rm %s removes the project (every workstream of it)", name, name)
	}
	return fmt.Errorf("'%s' is a project and a repo — crew rm %s removes the project (every workstream of it), crew rm repo %s removes the repo from the pool", name, name, name)
}

func cmdRmProject() {
	name, keep, purge, err := parseRmProjectArgs(os.Args[3:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\nUsage: crew rm project <name> [--keep-clone]\n", err)
		os.Exit(1)
	}
	if purge {
		fmt.Fprintln(human, "--purge is the default now — --keep-clone keeps the clone")
	}
	clone := workspace.TrashClone
	if keep {
		clone = workspace.KeepClone
	}
	r, err := workspace.RemoveFromPool(name, clone)
	if r.Path != "" {
		fmt.Printf("Removed project: %s\n", name)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Fprintln(human, workspace.PoolRemovalLine(r))
}

// parseRmProjectArgs reads `<name> [--keep-clone]`. --purge, the pre-4.0
// spelling of what is now the default, still parses so a script keeps
// working; the caller says so. Pure.
func parseRmProjectArgs(args []string) (name string, keepClone, purge bool, err error) {
	for _, arg := range args {
		switch {
		case arg == "--keep-clone":
			keepClone = true
		case arg == "--purge":
			purge = true
		case strings.HasPrefix(arg, "-"):
			return "", false, false, fmt.Errorf("unknown flag '%s'", arg)
		case name == "":
			name = arg
		default:
			return "", false, false, fmt.Errorf("unexpected argument '%s'", arg)
		}
	}
	if name == "" {
		return "", false, false, errors.New("a project name is needed")
	}
	return name, keepClone, purge, nil
}

func cmdRmWorkspaceProject() {
	args, dryRun := extractFlag(os.Args, "--dry-run")
	if len(args) != 5 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm workspace <workspace> <project> [--dry-run]\n")
		os.Exit(1)
	}
	wsName := args[3]
	projName := args[4]
	if dryRun {
		printRemovalCost(workspace.ProjectRemovalCost(wsName, projName))
		return
	}
	if err := workspace.RemoveProject(wsName, projName); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Removed %s from %s\n", projName, wsName)
}

func cmdAdd() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "Usage: crew add [project|workspace|worktree|binding] ...\n")
		os.Exit(1)
	}

	switch os.Args[2] {
	case "project", "repo":
		if os.Args[2] == "repo" && len(os.Args) > 3 && strings.Contains(os.Args[3], "/") {
			cmdAddRepo()
			return
		}
		if os.Args[2] == "project" {
			oldWordNote("crew add project", "crew add repo")
		}
		cmdAddProject()
	case "workstream":
		cmdAddWorkstream()
	case "workspace":
		oldWordNote("crew add workspace", "crew add workstream <project>/main")
		cmdAddWorkspace()
	case "worktree":
		oldWordNote("crew add worktree", "crew add workstream --like=<ref>")
		cmdAddWorktree()
	case "binding":
		cmdAddBinding()
	case "override":
		cmdAddOverride()
	default:
		fmt.Fprintf(os.Stderr, "Unknown add target '%s'.\nUsage: crew add [workstream|repo|binding|override]\n", os.Args[2])
		os.Exit(1)
	}
}

// addProjectArgs is what crew add project was told; the same command
// registers a new project and updates an existing one.
type addProjectArgs struct {
	name, url, setup string
	hasSetup         bool
	envCmd           string
	hasEnvCmd        bool
	// newPath: --path=<dir> — adopt a checkout you already have (new name),
	// or "the repo moved" (existing name).
	newPath string
	// scan: --scan lists the checkouts on this machine instead.
	scan bool
}

func parseAddProjectArgs(args []string) (addProjectArgs, error) {
	var a addProjectArgs
	if len(args) == 0 {
		return a, errors.New("usage: crew add project <name> <url> | --path=<dir> [--setup=<cmd>] [--env-cmd=<cmd>]")
	}
	if args[0] == "--scan" {
		if len(args) > 1 {
			return a, fmt.Errorf("--scan takes nothing else, got '%s'", args[1])
		}
		a.scan = true
		return a, nil
	}
	a.name = args[0]
	if exec.IsGitURL(args[0]) {
		// crew add project <url>: the repo names the project.
		a.url, a.name = args[0], project.NameFromURL(args[0])
		if a.name == "" {
			return a, fmt.Errorf("no project name in '%s' — crew add project <name> %s", args[0], args[0])
		}
	}
	for _, arg := range args[1:] {
		switch {
		case strings.HasPrefix(arg, "--setup="):
			a.setup, a.hasSetup = strings.TrimPrefix(arg, "--setup="), true
		case strings.HasPrefix(arg, "--env-cmd="):
			a.envCmd, a.hasEnvCmd = strings.TrimPrefix(arg, "--env-cmd="), true
		case strings.HasPrefix(arg, "--path="):
			a.newPath = config.ExpandHome(strings.TrimPrefix(arg, "--path="))
		case strings.HasPrefix(arg, "-"):
			return a, fmt.Errorf("unknown flag '%s'", arg)
		case a.url != "":
			return a, fmt.Errorf("one url at most, got '%s' and '%s'", a.url, arg)
		default:
			a.url = arg
		}
	}
	return a, nil
}

// updatesExisting is the branch for a project already in the pool: only
// --setup, --env-cmd and --path mean anything, and at least one must be given.
func (a addProjectArgs) updatesExisting() error {
	if !a.hasSetup && !a.hasEnvCmd && a.newPath == "" {
		return fmt.Errorf("project '%s' already exists — pass --setup, --env-cmd or --path to change it", a.name)
	}
	return nil
}

func cmdAddProject() {
	a, err := parseAddProjectArgs(os.Args[3:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if a.scan {
		cmdScanCheckouts()
		return
	}
	name := a.name
	existing := project.Get(name)
	path, clone, err := addProjectTarget(a, existing)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if existing != nil {
		lines, err := applyProjectUpdate(a)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(1)
		}
		for _, line := range lines {
			fmt.Println(line)
		}
		return
	}
	if clone {
		fmt.Fprintf(human, "Cloning %s → %s\n", a.url, path)
		if err := exec.Clone(a.url, path); err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(1)
		}
	}
	p := project.Project{Name: name, Path: path, Setup: a.setup, EnvCmd: a.envCmd}
	if err := project.Add(p); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Added project: %s (%s)\n", name, path)
	if steps := workspace.SetupStepsFor(p); len(steps) > 0 {
		fmt.Printf("New checkouts will run: %s\n", exec.StepLine(steps))
	}
}

// addProjectTarget is crew add project's reading of its flags: a URL
// clones (the default), --path adopts, a bare path is refused so "the
// default is a clone" stays true, a URL cannot ride along with --path. The
// rules both entry points share — the name (taken or not: a URL cannot
// update a project, the clone is the fact), the clone dir, the adopted
// directory — are project.NewTarget's. An existing project with --path is
// the update case — the caller's.
func addProjectTarget(a addProjectArgs, existing *project.Project) (path string, clone bool, err error) {
	switch {
	case a.url != "" && !exec.IsGitURL(a.url):
		return "", false, fmt.Errorf("a path is adopted with crew add project %s --path=%s; the default is a git URL", a.name, a.url)
	case a.url == "":
		if existing == nil && a.newPath == "" {
			return "", false, errors.New("usage: crew add project <name> <url> | --path=<dir> [--setup=<cmd>] [--env-cmd=<cmd>]")
		}
		if existing != nil {
			return a.newPath, false, nil
		}
		path, _, err := project.NewTarget(a.name, a.newPath)
		return path, false, err
	case a.newPath != "":
		return "", false, fmt.Errorf("%s: a URL always clones to %s — drop --path to clone it, or drop the URL to adopt %s", a.name, project.ClonePath(a.name), a.newPath)
	}
	return project.NewTarget(a.name, "")
}

// applyProjectUpdate is `crew add project` on a project already in the
// pool: each given flag lands, and the lines say what changed.
func applyProjectUpdate(a addProjectArgs) ([]string, error) {
	if err := a.updatesExisting(); err != nil {
		return nil, err
	}
	var lines []string
	if a.hasSetup {
		if err := project.SetSetup(a.name, a.setup); err != nil {
			return nil, err
		}
		lines = append(lines, fmt.Sprintf("Setup for %s: %s", a.name, a.setup))
	}
	if a.hasEnvCmd {
		if err := project.SetEnvCmd(a.name, a.envCmd); err != nil {
			return nil, err
		}
		lines = append(lines, fmt.Sprintf("Env command for %s: %s", a.name, a.envCmd))
	}
	if a.newPath != "" {
		if err := project.SetPath(a.name, a.newPath); err != nil {
			return nil, err
		}
		// SetPath records the path absolute; say what was recorded.
		path := a.newPath
		if p := project.Get(a.name); p != nil {
			path = p.Path
		}
		lines = append(lines, fmt.Sprintf("Path for %s: %s", a.name, path))
	}
	return lines, nil
}

// parseProjectSpecs reads the project names and the flags that apply to
// the whole call. The pre-4.0 role forms — <project>:<role>, --role= —
// are named in their error so a script written against them learns the
// new shape. Pure.
func parseProjectSpecs(args []string) ([]workspace.ProjectSpec, error) {
	var specs []workspace.ProjectSpec
	direct := false
	for _, arg := range args {
		switch {
		case strings.HasPrefix(arg, "--role="):
			return nil, fmt.Errorf("unknown flag '%s' — roles are gone; write the project name alone", arg)
		case arg == "--direct":
			direct = true
		case strings.HasPrefix(arg, "-"):
			return nil, fmt.Errorf("unknown flag '%s'", arg)
		case strings.Contains(arg, ":"):
			return nil, fmt.Errorf("'%s': roles are gone — write the project name alone", arg)
		default:
			specs = append(specs, workspace.ProjectSpec{Name: arg})
		}
	}
	if direct {
		for i := range specs {
			specs[i].Mode = workspace.ModeDirect
		}
	}
	return specs, nil
}

func cmdAddWorkspace() {
	if len(os.Args) < 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew add workspace <name> [<project> ...] [--direct] [--wait]\n")
		os.Exit(1)
	}
	wsName := os.Args[3]

	if len(os.Args) == 4 {
		if err := workspace.Create(wsName); err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(1)
		}
		fmt.Fprintf(human, "Created workspace: %s\n", wsName)
		return
	}

	args, wait := extractFlag(os.Args[4:], "--wait")
	specs, err := parseProjectSpecs(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	// One command for "workspace with these projects": the create is
	// implied, and a pre-flight failure takes the new workspace back.
	var refs []workspace.Ref
	if workspace.Exists(wsName) {
		refs, err = workspace.AddProjects(wsName, specs, workspace.CheckoutOptions{Install: true, Smoke: true})
	} else {
		var ref workspace.Ref
		ref, _, err = workspace.CreateWith(wsName, specs, workspace.CheckoutOptions{Install: true, Smoke: true})
		if err == nil {
			fmt.Fprintf(human, "Created workspace: %s\n", wsName)
			refs = []workspace.Ref{ref}
		}
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	// One row per project. Added means the member is recorded and its
	// runners are going; with --wait, failed is what they recorded — the
	// member stays, the fix line follows.
	type row struct {
		Project string `json:"project"`
		Outcome string `json:"outcome"` // added | failed
		Mode    string `json:"mode"`
		Detail  string `json:"detail,omitempty"`
	}
	failed := map[string]workspace.Issue{}
	if wait {
		for _, ref := range refs {
			watchSetup(ref)
			if h := recordedHealth(ref); h != nil {
				for _, i := range h.Issues {
					if _, seen := failed[i.Project]; !seen {
						failed[i.Project] = i
					}
				}
			}
		}
	}
	rows := make([]row, 0, len(specs))
	for _, spec := range specs {
		r := row{Project: spec.Name, Outcome: "added", Mode: workspace.ModeLabel(spec.Mode)}
		if i, ok := failed[spec.Name]; ok {
			r.Outcome, r.Detail = "failed", i.Summary()
		} else if !wait && len(refs) > 0 {
			r.Detail = "installing"
		}
		rows = append(rows, r)
	}
	if jsonOutput {
		printJSON(rows)
	} else {
		for _, r := range rows {
			fmt.Printf("%s\t%s\t%s\t%s\n", r.Project, r.Outcome, r.Mode, r.Detail)
		}
	}
	if !wait && len(refs) > 0 {
		for _, ref := range refs {
			fmt.Fprintf(human, "  crew setup status %s [--wait]\n", ref)
		}
		return
	}
	if len(failed) > 0 {
		fmt.Fprintf(os.Stderr, "! %d of %d failed\n", len(failed), len(specs))
		for _, ref := range refs {
			if recordedHealth(ref) != nil {
				fmt.Fprintf(os.Stderr, "  crew fix %s --print / crew verify %s\n", ref, ref)
			}
		}
		os.Exit(1)
	}
}

// configOut is crew config show --json.
type configOut struct {
	ServerIP       string `json:"server_ip"`
	SSHHost        string `json:"ssh_host"`
	ProxyPort      int    `json:"proxy_port"`
	ProxyHTTPSPort int    `json:"proxy_https_port"`
	Domain         string `json:"domain"`
}

func configDoc(s config.Settings) configOut {
	return configOut{s.ServerIP, s.SSHHost, s.ProxyPort, s.ProxyHTTPSPort, s.Domain}
}

func cmdConfig() {
	switch os.Args[2] {
	case "show":
		s := config.LoadSettings()
		if jsonOutput {
			printJSON(configDoc(s))
			return
		}
		fmt.Printf("server_ip\t%s\n", s.ServerIP)
		fmt.Printf("ssh_host\t%s\n", s.SSHHost)
		fmt.Printf("proxy_port\t%d\n", s.ProxyPort)
		fmt.Printf("proxy_https_port\t%d\n", s.ProxyHTTPSPort)
		fmt.Printf("domain\t%s\n", s.Domain)
	case "set":
		if len(os.Args) < 5 {
			fmt.Fprintf(os.Stderr, "Usage: crew config set <key> <value>\n")
			os.Exit(1)
		}
		key := os.Args[3]
		value := os.Args[4]
		s := config.LoadSettings()
		switch key {
		case "server_ip":
			s.ServerIP = value
		case "ssh_host":
			s.SSHHost = value
		case "proxy_port":
			s.ProxyPort = intFlag("proxy_port", value, false)
		case "proxy_https_port":
			// -1 turns HTTPS off, so this one takes a negative value.
			n, err := strconv.Atoi(value)
			if err != nil || n < -1 {
				fmt.Fprintf(os.Stderr, "Error: proxy_https_port must be a port, 0 for the default 443, or -1 to turn HTTPS off\n")
				os.Exit(1)
			}
			s.ProxyHTTPSPort = n
		case "domain":
			s.Domain = value
		default:
			fmt.Fprintf(os.Stderr, "Unknown key '%s'. Valid keys: server_ip, ssh_host, proxy_port, proxy_https_port, domain\n", key)
			os.Exit(1)
		}
		if err := config.SaveSettings(s); err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Set %s = %s\n", key, value)
	case "refresh":
		exec.EnsureTmuxConfig()
		fmt.Printf("Refreshed %s\n", exec.TmuxConfigPath())
	default:
		fmt.Fprintf(os.Stderr, "Unknown config command '%s'.\nUsage: crew config [show|set|refresh]\n", os.Args[2])
		os.Exit(1)
	}
}

// cmdDebug follows the log in a terminal; --tail=N prints the last lines
// and returns, which is what a script or an agent wants.
func cmdDebug() {
	tail := 0
	for _, arg := range os.Args[2:] {
		switch {
		case strings.HasPrefix(arg, "--tail="):
			tail = intFlag("--tail", strings.TrimPrefix(arg, "--tail="), true)
		default:
			fmt.Fprintf(os.Stderr, "Unknown flag '%s'\nUsage: crew debug [--tail=<n>]\n", arg)
			os.Exit(1)
		}
	}
	if tail == 0 && jsonOutput {
		tail = debug.DefaultTail
	}
	if tail > 0 {
		lines := debug.TailLines(tail)
		if jsonOutput {
			printJSON(debug.ParseLines(lines))
			return
		}
		for _, l := range lines {
			fmt.Println(l)
		}
		return
	}

	logPath := config.ConfigDir + "/debug.log"

	// Ensure the file exists before tail -f
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY, 0o644)
	if err == nil {
		f.Close()
	}

	tailPath, err := osexec.LookPath("tail")
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: tail not found\n")
		os.Exit(1)
	}

	if err := syscall.Exec(tailPath, []string{"tail", "-f", logPath}, os.Environ()); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
}
