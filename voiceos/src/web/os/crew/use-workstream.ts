// One workstream as crew has it, followed live, with the repos it holds: what its card is made of.
import { type CrewReply, isOk, useCrew } from '../../crew/api.js';
import type { CrewMember, CrewProject, CrewWorkstream } from '../../crew/types.js';

const POLL_MS = 3_000;
// What it holds changes under an open card too: Crew adds a repo or a dev server.
const HELD_POLL_MS = 5_000;

export interface UseWorkstream {
	// null: not read yet, or gone.
	row: CrewWorkstream | null;
	isGone: boolean;
	// crew could not read it, or what it holds.
	refusal: CrewReply | null;
	// Both of these have come: until then an empty list means nothing.
	areHeldRead: boolean;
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
	const members = useCrew<CrewMember[]>(machine, row ? { type: 'show', ref: local } : null, {
		pollMs: HELD_POLL_MS,
	});
	const pool = useCrew<CrewProject[]>(machine, { type: 'ls_projects' }, { pollMs: HELD_POLL_MS });

	return {
		row,
		isGone: list.data !== null && row === null,
		refusal: [list.reply, members.reply, pool.reply].find((reply) => reply && !isOk(reply)) ?? null,
		areHeldRead: members.data !== null && pool.data !== null,
		members: members.data ?? [],
		projects: pool.data ?? [],
		refresh: () => {
			list.refresh();
			members.refresh();
			pool.refresh();
		},
	};
};
