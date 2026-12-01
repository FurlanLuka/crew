package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
	"github.com/FurlanLuka/crew/crew/internal/dev"
)

// SchemaVersion is the shape of crew's records this build writes. 8 is
// workstreams: each holds its own repos, chats are folder workstreams.
const SchemaVersion = 8

// schemaFile records which shape ~/.crew is in. It is written last by the
// migration, so a crash midway leaves the migration pending.
func schemaFile() string { return filepath.Join(config.ConfigDir, "schema.json") }

type schemaRecord struct {
	Version int `json:"version"`
}

func readSchema() int {
	data, err := os.ReadFile(schemaFile())
	if err != nil {
		return 0
	}
	var r schemaRecord
	if json.Unmarshal(data, &r) != nil {
		return 0
	}
	return r.Version
}

func writeSchema() error {
	data, _ := json.Marshal(schemaRecord{Version: SchemaVersion})
	return writeAtomic(schemaFile(), data)
}

// ErrMigrationPending is every change refused while crew's records are still
// in the pre-8.0 shape. An old Voice OS may still be running against them, so
// 8.0 only reads until the migration has run.
var ErrMigrationPending = errors.New("crew 8.0 has not finished updating its records — run crew server restart (or crew migrate --yes when crew's server is not running)")

// migrating lets the migration itself write while the rest of crew is held
// to reads.
var migrating bool

// MigrationPending reports whether ~/.crew holds pre-8.0 records the
// migration has not rewritten yet: something to migrate and no schema
// record. A fresh install has nothing, so it is never pending. Read on every
// command, so it never opens the project files.
func MigrationPending() bool {
	return readSchema() < SchemaVersion && legacyStatePresent()
}

func legacyStatePresent() bool {
	if names, _ := List(); len(names) > 0 {
		return true
	}
	_, err := os.Stat(LegacyChatsFile())
	return err == nil
}

// requireMigrated is the write gate: nil once the records are 8.0, and on a
// fresh install it records that, so the first file written is already 8.0.
func requireMigrated() error {
	if migrating || readSchema() >= SchemaVersion {
		return nil
	}
	if legacyStatePresent() {
		return ErrMigrationPending
	}
	return writeSchema()
}

// FlatMovesBlocked names what stops the one migration step that moves
// checkouts — the pre-2.0 flat layout — from running now: a dev session or
// an install on a workspace it would move. Everything else in the 8.0
// migration rewrites records only, so nothing else needs to stop.
func FlatMovesBlocked() ([]string, error) { return flatMovesBlocked(dev.Running) }

// flatMovesBlocked is FlatMovesBlocked with what says a dev session runs.
func flatMovesBlocked(running func(dev.Slug) bool) ([]string, error) {
	plan, err := PlanMigration()
	if err != nil {
		return nil, err
	}
	var live []string
	for _, m := range plan.Moves {
		old := Ref{Workspace: m.OldWorkspace}
		if running(old.Slug()) {
			live = append(live, fmt.Sprintf("dev servers of %s (crew dev stop %s)", m.OldWorkspace, m.OldWorkspace))
		}
	}
	return live, nil
}

// Migrate8 rewrites crew's records into the 8.0 shape. The caller has taken
// a backup and checked FlatMovesBlocked. Steps, each safe to rerun: the
// pre-2.0 flat layout moved into worktrees (each keeping its own repos),
// every project file saved in the new shape (Load already reads members
// per workstream), chats made folder workstreams, and the schema record
// written last.
func Migrate8() error {
	migrating = true
	defer func() { migrating = false }()

	plan, err := PlanMigration()
	if err != nil {
		return err
	}
	if len(plan.Moves) > 0 {
		if err := ApplyMigration(plan); err != nil {
			return fmt.Errorf("the pre-2.0 layout: %w", err)
		}
	}
	names, err := List()
	if err != nil {
		return err
	}
	for _, name := range names {
		if err := Update(name, func(*Workspace) error { return nil }); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	if err := migrateChats(); err != nil {
		return err
	}
	if err := writeSchema(); err != nil {
		return err
	}
	debug.Log("migrate", "records are 8.0 (%d projects)", len(names))
	return nil
}
