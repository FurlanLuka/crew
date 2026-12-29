package main

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/project"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// The 8.0 nouns. A workstream is a line of work — its repos, one checkout,
// its ports — ref <project>/<workstream>; a project is only the name
// workstreams are grouped under. The pre-8.0 workspace/worktree commands
// stay as aliases and print one note at a terminal: a 7.x server keeps calling
// the new binary until it restarts, so their --json shapes never change either.

// oldWordNote is the one line an old spelling prints at a terminal. The server
// and scripts get nothing extra on stdout or stderr.
func oldWordNote(old, now string) {
	if isTerminal() && !jsonOutput {
		fmt.Fprintf(os.Stderr, "note: %s is %s since crew 8.0\n", old, now)
	}
}

// addWorkstreamArgs is crew add workstream's arguments.
type addWorkstreamArgs struct {
	ref   workspace.Ref
	spec  workspace.WorkstreamSpec
	setup setupFlags
}

// parseAddWorkstreamArgs reads `<project>/<name> [<repo>…] [--direct]
// [--like=<ref>] [--dir=<folder>] [--name=<title>]` plus the setup flags.
// --direct makes every named repo direct. Pure.
func parseAddWorkstreamArgs(args []string) (addWorkstreamArgs, error) {
	var a addWorkstreamArgs
	if len(args) == 0 {
		return a, errors.New("a workstream is needed: <project>/<name>")
	}
	ref, err := workspace.ParseRef(args[0])
	if err != nil {
		return a, err
	}
	if ref.Worktree == "" {
		return a, fmt.Errorf("'%s' needs a name: <project>/<name>", args[0])
	}
	a.ref = ref
	var rest []string
	direct := false
	for _, arg := range args[1:] {
		switch {
		case arg == "--direct":
			direct = true
		case strings.HasPrefix(arg, "--like="):
			like, err := workspace.ParseRef(strings.TrimPrefix(arg, "--like="))
			if err != nil {
				return a, err
			}
			a.spec.Like = &like
		case strings.HasPrefix(arg, "--dir="):
			a.spec.Dir = strings.TrimPrefix(arg, "--dir=")
		case strings.HasPrefix(arg, "--name="):
			a.spec.Title = strings.TrimSpace(strings.TrimPrefix(arg, "--name="))
		default:
			rest = append(rest, arg)
		}
	}
	f, err := parseSetupArgs(rest, true)
	if err != nil {
		return a, err
	}
	a.setup = f
	for _, name := range f.projects {
		mode := ""
		if direct {
			mode = workspace.ModeDirect
		}
		a.spec.Repos = append(a.spec.Repos, workspace.ProjectSpec{Name: name, Mode: mode})
	}
	if direct && len(a.spec.Repos) == 0 {
		return a, errors.New("--direct needs the repos to use directly")
	}
	// Refused before anything is printed: "Creating" ahead of a refusal reads as half done.
	if a.spec.Like != nil && len(a.spec.Repos) > 0 {
		return a, errors.New("--like copies the source's repos — leave out the repo names")
	}
	return a, nil
}

// cmdAddWorkstream is crew add workstream: the base table for the repos it
// branches, the record, one runner per repo. Returns once they are started
// (--wait follows them).
func cmdAddWorkstream() {
	a, err := parseAddWorkstreamArgs(os.Args[3:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\nUsage: crew add workstream <project>/<name> [<repo>…] [--direct] [--like=<ref>] [--dir=<folder>] [--name=<title>] [--pull] [--no-install] [--no-smoke] [--wait]\n", err)
		os.Exit(1)
	}
	if bases := workstreamBases(a.spec); len(bases) > 0 {
		printBases(bases, a.setup.pull, fmt.Sprintf("crew add workstream %s --pull fast-forwards the local bases first.", a.ref))
	}
	if notice := workspace.TrashNotice(); notice != "" {
		fmt.Fprintf(human, "\n  %s\n", notice)
	}
	fmt.Fprintf(human, "\nCreating %s\n", a.ref)
	if err := workspace.AddWorkstream(a.ref, a.spec, a.setup.checkoutOptions()); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	res, err := workspace.Resolve(a.ref)
	if err != nil || len(res.Projects) == 0 {
		fmt.Fprintf(human, "Created %s\n", a.ref)
		if jsonOutput {
			printJSON(map[string]string{"ref": a.ref.String()})
		}
		return
	}
	landOn(a.ref, fmt.Sprintf("Created %s", a.ref), a.setup.wait)
}

// workstreamBases is the repos a new workstream will branch: the named
// ones, or the source's. A folder workstream branches nothing.
func workstreamBases(spec workspace.WorkstreamSpec) []workspace.WorkspaceProject {
	if spec.Dir != "" {
		return nil
	}
	if spec.Like != nil {
		if res, err := workspace.Resolve(*spec.Like); err == nil {
			out := make([]workspace.WorkspaceProject, 0, len(res.Projects))
			for _, p := range res.Projects {
				if !p.Direct {
					out = append(out, workspace.WorkspaceProject{Name: p.Name})
				}
			}
			return out
		}
		return nil
	}
	out := make([]workspace.WorkspaceProject, 0, len(spec.Repos))
	for _, r := range spec.Repos {
		out = append(out, workspace.WorkspaceProject{Name: r.Name, Mode: r.Mode})
	}
	return out
}

// cmdRmWorkstream is crew rm workstream <ref> [--dry-run]: its checkouts to
// the trash, its record gone; the project goes with its last workstream.
func cmdRmWorkstream() {
	args, dryRun := extractFlag(os.Args, "--dry-run")
	if len(args) != 4 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm workstream <project>/<name> [--dry-run]\n")
		os.Exit(1)
	}
	ref := mustResolve(args[3]).Ref
	if dryRun {
		printRemovalCost(workspace.WorktreeRemovalCost(ref))
		return
	}
	if err := workspace.RemoveWorktree(ref.Workspace, ref.Worktree); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Removed workstream %s\n", ref)
}

// cmdAddRepo is crew add repo <ref> <repo>… [--direct] [--wait]: repos added
// to one workstream, one runner each.
func cmdAddRepo() {
	args, wait := extractFlag(os.Args, "--wait")
	if len(args) < 5 {
		fmt.Fprintf(os.Stderr, "Usage: crew add repo <project>/<workstream> <repo>… [--direct] [--wait]\n")
		os.Exit(1)
	}
	ref := mustResolve(args[3]).Ref
	specs, err := parseProjectSpecs(args[4:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if err := workspace.AddRepos(ref, specs, workspace.CheckoutOptions{Install: true, Smoke: true}); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	names := make([]string, len(specs))
	for i, s := range specs {
		names[i] = s.Name
	}
	landOn(ref, fmt.Sprintf("Added %s to %s", strings.Join(names, ", "), ref), wait)
}

// cmdRmRepo is crew rm repo <ref> <repo> [--dry-run].
func cmdRmRepo() {
	args, dryRun := extractFlag(os.Args, "--dry-run")
	if len(args) != 5 {
		fmt.Fprintf(os.Stderr, "Usage: crew rm repo <project>/<workstream> <repo> [--dry-run]\n")
		os.Exit(1)
	}
	ref := mustResolve(args[3]).Ref
	if dryRun {
		printRemovalCost(workspace.RepoRemovalCost(ref, args[4]))
		return
	}
	if err := workspace.RemoveRepo(ref, args[4]); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Removed %s from %s\n", args[4], ref)
}

// workstreamOut is one crew ls workstreams --json row.
type workstreamOut struct {
	Ref        string                  `json:"ref"`
	Project    string                  `json:"project"`
	Workstream string                  `json:"workstream"`
	Title      string                  `json:"title,omitempty"`
	Path       string                  `json:"path"`
	Repos      []memberOut             `json:"repos"`
	DevRunning bool                    `json:"dev_running"`
	Installing bool                    `json:"installing"`
	Health     *workspace.Health       `json:"health,omitempty"`
	Wires      []workspace.BindingWire `json:"wires"`
}

// cmdLsWorkstreams is crew ls workstreams [<project>]: every workstream, its
// repos and whether its servers run.
func cmdLsWorkstreams() {
	names, err := workspace.List()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if len(os.Args) > 3 {
		names = []string{os.Args[3]}
	}
	pool, _ := project.List()
	rows := []workstreamOut{}
	for _, name := range names {
		ws, err := workspace.Load(name)
		if err != nil {
			continue
		}
		for _, ref := range workspace.Refs(ws) {
			wt, err := workspace.WorktreeOf(ws, ref)
			if err != nil {
				continue
			}
			rows = append(rows, workstreamRow(ref, wt, pool, dev.Running(ref.Slug()), workspace.SetupRunning(ref)))
		}
	}
	if jsonOutput {
		printJSON(rows)
		return
	}
	for _, r := range rows {
		fmt.Println(workstreamLine(r))
	}
}

// workstreamLine is one row of crew ls workstreams. Pure.
func workstreamLine(r workstreamOut) string {
	repos := make([]string, 0, len(r.Repos))
	for _, m := range r.Repos {
		if m.Mode == workspace.ModeDirect {
			repos = append(repos, m.Name+" (direct)")
		} else {
			repos = append(repos, m.Name)
		}
	}
	what := strings.Join(repos, ", ")
	if what == "" {
		what = "folder " + r.Path
		// A plain session (chat/<id>) is known by the name it was given.
		if r.Title != "" {
			what = r.Title + " · " + what
		}
	}
	return fmt.Sprintf("%s\t%s\t%s", r.Ref, what, runningWord(r.DevRunning))
}

// workstreamRow is the row of one workstream. Pure given what it is told.
func workstreamRow(ref workspace.Ref, wt workspace.Worktree, pool []project.Project, running, installing bool) workstreamOut {
	row := workstreamOut{
		Ref: ref.String(), Project: ref.Workspace, Workstream: ref.Worktree, Title: wt.Title,
		Path: workspace.WorktreeDir(ref), Repos: []memberOut{}, DevRunning: running, Installing: installing,
		Health: wt.Health, Wires: workspace.MemberWires(pool, wt.Projects),
	}
	if wt.Dir != "" {
		row.Path = wt.Dir
	}
	for _, wp := range wt.Projects {
		row.Repos = append(row.Repos, memberOut{Name: wp.Name, Mode: workspace.ModeLabel(wp.Mode)})
	}
	return row
}

func runningWord(running bool) string {
	if running {
		return "running"
	}
	return "stopped"
}
