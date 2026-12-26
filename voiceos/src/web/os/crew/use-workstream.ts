// One workstream as crew has it, followed live, with the repos it holds: what its card is made of.
import { type CrewReply, isOk, useCrew } from '../../crew/api.js';
import type { CrewMember, CrewProject, CrewWorkstream } from '../../crew/types.js';

const POLL_MS = 3_000;

export interface UseWorkstream {
	// null: not read yet, or gone.
	row: CrewWorkstream | null;
	isGone: boolean;
	// crew could not read it.
	refusal: CrewReply | null;
	members: CrewMember[];
	projects: CrewProject[];
	refresh: () => void;
}

export const useWorkstream = (machine: string, local: string): UseWorkstream => {
	const project = local.split('/')[0] ?? local;
	const list = useCrew<CrewWorkstream[]>(
		machine,
		{ type: 'ls_workstreams', project },
		{ pollMs: POLL_MS },
	);
	const row = list.data?.find((each) => each.ref === local) ?? null;
	const members = useCrew<CrewMember[]>(machine, row ? { type: 'show', ref: local } : null);
	const pool = useCrew<CrewProject[]>(machine, { type: 'ls_projects' });

	return {
		row,
		isGone: list.data !== null && row === null,
		refusal: list.reply && !isOk(list.reply) ? list.reply : null,
		members: members.data ?? [],
		projects: pool.data ?? [],
		refresh: () => {
			list.refresh();
			members.refresh();
		},
	};
};
