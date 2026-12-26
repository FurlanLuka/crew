// Settings, pure: what crew update --check means for the page, the machine fields config set takes,
// how many things a dry run lists, and the backups a restore goes back to.
import { formatDay } from '../format-day.js';
import type { SetupCommand } from '../../crew/commands.js';
import { countOf } from '../count.js';
import { formatBytes } from './readers.js';
import type { CrewBackup, CrewRestorePlan } from './types.js';

export interface UpdateCheck {
	current?: string;
	latest?: string;
	available?: boolean;
	// A dev build (dev, dev-*): never offered a release, which would be a downgrade.
	dev?: boolean;
	error?: string;
	// The text crew update --check prints.
	line?: string;
}

export interface ConfigShow {
	server_ip?: string;
	ssh_host?: string;
	domain?: string;
	proxy_port?: number;
	proxy_https_port?: number;
}

export interface TrashInfo {
	bytes?: number;
	entries?: number;
}

export interface ConfigField {
	key: keyof ConfigShow;
	label: string;
	hint: string;
	placeholder: string;
	// A port, and the one crew uses where it stores 0: shown empty, and empty saves 0.
	defaultPort?: number;
}

export const CONFIG_FIELDS: ConfigField[] = [
	{
		key: 'server_ip',
		label: 'Server IP',
		hint: 'how other devices reach this machine',
		placeholder: '',
	},
	{
		key: 'ssh_host',
		label: 'SSH host',
		hint: 'your SSH config alias for it, for editor links',
		placeholder: '',
	},
	{
		key: 'domain',
		label: 'Proxy domain',
		hint: 'nice URLs, e.g. 192.168.1.20.nip.io',
		placeholder: '',
	},
	{
		key: 'proxy_port',
		label: 'HTTP port',
		hint: '',
		placeholder: '80 (default)',
		defaultPort: 80,
	},
	{
		key: 'proxy_https_port',
		label: 'HTTPS port',
		hint: '-1 turns HTTPS off',
		placeholder: '443 (default)',
		defaultPort: 443,
	},
];

// What a field shows for crew's value: a port at 0 is "the default" — empty, the placeholder says
// which.
export const showConfigValue = (field: ConfigField, config: ConfigShow | null): string => {
	const value = config?.[field.key];

	return field.defaultPort && !value ? '' : String(value ?? '');
};

// A port that is not the one crew uses by itself: Settings then shows the ports unfolded.
export const isPortChanged = (config: ConfigShow | null): boolean =>
	CONFIG_FIELDS.some(({ key, defaultPort }) => {
		const value = config?.[key];

		return defaultPort !== undefined && Boolean(value) && value !== defaultPort;
	});

export type UpdateState =
	| { kind: 'available'; current: string; latest: string }
	// Installed, while crew's server still runs the one before it.
	| { kind: 'restart'; installed: string }
	| { kind: 'line'; text: string };

// crew asks its release page each time, so an answer serves for an hour.
const CHECK_FRESH_MS = 60 * 60_000;

export const isCheckFresh = (last: { at: number } | null, now: number): boolean =>
	last !== null && now - last.at < CHECK_FRESH_MS;

// crew update --check --json for the page: a release to install, or the line crew update --check
// prints (check.line) — crew's wording, never the page's own copy of it.
// running: the release crew's server is. Either one built from source names no release to compare.
export const describeUpdate = (check: UpdateCheck, running: string | null): UpdateState | null => {
	if (!check.current) {
		return null;
	}

	// From before the server came back as that release: it says nothing any more.
	if (check.available && check.latest === running) {
		return null;
	}

	if (check.available && check.latest && !check.error && !check.dev) {
		return { kind: 'available', current: check.current, latest: check.latest };
	}

	if (running && running !== 'dev' && !check.dev && check.current !== running) {
		return { kind: 'restart', installed: check.current };
	}

	return check.line ? { kind: 'line', text: check.line } : null;
};

// The config set commands a save runs: only the fields edited away from what crew has.
export const planConfigSave = (
	config: ConfigShow | null,
	edits: Partial<Record<keyof ConfigShow, string>>,
): SetupCommand[] =>
	CONFIG_FIELDS.flatMap((field): SetupCommand[] => {
		const value = edits[field.key]?.trim();

		if (value === undefined || value === showConfigValue(field, config)) {
			return [];
		}

		return [
			{
				type: 'config_set',
				key: field.key,
				value: field.defaultPort && value === '' ? '0' : value,
			},
		];
	});

const LEFTOVER_KINDS: Record<string, string> = {
	check: 'an old check',
	setup: 'setup results of a removed workstream',
	logs: 'logs of a removed workstream',
	routes: 'routes of a removed workstream',
	lock: 'a stale lock',
	trash: 'the trash',
};

// What crew clean would actually free. Its dry run also lists a git worktree prune for every pool
// repo whether or not git has anything to prune: upkeep that clean runs, not a leftover to show.
const listLeftoverRows = (json: unknown): unknown[] =>
	(Array.isArray(json) ? json : []).filter(
		(row: unknown) => (row as { kind?: unknown } | null)?.kind !== 'prune',
	);

export const countLeftovers = (json: unknown): number => listLeftoverRows(json).length;

// crew clean --dry-run --json, one line per thing crew would clear.
export const describeLeftovers = (json: unknown): string[] =>
	listLeftoverRows(json).flatMap((row: unknown) => {
		if (!row || typeof row !== 'object') {
			return [];
		}

		const { kind, path } = row as { kind?: unknown; path?: unknown };
		const what = LEFTOVER_KINDS[String(kind)] ?? String(kind ?? '');

		return [`${what}: ${String(path ?? '')}`];
	});

// crew dev proxy trust --json: what the other device opens to trust crew's CA, or null.
export const describeTrust = (json: unknown): string | null => {
	if (!json || typeof json !== 'object') {
		return null;
	}

	const { pem_url: url, fingerprint } = json as { pem_url?: unknown; fingerprint?: unknown };

	return typeof url === 'string' && url
		? `On the other device, open ${url} and trust crew's certificate${typeof fingerprint === 'string' && fingerprint ? ` (fingerprint ${fingerprint})` : ''}.`
		: null;
};

// One backup as Settings lists it: when it was taken and of which crew, how much it holds.
export const describeBackup = (backup: CrewBackup): string =>
	[
		formatDay(backup.at),
		`crew ${backup.version}`,
		countOf(backup.files, 'file'),
		formatBytes(backup.bytes),
	].join(' · ');

// crew restore --dry-run --json, said as what the restore will do, one line each, before anyone says
// yes. Only what it touches: an empty part says nothing.
export const describeRestorePlan = (plan: CrewRestorePlan): string[] => [
	`crew and its server go back to ${plan.version}${plan.binaries.length ? '' : ' (downloaded: this backup kept no binaries)'}`,
	`${countOf(plan.files.write.length, 'record')} put back${plan.files.delete.length ? `, ${countOf(plan.files.delete.length, 'record')} made since removed` : ''}`,
	...(plan.workstreams.length
		? [`workstreams made since, removed: ${plan.workstreams.join(', ')}`]
		: []),
	...(plan.checkouts.length
		? [
				`${countOf(plan.checkouts.length, 'checkout')} made since, to the trash: ${plan.checkouts.map((checkout) => `${checkout.ref} ${checkout.repo}`).join(', ')}`,
			]
		: []),
	...(plan.scratch_copies
		? [`${countOf(plan.scratch_copies, 'task scratch copy', 'task scratch copies')} to the trash`]
		: []),
	...(plan.task_branches.length
		? [`task branches kept, to delete by hand if unwanted: ${plan.task_branches.join(', ')}`]
		: []),
	...(plan.remotes.length
		? [
				`each other machine restores its own newest ${plan.version} backup: ${plan.remotes.join(', ')}`,
			]
		: []),
];
