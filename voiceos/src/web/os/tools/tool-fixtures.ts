// What the tool specs share: a workstream, the shared lists, a main session, a chat API that answers
// reads from fixtures and records actions, and a click: an action run the way the session server
// runs it (its bound arguments, then the params the click brought).
import type { ActionSpec, MutationResult } from '@furlanluka/gen-ui-workspace/protocol';
import type { ApiWorkstream } from '../../../api/schema.js';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import type { Overview } from '../os-context.js';
import { MACHINES, session, summary, task } from '../spec-fixtures.js';
import { TOOLS } from './registry.js';

export const WORKSTREAM: ApiWorkstream = {
	ref: 'store-front/main',
	machine: null,
	label: 'store-front',
	name: null,
	branch: 'main',
	isChat: false,
	isRepoless: false,
	root: '/w',
	status: 'idle',
	isActive: true,
	openTasks: 1,
	servers: [
		{ name: 'web', port: 4200, url: 'http://localhost:4200', state: 'running', detail: null },
		{ name: 'api', port: 4100, url: null, state: 'died', detail: 'exit 1' },
	],
};

export const overview = (overrides: Partial<Overview> = {}): Overview => ({
	sessions: [
		summary('store-front/main', { label: 'store-front' }),
		summary('chat/notes', { label: 'notes' }),
	],
	asks: [],
	denials: [],
	workstreams: [WORKSTREAM],
	tasks: [task(1), task(2, { status: 'needs_you', summary: 'Which cart?' })],
	machines: MACHINES,
	groups: [],
	active: ['store-front/main', 'chat/notes'],
	isLoaded: true,
	error: null,
	...overrides,
});

export const main = session({
	ref: 'store-front/main',
	label: 'store-front',
	workstream: 'store-front/main',
});

export const ids = (actions: (ActionSpec | false | null | undefined)[]): string[] =>
	actions.filter((each): each is ActionSpec => Boolean(each)).map((each) => each.id);

export const byId = (
	actions: (ActionSpec | false | null | undefined)[],
	id: string,
): ActionSpec => {
	const found = actions.find(
		(each): each is ActionSpec => Boolean(each) && (each as ActionSpec).id === id,
	);

	if (!found) {
		throw new Error(`no action ${id}`);
	}

	return found;
};

// A chat API client that answers each read from fixtures and records every action.
export const fakeApi = (
	reads: Record<string, unknown>,
	answer: ActResult = { ok: true, isQueued: false },
) => {
	const acts: { method: HttpMethod; path: string; body?: unknown }[] = [];
	const api = {
		load: async (key: { kind: string }) => {
			if (!(key.kind in reads)) {
				throw new Error(`unexpected read ${key.kind}`);
			}

			return reads[key.kind];
		},
		act: async (method: HttpMethod, path: string, body?: unknown) => {
			acts.push({ method, path, ...(body === undefined ? {} : { body }) });

			return answer;
		},
	} as unknown as OsClient;

	return { api, acts };
};

export const OVERVIEW_READS = {
	sessions: { sessions: overview().sessions },
	asks: { asks: [] },
	denials: { denials: [] },
	workstreams: { workstreams: [WORKSTREAM] },
	tasks: { tasks: overview().tasks },
	machines: { machines: MACHINES },
	groups: { groups: [], active: overview().active },
};

interface ClickParams {
	reads?: Record<string, unknown>;
	answer?: ActResult;
	given?: Record<string, string>;
}

// The tool an action targets, run with its arguments: a mutation's outcome and the API calls it made.
export const click = async (
	action: ActionSpec,
	{ reads = {}, answer, given = {} }: ClickParams = {},
): Promise<{ result: MutationResult; acts: ReturnType<typeof fakeApi>['acts'] }> => {
	const tool = TOOLS.find((each) => each.name === action.tool);

	if (tool?.kind !== 'mutation') {
		throw new Error(`${action.id} does not run a mutation`);
	}

	const { api, acts } = fakeApi(reads, answer);
	const params = Object.fromEntries(
		Object.entries(given).filter(([name]) => name in action.params),
	);
	const result = await (tool.run as (ctx: unknown) => Promise<MutationResult>)({
		fields: tool.fields.parse({ ...action.args, ...params }),
		api,
	});

	return { result, acts };
};
