package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/app"
	"github.com/FurlanLuka/crew/crew/internal/backup"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/release"
	"github.com/FurlanLuka/crew/crew/internal/voice"
	"github.com/FurlanLuka/crew/crew/internal/words"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// The 8.0 migration runs only when nothing old can be reading crew's
// records: when crew's server or a remote's daemon starts (the old one has
// just been stopped), on crew migrate --yes, and on any command when neither
// runs. crew update alone never runs it — a 7.x Voice OS may still be up,
// so until a restart 8.0 serves reads and refuses changes.

// serverUp reports whether a crew server or remote daemon runs on this
// machine — something that may still be a 7.x process reading the records.
// A var: tests share the developer's tmux server and must not see theirs.
var serverUp = func() bool { return voice.CockpitRunning() || voice.RemoteRunning() }

// takeBackup is backup.Take; a var so a test can make the backup fail.
var takeBackup = backup.Take

// migrationTrigger is where a migration is being considered.
type migrationTrigger int

const (
	// triggerCommand is any ordinary command.
	triggerCommand migrationTrigger = iota
	// triggerLaunch is crew's server or a remote daemon about to start, its
	// old process already gone.
	triggerLaunch
	// triggerExplicit is crew migrate --yes.
	triggerExplicit
)

// migrationVerdict is what to do about the 8.0 migration now.
type migrationVerdict int

const (
	migrationNone   migrationVerdict = iota // nothing to migrate, or not here
	migrationRun                            // take the backup and migrate
	migrationRefuse                         // asked for, but an old server may be reading
)

// decideMigration is when the migration runs. Pure. Only where nothing old
// can be reading: a launch (the old process is gone), or a command or an
// explicit ask with no server up. An explicit ask while a server runs is
// refused out loud; an ordinary command then just stays read-only.
func decideMigration(pending bool, trigger migrationTrigger, up bool) migrationVerdict {
	switch {
	case !pending:
		return migrationNone
	case trigger == triggerLaunch:
		return migrationRun
	case up && trigger == triggerExplicit:
		return migrationRefuse
	case up:
		return migrationNone
	}
	return migrationRun
}

// skipsMigration reports whether a command line never migrates on its own:
// the commands with their own path to it, the hidden ones crew runs itself,
// and the ones that must work on whatever state is there. Pure.
func skipsMigration(args []string) bool {
	if len(args) == 0 {
		return true
	}
	switch args[0] {
	case "--version", "-v", "help", "--help", "-h", "migrate", "server", "voice", "update", "uninstall", "backup", "restore", "_restore", "_setup":
		return true
	case "dev":
		return len(args) > 1 && args[1] == "_proxy"
	}
	return false
}

// migrateInline is the migration on an ordinary command, so a machine used
// only from the CLI migrates on first use. A failure leaves the records as
// they were; the command still runs, read-only.
func migrateInline(args []string) {
	if skipsMigration(args) {
		return
	}
	if decideMigration(workspace.MigrationPending(), triggerCommand, serverUp()) != migrationRun {
		return
	}
	if m, err := migrateNow(); err != nil {
		fmt.Fprintf(os.Stderr, "crew: could not update its records to 8.0 yet: %v\n", err)
	} else {
		fmt.Fprintln(os.Stderr, migratedLine(m))
	}
}

// migrateBeforeLaunch is what crew's server and a remote's daemon run just
// before they start, after the old process is gone. Returns a warning for
// the status line; a failure never stops the start.
func migrateBeforeLaunch() string {
	if decideMigration(workspace.MigrationPending(), triggerLaunch, false) != migrationRun {
		return ""
	}
	m, err := migrateNow()
	if err != nil {
		debug.Log("migrate", "before launch: %v", err)
		return "crew's records are still in the pre-8.0 shape: " + err.Error()
	}
	debug.Log("migrate", "%s", migratedLine(m))
	return ""
}

// migrateNow takes the backup and runs the migration. Only the pre-2.0
// flat layout moves checkouts, so only it waits for dev servers to stop.
// A failed backup changes nothing.
func migrateNow() (backup.Manifest, error) {
	blocked, err := workspace.FlatMovesBlocked()
	if err != nil {
		return backup.Manifest{}, err
	}
	if len(blocked) > 0 {
		return backup.Manifest{}, fmt.Errorf("stop these first: %s", strings.Join(blocked, ", "))
	}
	version, bins := migrationBackupFrom()
	m, err := takeBackup(version, bins)
	if err != nil {
		return backup.Manifest{}, fmt.Errorf("backup failed, nothing was changed: %w", err)
	}
	if err := workspace.Migrate8(); err != nil {
		return m, fmt.Errorf("%w — the backup %s has the previous state (crew restore %s)", err, m.ID, m.ID)
	}
	return m, nil
}

// migrationBackupFrom is the version the migration's backup is of, and the
// binaries to keep with it: the records belong to the crew that wrote them,
// which an update has already replaced — the copy it kept (release.Previous)
// when there is one. Without one the version is unknown and a restore
// downloads the release it is told.
func migrationBackupFrom() (string, []string) {
	prev, ok := release.NewestBefore(8)
	if !ok {
		return backup.UnknownVersion, nil
	}
	var bins []string
	for _, b := range []string{prev.Crew, prev.Voice} {
		if b != "" {
			bins = append(bins, b)
		}
	}
	return prev.Version, bins
}

// backupBinaries are the executables a backup keeps, so a restore needs no
// download: this crew and the Voice OS it runs.
func backupBinaries() []string {
	var bins []string
	if exe, err := os.Executable(); err == nil {
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
		bins = append(bins, exe)
	}
	return append(bins, voice.Binary())
}

func migratedLine(m backup.Manifest) string {
	back := "crew restore " + m.ID
	if m.Version == backup.UnknownVersion {
		back += " --version=<the 7.x release you had>"
	}
	return fmt.Sprintf("crew: records updated to 8.0 — backup %s (%s goes back)", m.ID, back)
}

// cmdBackup is crew backup: crew's state and binaries copied aside now.
func cmdBackup() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "Usage: crew backup")
		os.Exit(1)
	}
	m, err := backup.Take(Version, backupBinaries())
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if jsonOutput {
		printJSON(backupRow(m))
		return
	}
	fmt.Printf("backup\t%s\t%s\t%s\n", m.ID, words.Count(len(m.Files), "file"), app.FormatBytes(m.Bytes))
}

// cmdLsBackups is crew ls backups: every backup, newest first.
func cmdLsBackups() {
	list, err := backup.List()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	if jsonOutput {
		rows := make([]backupOut, 0, len(list))
		for _, m := range list {
			rows = append(rows, backupRow(m))
		}
		printJSON(rows)
		return
	}
	for _, m := range list {
		fmt.Printf("%s\t%s\t%s\t%s\n", m.ID, m.Version, m.At.Local().Format("2006-01-02 15:04"), app.FormatBytes(m.Bytes))
	}
}

// backupOut is one backup as crew ls backups --json and crew backup --json
// print it.
type backupOut struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	At      string `json:"at"`
	Files   int    `json:"files"`
	Bytes   int64  `json:"bytes"`
}

func backupRow(m backup.Manifest) backupOut {
	return backupOut{ID: m.ID, Version: m.Version, At: m.At.Format("2006-01-02T15:04:05Z"), Files: len(m.Files), Bytes: m.Bytes}
}
