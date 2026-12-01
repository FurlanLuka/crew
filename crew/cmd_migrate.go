package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/words"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

func cmdMigrate() {
	dryRun, yes := false, false
	for _, arg := range os.Args[2:] {
		switch arg {
		case "--dry-run":
			dryRun = true
		case "--yes":
			yes = true
		default:
			fmt.Fprintf(os.Stderr, "Unknown flag '%s'\nUsage: crew migrate [--dry-run] [--yes]\n", arg)
			os.Exit(1)
		}
	}

	plan, err := workspace.PlanMigration()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	if jsonOutput && dryRun {
		// crew's page reads the moves; the plan text is narration, on stderr under --json.
		fmt.Fprint(human, workspace.FormatPlan(plan))
		printJSON(migrationRows(plan))
		if len(plan.Conflicts) > 0 {
			os.Exit(1)
		}
		return
	}

	// Under --json the narration is on stderr and stdout carries one
	// document: how many pre-2.0 workspaces moved.
	fmt.Fprint(human, workspace.FormatPlan(plan))
	if len(plan.Conflicts) > 0 {
		fmt.Fprintf(os.Stderr, "\nMigration stopped — resolve the conflicts above first.\n")
		os.Exit(1)
	}
	if !workspace.MigrationPending() {
		fmt.Fprintln(human, "crew's records are already in the 8.0 shape.")
		printMigrated(0)
		return
	}
	if dryRun {
		fmt.Fprintf(human, "\nDry run — nothing was changed. Re-run without --dry-run to update crew's records to 8.0.\n")
		return
	}
	if serverUp() {
		fmt.Fprintln(os.Stderr, "Error: crew's server is running and may still be the old version — crew server restart migrates once it has stopped")
		os.Exit(1)
	}

	fmt.Fprintf(human, "\nThis updates crew's records to 8.0: worktrees become workstreams, each holding its own repos, and chats become workstreams of the chat project.\n")
	if len(plan.Moves) > 0 {
		fmt.Fprintf(human, "The pre-2.0 workspaces above also move on disk.\n")
	}
	fmt.Fprintf(human, "A backup of crew's state and binaries comes first; crew restore goes back.\n")
	if !yes && !confirm("Proceed? [y/N] ") {
		fmt.Fprintln(human, "Cancelled.")
		printMigrated(0)
		return
	}

	m, err := migrateNow()
	if err != nil {
		fmt.Fprintf(os.Stderr, "\nError: %v\n", err)
		os.Exit(1)
	}
	fmt.Fprintln(human, migratedLine(m))
	if len(plan.Moves) > 0 {
		fmt.Fprintf(human, "\nMigrated %s.\n", words.Count(len(plan.Moves), "workspace"))
	}

	// Anything holding an old path breaks — agent memory, CLAUDE.md orientation,
	// shell aliases. Print the mapping so it can be fixed in one pass.
	if pairs := workspace.MigratedPaths(plan); len(pairs) > 0 {
		fmt.Fprintf(human, "\nPaths that changed — update anything holding them:\n\n")
		for _, pair := range pairs {
			fmt.Fprintf(human, "  %s\n  → %s\n\n", pair[0], pair[1])
		}
	}
	if venvs := workspace.MovedVenvs(plan); len(venvs) > 0 {
		fmt.Fprintf(human, "Python venvs relocated (shebangs rewritten, nothing reinstalled):\n\n")
		for _, v := range venvs {
			fmt.Fprintf(human, "  %s\n", v)
		}
		fmt.Fprintln(human)
	}
	printMigrated(len(plan.Moves))
}

// printMigrated is crew migrate --json's document; nothing in text mode,
// where the narration already said it.
func printMigrated(n int) {
	if jsonOutput {
		printJSON(migratedDoc(n))
	}
}

// migratedDoc is crew migrate --json: how many workspaces moved. Pure.
func migratedDoc(n int) map[string]int {
	return map[string]int{"migrated": n}
}

func confirm(prompt string) bool {
	fmt.Fprint(human, prompt)
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil {
		return false
	}
	answer := strings.ToLower(strings.TrimSpace(line))
	return answer == "y" || answer == "yes"
}

// migrationRow is one move of `crew migrate --dry-run --json`.
type migrationRow struct {
	Workspace string `json:"workspace"`
	Ref       string `json:"ref"`
}

// migrationRows is the plan's moves as rows, [] when there are none. Pure.
func migrationRows(plan *workspace.MigrationPlan) []migrationRow {
	rows := make([]migrationRow, 0, len(plan.Moves))
	for _, m := range plan.Moves {
		rows = append(rows, migrationRow{Workspace: m.OldWorkspace, Ref: m.Ref.String()})
	}
	return rows
}
