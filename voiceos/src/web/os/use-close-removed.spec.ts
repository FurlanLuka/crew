import { describe, expect, it } from 'bun:test';
import type { ViewPane } from '../../shared/os-protocol.js';
import type { Overview } from './os-context.js';
import { listMissing, withoutRemoved } from './use-close-removed.js';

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
		['Crew', crew, lists([]), []],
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

		expect(withoutRemoved(groups, [FRONT])).toEqual([{ panes: [crew] }, { panes: [] }]);
		expect(withoutRemoved(groups, [])).toEqual(groups);
	});
});
