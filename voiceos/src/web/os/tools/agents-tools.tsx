// Every running sub-agent, across sessions, as a card beside the big one. A row opens that agent's
// steps in its place, with a way back here.
import { action } from '../workspace/define-tool.js';
import { countOf } from '../../count.js';
import { AgentsCard } from '../AgentsCard.js';
import { type AgentRow, listRunningAgents } from '../agents.js';
import type { Overview } from '../os-context.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import { defineCollection } from './kit.js';
import { loadOverview } from './overview.js';
import { openByRefActions } from './session-tools.js';
import { runsView } from './side-tools.js';

export interface AgentsPaneData {
	rows: AgentRow[];
}

export const toAgentsList = (overview: Overview): AgentsPaneData => ({
	rows: listRunningAgents(overview),
});

// "All" and "running" keep it apart from a session's own card, which also lists what has ended.
export const AGENTS_HINT =
	'the sub-agents running now in every session: “show all the agents”, “what agents are running”, “active agents”';

export const agentsAction = () =>
	action('agents', 'Show all running agents', runningAgents, {
		placement: 'beside',
		hint: AGENTS_HINT,
	});

export const runningAgents = defineCollection({
	name: TOOL.agents,
	...SIDE,
	load: async ({ api }) => toAgentsList(await loadOverview(api)),
	describe: ({ data }) => ({
		title: 'Running agents',
		spokenTitle: 'the running agents',
		subtitle: 'In every session, oldest first · open one for its steps',
		summary: `${data.rows.length} running`,
		speech:
			data.rows.length === 0
				? 'No sub-agents are running right now.'
				: `${countOf(data.rows.length, 'sub-agent')} running.`,
		context: { pane: 'the sub-agents running now, in every session', total: data.rows.length },
	}),
	rows: {
		items: (data) => data.rows,
		id: (row) => row.id,
		label: (row) => row.title,
		hint: (_row, index) => `row ${index + 1}`,
		line: (row) => `${row.title} (${row.session} · ${row.type})`,
		open: (row) => runsView.with({ ref: row.ref, id: row.taskId, from: 'agents' }),
	},
	// A deep link lands through the pane in play, which may be this one (opening.ts).
	actions: () => openByRefActions(),
	component: AgentsCard,
});
