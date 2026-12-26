// What the page reads out of crew's --json, pure: a log's lines and what a removal costs (its
// checkouts and the tasks it closes). Pinned against crew's goldens in readers.spec.ts.
import type { CrewDryRun } from './types.js';
import { countOf } from '../count.js';

// crew dev logs / setup logs --json: the log as clean lines (crew strips the terminal's escape
// sequences), shown as text.
export const readLogText = (json: unknown): string => {
	const lines = json && typeof json === 'object' ? (json as { lines?: unknown }).lines : null;

	return Array.isArray(lines) ? lines.map(String).join('\n') : '';
};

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
