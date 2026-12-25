import { describe, expect, it } from 'bun:test';
import { planStarted } from './started.js';

const base = {
	from: 'p1',
	mainId: 'p1',
	shownRef: null,
	ref: 'chat/abc',
	isListed: true,
};

describe('planStarted', () => {
	it.each<[string, Partial<Parameters<typeof planStarted>[0]>, ReturnType<typeof planStarted>]>([
		['listed, the same card in play → open', {}, 'open'],
		['crew has not made it yet → wait', { ref: null, isListed: false }, 'wait'],
		['made, not listed yet → wait', { isListed: false }, 'wait'],
		['the developer went elsewhere meanwhile → drop', { mainId: 'p2' }, 'drop'],
		['went elsewhere before it was even made → drop', { mainId: 'p2', ref: null }, 'drop'],
		['the big card already shows it → drop, never opened again', { shownRef: 'chat/abc' }, 'drop'],
		['nothing open any more → drop', { mainId: null }, 'drop'],
	])('%s', (_name, given, plan) => expect(planStarted({ ...base, ...given })).toBe(plan));
});
