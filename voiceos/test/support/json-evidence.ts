// Where each SetupCommand that appends --json is proven to print a document crew can parse: a
// Go-written golden (crew's tests write it from the function the command prints), or the live spec
// (test/live/setup-reads.test.ts runs it against a real crew and fails when its stdout does not
// parse). null: the variant runs without --json. commands.spec checks this against the traits.
import type { SetupCommandType } from '../../src/crew/commands.js';

export type JsonEvidence = { golden: string } | 'live' | null;

export const JSON_EVIDENCE: Record<SetupCommandType, JsonEvidence> = {
	ls_projects: { golden: 'ls-projects.json' },
	ls_worktrees: { golden: 'ls-worktrees.json' },
	ls_overrides: { golden: 'ls-overrides.json' },
	show: { golden: 'show-worktree.json' },
	setup_status: { golden: 'setup-status-ok.json' },
	setup_logs: { golden: 'setup-logs.json' },
	check_status: { golden: 'check-status-passed.json' },
	dev_status: { golden: 'dev-status.json' },
	dev_check: { golden: 'dev-check.json' },
	dev_logs: { golden: 'dev-logs.json' },
	env: { golden: 'env.json' },
	fix: null,
	clean_dry_run: { golden: 'clean-dry-run.json' },
	trash: { golden: 'trash.json' },
	config_show: { golden: 'config-show.json' },
	proxy_status: { golden: 'proxy-status.json' },
	update_check: { golden: 'update-check.json' },
	phones_ls: { golden: 'server-phones.json' },
	phones_add: { golden: 'server-phones-add.json' },
	phones_rm: null,
	tailscale_status: { golden: 'server-tailscale-status.json' },
	tailscale_serve: null,
	tailscale_off: null,
	add_project: null,
	check_project: 'live',
	add_override: null,
	rm_override: null,
	setup_rerun: 'live',
	verify: 'live',
	dev_start: 'live',
	dev_stop: null,
	dev_restart: 'live',
	clean: 'live',
	trash_empty: { golden: 'trash-empty.json' },
	config_set: null,
	proxy_trust: 'live',
	migrate: { golden: 'migrate.json' },
	// Replaces the binary: never run live.
	update: { golden: 'update.json' },
	server_restart: null,
	uninstall: null,
	machines_add: 'live',
	machines_rm: 'live',
	// Checks the key with its provider: never run live.
	keys_set: { golden: 'server-keys-set.json' },
	chat_add: { golden: 'chat-add.json' },
	chat_rm: { golden: 'chat-add.json' },

	ls_workstreams: { golden: 'ls-workstreams.json' },
	add_workstream: null,
	rm_workstream_dry_run: { golden: 'rm-workstream-dry-run.json' },
	rm_workstream: null,
	add_repo: null,
	ls_backups: { golden: 'ls-backups.json' },
	backup: { golden: 'backup.json' },
	restore_dry_run: { golden: 'restore-dry-run.json' },
	restore: null,
	task_add: null,
	task_set: null,
	task_start: null,
	task_stop: null,
	task_hand: null,
	task_close: { golden: 'task-close.json' },
	task_reopen: null,
	tool_add: null,
	tool_set: null,
	tool_rm: null,
};

export const LIVE_JSON_TYPES = (Object.keys(JSON_EVIDENCE) as SetupCommandType[]).filter(
	(type) => JSON_EVIDENCE[type] === 'live',
);
