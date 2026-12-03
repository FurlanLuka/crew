import { describe, expect, it } from 'bun:test';
import type { Action } from '../../../shared/protocol.js';
import type { ActionSpec, MutationResult } from '@furlanluka/gen-ui-workspace/protocol';
import type { ApiAsk } from '../../../api/schema.js';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import type { Overview } from '../os-context.js';
import { MACHINES, permission, session, summary, task } from '../spec-fixtures.js';
import { toRunCall } from './dispatch.js';
import { allTasks, findSessions, needsYou, sessionsList } from './list-tools.js';
import {
	answerAsk,
	decideQueued,
	type MUTATIONS,
	sendWords,
	serversLifecycle,
	taskVerb,
} from './mutations.js';
import { TOOL } from '../../../shared/genui-tools.js';
import { ROOT, rootOfScreen, rootsFor, TOOLS } from './registry.js';
import { screenOfPane } from './screens.js';
import {
	describeSession,
	sessionActions,
	sessionView,
	taskView,
	toSessionPaneData,
	viewOf,
} from './session-tools.js';
import { devServers, describeServers, runsView, serversActions } from './side-tools.js';
import {
	byId,
	click,
	fakeApi,
	ids,
	main,
	OVERVIEW_READS,
	overview,
	WORKSTREAM,
} from './tool-fixtures.js';

describe('toRunCall', () => {
	it.each([
		[
			{ type: 'answer_permission', askId: 'a', decision: 'always' },
			{ actionId: 'always', args: { shown: 'shown:a' } },
		],
		[
			{ type: 'answer_permission', askId: 'a', decision: 'deny', message: 'no' },
			{ actionId: 'deny', args: { shown: 'shown:a', message: 'no' } },
		],
		[
			{ type: 'answer_question', askId: 'a', answers: { 'Which?': 'new' } },
			{
				actionId: 'answer',
				args: { shown: 'shown:a', shownQuestion: 'shown:Which?', answer: 'new' },
			},
		],
		[
			{ type: 'answer_plan', askId: 'a', isApproved: false },
			{ actionId: 'reject_plan', args: { shown: 'shown:a' } },
		],
		[
			{ type: 'answer_command', askId: 'a', isApproved: true },
			{ actionId: 'approve', args: { shown: 'shown:a' } },
		],
		[
			{ type: 'answer_peer', askId: 'a', isApproved: false },
			{ actionId: 'refuse', args: { shown: 'shown:a' } },
		],
		[{ type: 'promote_queued', ref: 'r', queuedId: 'q1' }, { actionId: 'send_now:q1' }],
		[
			{ type: 'dismiss_denial', denialId: 'd' },
			{ actionId: 'dismiss_denied', args: { shown: 'shown:d' } },
		],
	] as const)('%j → %j', (action, call) => expect(toRunCall(action as never)).toEqual(call));

	it('a mode, a model, a file taken back → not a pane action: the API takes them', () => {
		expect(toRunCall({ type: 'set_mode', ref: 'r', mode: 'plan', by: 'page' } as never)).toBeNull();
		expect(toRunCall({ type: 'attachment_removed', ref: 'r', id: 'f' } as never)).toBeNull();
	});
});

// Every click a sheet can send must name an action the session pane offers for that ask, with every
// argument the click brings declared as one of its params (the session server drops the rest).
describe('the sheets’ clicks and the session pane’s actions', () => {
	const ASKS: ApiAsk[] = [
		permission,
		{
			id: 'pl',
			ref: main.ref,
			at: 1,
			kind: 'plan',
			plan: '…',
			planFile: null,
		} as unknown as ApiAsk,
		{
			id: 'qu',
			ref: main.ref,
			at: 1,
			kind: 'question',
			questions: [{ question: 'Which?', options: [{ label: 'A' }], multiSelect: false }],
			answers: {},
		} as unknown as ApiAsk,
		{
			id: 'co',
			ref: main.ref,
			at: 1,
			kind: 'command',
			command: 'clear',
			text: '/clear',
		} as unknown as ApiAsk,
	];
	const CLICKS: Record<string, Action[]> = {
		a1: [
			{ type: 'answer_permission', askId: 'a1', decision: 'allow' },
			{ type: 'answer_permission', askId: 'a1', decision: 'always' },
			{ type: 'answer_permission', askId: 'a1', decision: 'deny', message: 'no' },
		],
		pl: [
			{ type: 'answer_plan', askId: 'pl', isApproved: true },
			{ type: 'answer_plan', askId: 'pl', isApproved: false, message: 'smaller' },
		],
		qu: [
			{ type: 'answer_question', askId: 'qu', answers: { 'Which?': 'A' } },
			{ type: 'decline_question', askId: 'qu' },
		],
		co: [
			{ type: 'answer_command', askId: 'co', isApproved: true },
			{ type: 'answer_command', askId: 'co', isApproved: false },
		],
	};

	it.each(ASKS.map((ask) => [ask.kind, ask] as const))('%s', (_kind, ask) => {
		const actions = sessionActions(toSessionPaneData({ ...main, asks: [ask] }, overview()));

		for (const clicked of CLICKS[ask.id] ?? []) {
			const call = toRunCall(clicked);
			const offered = actions.find((each) => each && each.id === call?.actionId);

			expect(offered).toBeTruthy();

			for (const name of Object.keys(call?.args ?? {})) {
				expect(offered && Object.keys(offered.params)).toContain(name);
			}
		}
	});

	it('a blocked call and queued words → their actions, with the shown id declared', () => {
		const actions = sessionActions(
			toSessionPaneData(
				{
					...main,
					denials: [{ id: 'd1', ref: main.ref, toolName: 'Bash', summary: 'rm', at: 1 }],
					queue: [{ id: 'q1', text: 'go', at: 1 }],
				},
				overview(),
			),
		);

		for (const clicked of [
			{ type: 'allow_denied', denialId: 'd1' },
			{ type: 'dismiss_denial', denialId: 'd1' },
			{ type: 'promote_queued', ref: main.ref, queuedId: 'q1' },
			{ type: 'cancel_queued', ref: main.ref, queuedId: 'q1' },
		] as Action[]) {
			const call = toRunCall(clicked);
			const offered = actions.find((each) => each && each.id === call?.actionId);

			expect(offered).toBeTruthy();

			for (const name of Object.keys(call?.args ?? {})) {
				expect(offered && Object.keys(offered.params)).toContain(name);
			}
		}
	});
});
