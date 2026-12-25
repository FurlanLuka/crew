import { describe, expect, it } from 'bun:test';
import type { ActionSpec } from '../../shared/os-protocol.js';
import type { Candidate } from './candidates.js';
import {
	directPaneOf,
	directTargetOf,
	isDirectWords,
	isMessageOpener,
	isOnlySounds,
	isShortReply,
} from './direct.js';
import type { WorkspaceState } from './state.js';
import { actionSpec, pane, paneResult, workspace } from './test-factories.js';

const CONF_MIN = 0.6;

const send: ActionSpec = actionSpec({
	id: 'send',
	label: 'Send a message',
	params: { text: { type: 'text', verbatim: true, direct: true } },
});

const talking = (id: string, action = send) =>
	pane(id, { result: paneResult({ actions: [actionSpec(), action] }) });

const candidate = (key: string, overrides: Partial<ActionSpec> = {}): Candidate => ({
	kind: 'action',
	key,
	label: key,
	action: actionSpec({ id: key, label: key, tool: key, ...overrides }),
	paneId: 'p1',
	resultId: 'r1',
});

const meta = (key: 'answer_from_screen' | 'chit_chat' | 'unsupported'): Candidate => ({
	kind: 'meta',
	key,
	label: key,
	meta: key,
});

const target = { ...candidate('p1.send'), action: send } as Candidate & {
	kind: 'action';
	paneId: string;
};

describe('directPaneOf', () => {
	it.each<[string, WorkspaceState, string | null]>([
		['a session on screen → it', workspace([[talking('a')]]), 'a'],
		['two → the active one', workspace([[talking('a'), talking('b')]], 'b'), 'b'],
		[
			'a card beside it in play → still the session',
			workspace([[talking('a'), pane('b')]], 'b'),
			'a',
		],
		['parked → none', workspace([[pane('a')], [talking('b')]]), null],
		['nothing takes speech → none', workspace([[pane('a')]]), null],
		[
			'behind a confirmation → none',
			workspace([[talking('a', { ...send, confirm: 'Send it?' })]]),
			null,
		],
		[
			'a confirmation waits → none',
			{
				...workspace([[talking('a')]]),
				pending: {
					id: 'c1',
					paneId: 'a',
					resultId: 'r-a',
					action: actionSpec({ confirm: 'Close it?' }),
					args: {},
					turnId: null,
				},
			},
			null,
		],
	])('%s', (_name, state, id) => {
		expect(directPaneOf(state)?.pane.id ?? null).toBe(id);
	});

	it('candidates made on another screen → no target', () => {
		const state = workspace([[talking('p2')]]);

		expect(directTargetOf([target], state)).toBeNull();
		expect(directTargetOf([{ ...target, paneId: 'p2' }], state)).toMatchObject({ paneId: 'p2' });
	});
});

describe('isDirectWords', () => {
	const tasks = candidate('p1.tasks');
	const servers = candidate('p1.servers');
	const candidates = [
		target,
		tasks,
		servers,
		meta('answer_from_screen'),
		meta('chit_chat'),
		meta('unsupported'),
	];

	it.each<[string, Record<string, number>, boolean, boolean]>([
		['the send action, however sure', { 'p1.send': 0.4, 'p1.tasks': 0.3 }, false, true],
		['nothing here does that', { unsupported: 0.95 }, false, true],
		['small talk', { chit_chat: 0.95 }, false, true],
		['a sure request', { 'p1.tasks': 0.9 }, false, false],
		['a sure request in a long sentence', { 'p1.tasks': 0.9 }, true, false],
		['a sure question about the screen', { answer_from_screen: 0.9 }, false, false],
		[
			'an unsure question about the screen',
			{ answer_from_screen: 0.4, 'p1.tasks': 0.3 },
			false,
			true,
		],
		['an unsure request, the message next', { 'p1.tasks': 0.5, 'p1.send': 0.4 }, false, true],
		['an unsure request, nothing next', { 'p1.tasks': 0.5, unsupported: 0.4 }, false, true],
		['between two requests', { 'p1.tasks': 0.5, 'p1.servers': 0.4 }, false, false],
		['between two requests, too long for one', { 'p1.tasks': 0.5, 'p1.servers': 0.4 }, true, true],
	])('%s → %#', (_name, probabilities, isLong, expected) => {
		const [choice = '', confidence = 0] = Object.entries(probabilities)[0] ?? [];

		expect(
			isDirectWords({
				action: { choice, confidence, probabilities },
				candidates,
				target,
				confMin: CONF_MIN,
				isLong,
			}),
		).toBe(expected);
	});
});

describe('words on their own', () => {
	it.each([
		['Uh, um.', true],
		['', true],
		['Um, yes', false],
		['ok', false],
	])('"%s" is only sounds → %p', (text, expected) => {
		expect(isOnlySounds(text)).toBe(expected);
	});

	it.each([
		['Send a message.', true],
		['Please write a message to the session', true],
		['new message', true],
		['Send a message to Kofi about the cart', false],
		['Write a commit message', false],
	])('"%s" asks for the box → %p', (text, expected) => {
		expect(isMessageOpener(text)).toBe(expected);
	});

	it.each([
		['Yes, push it.', true],
		['no', true],
		['Go ahead', true],
		['Push.', true],
		['Go ahead and push it.', true],
		['push it to main', true],
		['do that', true],
		['Uh, don’t', true],
		['go run the tests', false],
		['do the migration first', false],
		['yes and then also rewrite the whole cart module', false],
		['run the tests', false],
	])('"%s" is a short reply → %p', (text, expected) => {
		expect(isShortReply(text)).toBe(expected);
	});
});
