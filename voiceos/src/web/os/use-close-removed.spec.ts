import { describe, expect, it } from 'bun:test';
import type { ViewPane } from '../../shared/os-protocol.js';
import type { Overview } from './os-context.js';
import { isRemovedPane } from './use-close-removed.js';

const lists = (refs: string[], given: Partial<Overview> = {}) => ({
	sessions: refs.map((ref) => ({ ref })) as Overview['sessions'],
	isLoaded: true,
	error: null,
	...given,
});

const pane = (tool: string, args: ViewPane['args'] = {}) => ({ tool, args });
const front = pane('session', { ref: 'store-front/main' });
const task = pane('session', { ref: 'store-front/main#2' });

describe('isRemovedPane', () => {
	it.each([
		['its session is listed', front, lists(['store-front/main']), false],
		['its session is gone', front, lists([]), true],
		['a task, its workstream listed', task, lists(['store-front/main']), false],
		['a task of a workstream that is gone', task, lists([]), true],
		['Crew', pane('session', { ref: 'setup' }), lists([]), false],
		['another card', pane('home'), lists([]), false],
		['nothing read yet', front, lists([], { isLoaded: false }), false],
		['the list could not be read', front, lists([], { error: 'offline' }), false],
	])('%s', (_, shown, from, isRemoved) => expect(isRemovedPane(shown, from)).toBe(isRemoved));
});
