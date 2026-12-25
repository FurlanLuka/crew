import { describe, expect, it } from 'bun:test';
import type { Action } from '../../../shared/protocol.js';
import {
	type ActionSpec,
	type MutationResult,
	unboundVerbatimOf,
} from '../../../shared/os-protocol.js';
import type { ApiAsk } from '../../../api/schema.js';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import type { Overview } from '../os-context.js';
import { MACHINES, permission, session, summary, task } from '../spec-fixtures.js';
import { toOsCall } from './dispatch.js';
import { allTasks, findSessions, needsYou, sessionsList } from './list-tools.js';
import {
	answerAsk,
	decideQueued,
	type MUTATIONS,
	sendWords,
	serversLifecycle,
	taskVerb,
} from './mutations.js';
import { TOOL } from '../../../shared/os-tools.js';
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

const pane = (actionId: string, args?: Record<string, string>) => ({
	kind: 'pane' as const,
	actionId,
	...(args ? { args } : {}),
});

describe('toOsCall', () => {
	it.each([
		[
			{ type: 'answer_permission', askId: 'a', decision: 'always' },
			pane('always', { shown: 'shown:a' }),
		],
		[
			{ type: 'answer_permission', askId: 'a', decision: 'deny', message: 'no' },
			pane('deny', { shown: 'shown:a', message: 'no' }),
		],
		[
			{ type: 'answer_permission', askId: 'a', decision: 'deny' },
			pane('deny', { shown: 'shown:a', message: '' }),
		],
		[
			{ type: 'answer_question', askId: 'a', answers: { 'Which?': 'new' } },
			pane('answer', { shown: 'shown:a', shownQuestion: 'shown:Which?', answer: 'new' }),
		],
		[
			{ type: 'answer_plan', askId: 'a', isApproved: false },
			pane('reject_plan', { shown: 'shown:a', message: '' }),
		],
		[
			{ type: 'answer_redirect', askId: 'a', isApproved: false },
			pane('refuse', { shown: 'shown:a', message: '' }),
		],
		[
			{ type: 'answer_command', askId: 'a', isApproved: true },
			pane('approve', { shown: 'shown:a' }),
		],
		[{ type: 'answer_peer', askId: 'a', isApproved: false }, pane('refuse', { shown: 'shown:a' })],
		[{ type: 'promote_queued', ref: 'r', queuedId: 'q1' }, pane('send_now:q1')],
		[{ type: 'dismiss_denial', denialId: 'd' }, pane('dismiss_denied', { shown: 'shown:d' })],
	] as const)('%j → %j', (action, call) => expect(toOsCall(action as never)).toEqual(call));

	const ref = 'store-front/main#2';

	it('the box, its chips and a file taken back → their API routes', () => {
		expect(toOsCall({ type: 'send', ref, text: '/compact' })).toEqual({
			kind: 'api',
			request: {
				method: 'POST',
				path: '/sessions/store-front%2Fmain%232/send',
				body: { text: '/compact' },
			},
		});
		expect(toOsCall({ type: 'set_mode', ref, mode: 'plan', by: 'page' })).toMatchObject({
			kind: 'api',
			request: { body: { mode: 'plan' } },
		});
		expect(toOsCall({ type: 'set_model', ref, model: 'opus' })).toMatchObject({
			kind: 'api',
			request: { path: '/sessions/store-front%2Fmain%232/model' },
		});
		expect(toOsCall({ type: 'attachment_removed', ref, id: 'f1' })).toEqual({
			kind: 'api',
			request: { method: 'DELETE', path: '/sessions/store-front%2Fmain%232/attachments/f1' },
		});
	});

	it('/reload-plugins, /reload-skills and /debug → the API, with the session they were typed in', () => {
		expect(toOsCall({ type: 'reload_session', ref, kind: 'plugins', force: true })).toEqual({
			kind: 'api',
			request: {
				method: 'POST',
				path: '/sessions/store-front%2Fmain%232/reload',
				body: { kind: 'plugins', force: true },
			},
		});
		expect(toOsCall({ type: 'save_debug_note', text: 'the card froze', ref })).toEqual({
			kind: 'api',
			request: { method: 'POST', path: '/debug-notes', body: { text: 'the card froze', ref } },
		});
	});

	it('an Action no borrowed sheet sends → null', () => {
		expect(toOsCall({ type: 'switch_view', view: { kind: 'active' } })).toBeNull();
	});

	// Every Action type the borrowed sheets, chips and the queue's buttons dispatch (grep their
	// `dispatch({ type: … })`): one the tab cannot carry would be a button that does nothing.
	it.each([
		{ type: 'answer_permission', askId: 'a', decision: 'allow' },
		{ type: 'answer_question', askId: 'a', answers: { 'Which?': 'A' } },
		{ type: 'decline_question', askId: 'a' },
		{ type: 'answer_plan', askId: 'a', isApproved: true },
		{ type: 'answer_command', askId: 'a', isApproved: true },
		{ type: 'answer_redirect', askId: 'a', isApproved: true },
		{ type: 'answer_peer', askId: 'a', isApproved: true },
		{ type: 'allow_denied', denialId: 'd' },
		{ type: 'dismiss_denial', denialId: 'd' },
		{ type: 'promote_queued', ref, queuedId: 'q' },
		{ type: 'cancel_queued', ref, queuedId: 'q' },
		{ type: 'send', ref, text: '/clear' },
		{ type: 'set_model', ref, model: 'opus' },
		{ type: 'set_mode', ref, mode: 'plan', by: 'page' },
		{ type: 'attachment_removed', ref, id: 'f' },
	] as Action[])('$type → a pane action or an API route', (action) => {
		expect(toOsCall(action)).not.toBeNull();
	});
});

// Every click a sheet can send must name an action the session pane offers for that ask, with every
// argument the click brings declared as one of its params (crew's server drops the rest).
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
			const call = toOsCall(clicked);
			const offered = call?.kind === 'pane' ? byId(actions, call.actionId) : null;

			expect(offered).toBeTruthy();

			for (const name of Object.keys((call?.kind === 'pane' && call.args) || {})) {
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
			const call = toOsCall(clicked);
			const offered = call?.kind === 'pane' ? byId(actions, call.actionId) : null;

			expect(offered).toBeTruthy();

			for (const name of Object.keys((call?.kind === 'pane' && call.args) || {})) {
				expect(offered && Object.keys(offered.params)).toContain(name);
			}
		}
	});
});
