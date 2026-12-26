// What the Set up pages read out of crew's --json, pure: the import plan, the bases a new worktree
// branches from, what a removal costs (its checkouts and the tasks it closes), and the checkouts a first run can pick from. Pinned against
// crew's goldens in readers.spec.ts.
import type { CrewDryRun } from './types.js';
import { countOf } from '../count.js';

export interface PlanRow {
	kind: 'project' | 'workspace';
	name: string;
	status: string;
	detail: string;
}

// crew import - --plan --json: one row per project and workspace with what an import would do.
export const readPlan = (json: unknown): PlanRow[] => {
	const rows = Array.isArray(json)
		? json
		: json && typeof json === 'object'
			? [
					...((json as { projects?: unknown[] }).projects ?? []).map((row) => ({
						kind: 'project',
						...(row as object),
					})),
					...((json as { workspaces?: unknown[] }).workspaces ?? []).map((row) => ({
						kind: 'workspace',
						...(row as object),
					})),
				]
			: [];

	return rows.flatMap((raw): PlanRow[] => {
		if (!raw || typeof raw !== 'object') {
			return [];
		}

		const row = raw as Record<string, unknown>;
		const kind = row.kind === 'workspace' || row.type === 'workspace' ? 'workspace' : 'project';

		return [
			{
				kind,
				name: String(row.name ?? ''),
				status: String(row.status ?? row.state ?? row.action ?? ''),
				detail: String(row.detail ?? row.reason ?? row.path ?? ''),
			},
		];
	});
};

// crew dev logs / setup logs --json: the log as clean lines (crew strips the terminal's escape
// sequences), shown as text.
export const readLogText = (json: unknown): string => {
	const lines = json && typeof json === 'object' ? (json as { lines?: unknown }).lines : null;

	return Array.isArray(lines) ? lines.map(String).join('\n') : '';
};

export interface BaseRow {
	project: string;
	base: string;
	behind: number | null;
	error: string | null;
}

// crew ls bases <ws> --json: each project's base branch and how far behind origin it is.
export const readBases = (json: unknown): BaseRow[] =>
	(Array.isArray(json) ? json : []).flatMap((raw): BaseRow[] => {
		if (!raw || typeof raw !== 'object') {
			return [];
		}

		const row = raw as Record<string, unknown>;
		// -1: crew could not compare (no fetch).
		const behind = typeof row.behind === 'number' && row.behind >= 0 ? row.behind : null;
		const error = typeof row.error === 'string' && row.error ? row.error : null;

		return [
			{
				project: String(row.project ?? row.name ?? ''),
				base: String(row.base ?? row.branch ?? 'main'),
				behind,
				error,
			},
		];
	});

export const formatBytes = (bytes: number): string => {
	if (bytes >= 1e9) {
		return `${(bytes / 1e9).toFixed(1)} GB`;
	}

	return bytes >= 1e6
		? `${Math.round(bytes / 1e6)} MB`
		: `${Math.max(1, Math.round(bytes / 1e3))} KB`;
};

interface CostRow {
	label: string;
	detail: string;
}

// A dry run's checkouts, said as what each loses: uncommitted files, commits not on its base, its
// size. The checkout itself goes to the trash; commits stay in git's reflog.
export const describeCost = (json: unknown): CostRow[] => {
	const doc = (json && typeof json === 'object' ? json : {}) as Partial<CrewDryRun>;
	// A workstream's removal closes its open tasks; their scratch copies go with them.
	const tasks: CostRow[] = doc.tasks
		? [{ label: countOf(doc.tasks, 'open task'), detail: 'closed with it' }]
		: [];

	return [
		...(doc.checkouts ?? []).map((checkout) => ({
			// A workstream crew could not read has no repo to name.
			label: checkout.project ? `${checkout.ref} · ${checkout.project}` : checkout.ref,
			detail: checkout.unknown
				? `cost not read: ${checkout.unknown}`
				: checkout.direct
					? 'your own checkout: left alone'
					: checkout.missing
						? 'already gone'
						: [
								checkout.uncommitted
									? countOf(checkout.uncommitted, 'uncommitted file')
									: 'nothing uncommitted',
								checkout.commits ? `${countOf(checkout.commits, 'commit')} not on its base` : '',
								checkout.size_bytes ? formatBytes(checkout.size_bytes) : '',
							]
								.filter(Boolean)
								.join(' · '),
		})),
		...tasks,
	];
};

export interface FoundCheckout {
	name: string;
	path: string;
	remote: string;
	known: boolean;
}

// crew add project --scan --json.
export const readCheckouts = (json: unknown): FoundCheckout[] =>
	(Array.isArray(json) ? json : []).flatMap((raw): FoundCheckout[] => {
		if (!raw || typeof raw !== 'object') {
			return [];
		}

		const row = raw as Record<string, unknown>;

		return typeof row.name === 'string' && typeof row.path === 'string'
			? [
					{
						name: row.name,
						path: row.path,
						remote: String(row.remote ?? ''),
						known: row.known === true,
					},
				]
			: [];
	});

// crew export's bundle, read only for what the import page needs that the plan rows don't say:
// each workspace's members by name (crew makes a workspace from exactly those names).
export const readBundleMembers = (text: string): Map<string, string[]> => {
	try {
		const bundle = JSON.parse(text) as { workspaces?: unknown };
		const workspaces = Array.isArray(bundle.workspaces) ? bundle.workspaces : [];

		return new Map(
			workspaces.flatMap((raw): [string, string[]][] => {
				const row = raw as { name?: unknown; projects?: unknown };

				return typeof row.name === 'string' && Array.isArray(row.projects)
					? [
							[
								row.name,
								row.projects.flatMap((member) =>
									typeof (member as { name?: unknown }).name === 'string'
										? [(member as { name: string }).name]
										: [],
								),
							],
						]
					: [];
			}),
		);
	} catch {
		return new Map();
	}
};
