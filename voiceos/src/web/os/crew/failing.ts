// What crew's list cannot say of a workstream: it knows that servers were started, not that one has
// died since. The server checks the running ones, and the page has its answer. Pure.
import type { ApiWorkstream } from '../../../api/schema.js';
import { countOf } from '../../count.js';
import type { CrewRowGroup } from '../../crew/everywhere.js';
import type { WorkstreamState } from '../../crew/workstreams.js';
import { isServerFailing } from '../look.js';

type Checked = Pick<ApiWorkstream, 'ref' | 'servers'>;

// Only over "Running": a recorded failure, an install and a stop say more, and sooner.
export const withServers = (
	state: WorkstreamState,
	checked: Checked | undefined,
): WorkstreamState => {
	const failing = state.kind === 'running' ? (checked?.servers ?? []).filter(isServerFailing) : [];
	const [first] = failing;

	if (!first) {
		return state;
	}

	return {
		kind: 'failed',
		text:
			failing.length > 1
				? `${countOf(failing.length, 'server')} failing`
				: `${first.name} ${first.state}`,
	};
};

export const markFailing = (groups: CrewRowGroup[], checked: Checked[]): CrewRowGroup[] =>
	groups.map((group) => ({
		...group,
		rows: group.rows.map((row) =>
			row.state
				? {
						...row,
						state: withServers(
							row.state,
							checked.find((each) => each.ref === row.id),
						),
					}
				: row,
		),
	}));
