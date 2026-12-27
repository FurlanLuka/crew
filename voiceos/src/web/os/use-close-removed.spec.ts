import { describe, expect, it } from 'bun:test';
import type { ViewPane } from '../../shared/os-protocol.js';
import type { Overview } from './os-context.js';
import { goneOf, listMissing, withoutRemoved } from './use-close-removed.js';

const lists = (refs: string[], given: Partial<Overview> = {}) => ({
	sessions: refs.map((ref) => ({ ref })) as Overview['sessions'],
	isLoaded: true,
	error: null,
	...given,
});

const pane = (tool: string, args: ViewPane['args'] = {}) => ({ tool, args });
const FRONT = 'store-front/main';
const front = pane('session', { ref: FRONT });
const task = pane('session', { ref: `${FRONT}#2` });
const crew = pane('session', { ref: 'setup' });

describe('listMissing', () => {
	it.each([
		['its session is listed', front, lists([FRONT]), []],
		['its session is not', front, lists([]), [FRONT]],
		['a task, its workstream listed', task, lists([FRONT]), []],
		['a task of a workstream that is not', task, lists([]), [FRONT]],
		['Setup', crew, lists([]), []],
		['another card', pane('home'), lists([]), []],
		['nothing read yet', front, lists([], { isLoaded: false }), []],
		['the list could not be read', front, lists([], { error: 'offline' }), []],
	])('%s', (_, shown, from, missing) => expect(listMissing([shown], from)).toEqual(missing));

	it('a session and its task, one of them asked about', () =>
		expect(listMissing([front, task, undefined], lists([]))).toEqual([FRONT]));
});

describe('withoutRemoved', () => {
	it('only the groups of a removed workstream go; an empty one stays', () => {
		const groups = [{ panes: [front] }, { panes: [task] }, { panes: [crew] }, { panes: [] }];

		expect(withoutRemoved(groups, [{ ref: FRONT, movedTo: null }])).toEqual([
			{ panes: [crew] },
			{ panes: [] },
		]);
		expect(withoutRemoved(groups, [])).toEqual(groups);
	});
});

describe('goneOf', () => {
	const REMOTE = `vm1:${FRONT}`;
	const ran = (code: number, stderr: string) =>
		({ kind: 'ran', code, stdout: '', stderr }) as unknown as Parameters<typeof goneOf>[1];
	const failed = (reason: string) =>
		({ kind: 'failed', reason, message: '' }) as unknown as Parameters<typeof goneOf>[1];
	const noWorkstream = "Error: project 'store-front' has no workstream 'main'";

	it.each([
		['its machine was removed', REMOTE, failed('unknown_machine'), { ref: REMOTE, movedTo: null }],
		['its machine does not answer', REMOTE, failed('unreachable'), null],
		['crew has it', FRONT, ran(0, ''), null],
		[
			'its project went with it',
			FRONT,
			ran(1, "Error: project 'store-front' not found"),
			{ ref: FRONT, movedTo: null },
		],
		['removed', FRONT, ran(1, `${noWorkstream} (have: wrk1)`), { ref: FRONT, movedTo: null }],
		[
			'renamed on another machine',
			REMOTE,
			ran(1, `${noWorkstream}: it is 'cart' now (have: cart)`),
			{ ref: REMOTE, movedTo: 'vm1:store-front/cart' },
		],
		['crew failed otherwise', FRONT, ran(1, 'Error: disk full'), null],
	])('%s', (_, ref, reply, gone) => expect(goneOf(ref, reply)).toEqual(gone));
});
