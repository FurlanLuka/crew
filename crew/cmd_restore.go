package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	osexec "os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/backup"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	crewexec "github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/release"
	"github.com/FurlanLuka/crew/crew/internal/voice"
	"github.com/FurlanLuka/crew/crew/internal/words"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// crew restore puts a backup back: crew's records as they were, the crew and
// The server binaries it was taken with, and nothing of what was made since —
// the checkouts of workstreams and repos added after it go to the trash.
// Branches stay (commits are never lost to a restore); the ones tasks made
// are listed. It runs detached in tmux, like a dev push, because it stops
// the server that may have asked for it.

// restoreSession is the tmux session a restore runs in.
const restoreSession = "crew-restore"

// installFile reinstalls a backed-up binary; a var so tests install nothing.
var installFile = release.InstallFile

// downloadRelease puts a release's binary at target when the backup holds
// none; a var so tests download nothing.
var downloadRelease = func(name, version, target string) error {
	return release.InstallBinary(release.AssetURL(name, version, runtime.GOOS, runtime.GOARCH), name, target)
}

// restoreRemote runs crew on a remote machine over SSH; a var so tests reach
// no machine.
var restoreRemote = func(host string, args []string) (string, error) {
	debug.Log("backup", "ssh %s crew %s", host, strings.Join(args, " "))
	cmd := osexec.Command("ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", host, voice.RemoteCrewCommand(args))
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

// stopServers stops crew's server and the remote daemon before a restore
// rewrites what they read; a var so tests never stop the developer's.
var stopServers = func() {
	voice.Stop()
	voice.StopRemote()
}

// restorePlan is everything a restore will do, decided before it does any of it.
type restorePlan struct {
	Backup backup.Manifest `json:"-"`
	ID     string          `json:"backup"`
	// Version is the crew going back in: the backup's own when it names a
	// release or a dev build it kept, else the --version given.
	Version     string               `json:"version"`
	Files       backup.FilePlan      `json:"files"`
	Checkouts   []workspace.Checkout `json:"checkouts"`
	Workstreams []string             `json:"workstreams"`
	Binaries    []string             `json:"binaries"`
	Branches    []string             `json:"task_branches"`
	Scratch     int                  `json:"scratch_copies"`
	Remotes     []string             `json:"remotes"`
}

// restoreVersion is the crew a restore puts back, or why it cannot tell. A
// backup that kept its binaries is of its own version; one that kept none
// (an update by a 7.x crew, which stashed nothing) needs a release to
// download, its own or the one named — records put back under the 8.0
// binary would only be migrated again by its next command. Pure.
func restoreVersion(m backup.Manifest, asked string) (string, error) {
	switch {
	case len(m.Binaries) > 0, release.IsReleaseVersion(m.Version):
		return m.Version, nil
	case release.IsReleaseVersion(asked):
		return asked, nil
	}
	return "", fmt.Errorf("backup %s kept no binaries and does not say which crew took it — name the release to go back to: crew restore %s --version=<x.y.z>", m.ID, m.ID)
}

func planRestore(m backup.Manifest, asked string) (restorePlan, error) {
	if flat := workspace.FlatIn(backup.StateDir(m.ID)); len(flat) > 0 {
		return restorePlan{}, fmt.Errorf("backup %s has pre-2.0 flat workspaces (%s) whose checkouts the migration moved — a restore would leave them pointing at folders that are gone", m.ID, strings.Join(flat, ", "))
	}
	version, err := restoreVersion(m, asked)
	if err != nil {
		return restorePlan{}, err
	}
	current, err := backup.CurrentState()
	if err != nil {
		return restorePlan{}, err
	}
	p := restorePlan{Backup: m, ID: m.ID, Version: version, Files: backup.PlanFiles(m.Files, current), Binaries: m.Binaries}
	if p.Binaries == nil {
		p.Binaries = []string{}
	}
	p.Checkouts = workspace.CheckoutsMadeSince(backup.StateDir(m.ID))
	if p.Checkouts == nil {
		p.Checkouts = []workspace.Checkout{}
	}
	p.Workstreams = []string{}
	for _, ref := range workspace.WorkstreamsMadeSince(backup.StateDir(m.ID)) {
		p.Workstreams = append(p.Workstreams, ref.String())
	}
	p.Branches = taskBranches()
	p.Scratch = workspace.ScratchCopies()
	p.Remotes = []string{}
	if machines, err := voice.ReadMachines(); err == nil {
		for _, mc := range machines {
			p.Remotes = append(p.Remotes, mc.Host)
		}
	}
	return p, nil
}

// taskBranches is every task/* branch in the pool's repos: kept by a
// restore, so named.
func taskBranches() []string {
	out := []string{}
	pool, err := project.List()
	if err != nil {
		return out
	}
	for _, p := range pool {
		list, err := crewexec.RunGitCommand(p.Path, "branch", "--list", "task/*", "--format=%(refname:short)")
		if err != nil {
			continue
		}
		for _, b := range strings.Fields(list) {
			out = append(out, p.Name+": "+b)
		}
	}
	return out
}

type restoreArgs struct {
	id, version       string
	dryRun, yes, wait bool
}

func parseRestoreArgs(args []string) (restoreArgs, error) {
	var a restoreArgs
	for _, arg := range args {
		switch {
		case arg == "--dry-run":
			a.dryRun = true
		case arg == "--yes":
			a.yes = true
		case arg == "--wait":
			a.wait = true
		case strings.HasPrefix(arg, "--version="):
			a.version = strings.TrimPrefix(arg, "--version=")
		case strings.HasPrefix(arg, "-"):
			return a, fmt.Errorf("unknown flag '%s'", arg)
		case a.id == "":
			a.id = arg
		default:
			return a, fmt.Errorf("unexpected argument '%s'", arg)
		}
	}
	return a, nil
}

func pickBackup(a restoreArgs) (backup.Manifest, error) {
	if a.id != "" {
		return backup.Read(a.id)
	}
	if m, ok := backup.Newest(a.version); ok {
		return m, nil
	}
	// A backup an update by 7.x left behind does not know its version; it is
	// the one --version=<7.x> means.
	if m, ok := backup.Newest(backup.UnknownVersion); ok && a.version != "" {
		return m, nil
	}
	if a.version != "" {
		return backup.Manifest{}, fmt.Errorf("no backup of %s on this machine (crew ls backups)", a.version)
	}
	return backup.Manifest{}, errors.New("no backups on this machine (crew ls backups)")
}

// cmdRestore is crew restore [<backup>] [--version=<v>] [--dry-run] [--yes] [--wait].
func cmdRestore() {
	a, err := parseRestoreArgs(os.Args[2:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\nUsage: crew restore [<backup>] [--version=<v>] [--dry-run] [--yes] [--wait]\n", err)
		os.Exit(1)
	}
	m, err := pickBackup(a)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	plan, err := planRestore(m, a.version)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if !a.dryRun && crewexec.TmuxSessionExists(restoreSession) {
		fmt.Fprintf(os.Stderr, "Error: a restore is already running (tmux session %s)\n", restoreSession)
		os.Exit(1)
	}
	fmt.Fprint(human, formatRestorePlan(plan))
	if a.dryRun {
		if jsonOutput {
			printJSON(plan)
		}
		fmt.Fprintln(human, "\nDry run — nothing was changed.")
		return
	}
	if !a.yes && !confirm("\nRestore? [y/N] ") {
		fmt.Fprintln(human, "Cancelled.")
		return
	}
	writeRestoreStatus(m.ID, restoreStatus{Phase: "starting", Started: time.Now()})
	crewBin, err := crewexec.CrewBinary()
	if err != nil {
		crewBin = "crew"
	}
	home, _ := os.UserHomeDir()
	cmd := fmt.Sprintf("HOME=%s %s _restore %s --version=%s", crewexec.ShellQuote(home), crewexec.ShellQuote(crewBin), crewexec.ShellQuote(m.ID), crewexec.ShellQuote(plan.Version))
	debug.Log("backup", "restore → %s", cmd)
	if err := crewexec.TmuxRunInSession(restoreSession, "restore", home, cmd); err != nil {
		fmt.Fprintf(os.Stderr, "Error: could not start the restore: %v\n", err)
		os.Exit(1)
	}
	fmt.Fprintf(human, "\nRestoring %s in the background (tmux session %s). Its progress: %s\n", m.ID, restoreSession, restoreStatusFile(m.ID))
	if !a.wait {
		if jsonOutput {
			printJSON(map[string]string{"backup": m.ID, "status": restoreStatusFile(m.ID)})
		}
		return
	}
	st := waitRestore(m.ID)
	if jsonOutput {
		printJSON(st)
	}
	fmt.Fprint(human, formatRestoreStatus(st))
	if st.Error != "" {
		os.Exit(1)
	}
}

func waitRestore(id string) restoreStatus {
	for {
		st, over := restoreVerdict(readRestoreStatus(id), crewexec.TmuxSessionExists(restoreSession))
		if over {
			return st
		}
		time.Sleep(500 * time.Millisecond)
	}
}

// restoreVerdict reads a restore's status: over once it says done, or once
// its session is gone without saying so — a runner that died early, in any
// phase. The session is made before the wait starts, so gone means ended. Pure.
func restoreVerdict(st restoreStatus, sessionAlive bool) (restoreStatus, bool) {
	if st.Done {
		return st, true
	}
	if !sessionAlive {
		st.Error = "the restore stopped before it finished — see crew debug"
		return st, true
	}
	return st, false
}

// cmdRestoreRun is the hidden crew _restore <id>: the restore itself, in its
// own tmux session.
func cmdRestoreRun() {
	if len(os.Args) != 4 || !strings.HasPrefix(os.Args[3], "--version=") {
		fmt.Fprintln(os.Stderr, "Usage: crew _restore <backup> --version=<v>")
		os.Exit(1)
	}
	st := runRestore(os.Args[2], strings.TrimPrefix(os.Args[3], "--version="))
	if st.Error != "" {
		os.Exit(1)
	}
}

// runRestore carries out a restore and records each phase. Order matters:
// what was made since is trashed while the current records still say where
// it is, the records go back after, and the binaries last — the crew doing
// this may be the one being replaced.
func runRestore(id, version string) restoreStatus {
	st := restoreStatus{Phase: "planning", Started: time.Now()}
	fail := func(err error) restoreStatus {
		st.Error, st.Done = err.Error(), true
		writeRestoreStatus(id, st)
		debug.Log("backup", "restore %s failed: %v", id, err)
		return st
	}
	m, err := backup.Read(id)
	if err != nil {
		return fail(err)
	}
	plan, err := planRestore(m, version)
	if err != nil {
		return fail(err)
	}
	wasUp := serverUp()
	st.Phase = "stopping"
	writeRestoreStatus(id, st)
	stopServers()
	for _, ref := range plan.Workstreams {
		if r, err := workspace.ParseRef(ref); err == nil {
			dev.StopAll(r.Slug())
		}
	}

	st.Phase = "trashing what was made since"
	writeRestoreStatus(id, st)
	refs := make([]workspace.Ref, 0, len(plan.Workstreams))
	for _, ref := range plan.Workstreams {
		if r, err := workspace.ParseRef(ref); err == nil {
			refs = append(refs, r)
		}
	}
	workspace.TrashMadeSince(plan.Checkouts, refs)

	st.Phase = "putting the records back"
	writeRestoreStatus(id, st)
	if err := backup.ApplyFiles(id, plan.Files); err != nil {
		return fail(err)
	}

	st.Phase = "reinstalling the binaries"
	writeRestoreStatus(id, st)
	installed, err := reinstallBinaries(id, m, plan.Version)
	st.Installed = installed
	if err != nil {
		return fail(err)
	}

	for _, host := range plan.Remotes {
		out, err := restoreRemote(host, []string{"restore", "--yes", "--wait", "--version=" + plan.Version})
		if err != nil {
			st.Remotes = append(st.Remotes, fmt.Sprintf("%s: not restored (%v) — run there: crew restore --version=%s", host, err, plan.Version))
			continue
		}
		st.Remotes = append(st.Remotes, host+": "+lastLine(out))
	}

	if wasUp {
		st.Phase = "starting crew's server"
		writeRestoreStatus(id, st)
		debug.Log("backup", "%s server start --no-open", binaryTarget("crew"))
		if out, err := osexec.Command(binaryTarget("crew"), "server", "start", "--no-open").CombinedOutput(); err != nil {
			st.Warning = "crew's server did not start: " + lastLine(string(out))
		}
	}
	st.Phase, st.Done = "done", true
	writeRestoreStatus(id, st)
	debug.Log("backup", "restored %s", id)
	return st
}

// reinstallBinaries puts back that version's crew and server binaries: the backup's
// own copies when it kept them, else that release downloaded (restoreVersion
// has made sure it is one).
func reinstallBinaries(id string, m backup.Manifest, version string) (installed []string, err error) {
	names := m.Binaries
	install := func(name, target string) error { return installFile(backup.BinaryPath(id, name), target) }
	if len(names) == 0 {
		names = []string{"crew", filepath.Base(voice.Binary())}
		install = func(name, target string) error { return downloadRelease(name, version, target) }
	}
	for _, name := range names {
		target := binaryTarget(name)
		if target == "" {
			continue
		}
		if err := install(name, target); err != nil {
			return installed, fmt.Errorf("%s: %w", name, err)
		}
		if target == voice.Binary() {
			voice.WriteStamp(version)
		}
		installed = append(installed, target)
	}
	return installed, nil
}

// binaryTarget is where a backed-up binary goes back to: crew's own
// executable, and the server's install path.
func binaryTarget(name string) string {
	switch name {
	case filepath.Base(voice.Binary()):
		return voice.Binary()
	case "crew":
		exe, err := os.Executable()
		if err != nil {
			return ""
		}
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			return real
		}
		return exe
	}
	return ""
}

func lastLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	return lines[len(lines)-1]
}

// restoreStatus is a restore's progress, written into its backup's folder —
// the one place a restore never touches.
type restoreStatus struct {
	Phase     string    `json:"phase"`
	Started   time.Time `json:"started"`
	Done      bool      `json:"done"`
	Error     string    `json:"error,omitempty"`
	Warning   string    `json:"warning,omitempty"`
	Installed []string  `json:"installed,omitempty"`
	Remotes   []string  `json:"remotes,omitempty"`
}

func restoreStatusFile(id string) string { return filepath.Join(backup.Dir(), id, "restore.json") }

func writeRestoreStatus(id string, st restoreStatus) {
	data, _ := json.MarshalIndent(st, "", "  ")
	tmp := restoreStatusFile(id) + ".tmp"
	if os.WriteFile(tmp, data, 0o600) == nil {
		os.Rename(tmp, restoreStatusFile(id))
	}
}

func readRestoreStatus(id string) restoreStatus {
	var st restoreStatus
	data, err := os.ReadFile(restoreStatusFile(id))
	if err == nil {
		json.Unmarshal(data, &st)
	}
	return st
}

// formatRestorePlan is the plan as a person reads it before saying yes. Pure.
func formatRestorePlan(p restorePlan) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Restore %s (crew %s, taken %s)\n\n", p.ID, p.Version, p.Backup.At.Local().Format("2006-01-02 15:04"))
	fmt.Fprintf(&b, "  records: %s put back, %s made since removed\n", words.Count(len(p.Files.Write), "file"), words.Count(len(p.Files.Delete), "file"))
	for _, f := range p.Files.Delete {
		fmt.Fprintf(&b, "    - %s\n", f)
	}
	if len(p.Workstreams) > 0 {
		fmt.Fprintf(&b, "  workstreams made since, removed: %s\n", strings.Join(p.Workstreams, ", "))
	}
	if len(p.Checkouts) > 0 {
		fmt.Fprintf(&b, "  checkouts made since, to the trash (their crew/ branches deleted):\n")
		for _, c := range p.Checkouts {
			fmt.Fprintf(&b, "    - %s %s\n", c.Ref, c.Repo)
		}
	}
	switch {
	case len(p.Binaries) > 0:
		fmt.Fprintf(&b, "  binaries reinstalled: %s\n", strings.Join(p.Binaries, ", "))
	default:
		fmt.Fprintf(&b, "  binaries: crew and crew's server %s downloaded and reinstalled\n", p.Version)
	}
	if p.Scratch > 0 {
		fmt.Fprintf(&b, "  task scratch copies to the trash: %d\n", p.Scratch)
	}
	if len(p.Branches) > 0 {
		fmt.Fprintf(&b, "  task branches kept (delete by hand if unwanted):\n")
		for _, br := range p.Branches {
			fmt.Fprintf(&b, "    - %s\n", br)
		}
	}
	if len(p.Remotes) > 0 {
		fmt.Fprintf(&b, "  remotes, each restoring its own newest %s backup: %s\n", p.Version, strings.Join(p.Remotes, ", "))
	}
	return b.String()
}

func formatRestoreStatus(st restoreStatus) string {
	var b strings.Builder
	if st.Error != "" {
		fmt.Fprintf(&b, "Restore failed during %s: %s\n", st.Phase, st.Error)
	} else {
		fmt.Fprintln(&b, "Restored.")
	}
	for _, r := range st.Remotes {
		fmt.Fprintf(&b, "  %s\n", r)
	}
	if st.Warning != "" {
		fmt.Fprintf(&b, "  ! %s\n", st.Warning)
	}
	return b.String()
}
