import { describe, expect, it } from 'bun:test';
import { backTarget, followCentre } from './back-stack.js';

const live = (...ids: string[]) => new Set(ids);

describe('followCentre and backTarget', () => {
	it('a, then b, then c; Back, Back → b, a; then nothing: Back has run out', () => {
		let stack = followCentre([], 'a', false, live('a'));

		stack = followCentre(stack, 'b', false, live('a', 'b'));
		stack = followCentre(stack, 'c', false, live('a', 'b', 'c'));
		expect(backTarget(stack)).toBe('b');
		stack = followCentre(stack, 'b', true, live('a', 'b', 'c'));
		expect(backTarget(stack)).toBe('a');
		stack = followCentre(stack, 'a', true, live('a', 'b', 'c'));
		expect(backTarget(stack)).toBeNull();
	});

	it('Back never bounces between two groups', () => {
		let stack = ['a', 'b'];

		stack = followCentre(stack, 'a', true, live('a', 'b'));
		expect(stack).toEqual(['a']);
		expect(backTarget(stack)).toBeNull();
	});

	it('a parked group brought back by its rail entry → on top, once', () => {
		expect(followCentre(['a', 'b', 'c'], 'a', false, live('a', 'b', 'c'))).toEqual(['b', 'c', 'a']);
	});

	it('a group that closed leaves the stack; nothing in play → empty', () => {
		expect(followCentre(['a', 'b', 'c'], 'c', false, live('a', 'c'))).toEqual(['a', 'c']);
		expect(followCentre(['a', 'b'], null, false, live())).toEqual([]);
	});
});
