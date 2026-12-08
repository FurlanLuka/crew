import { describe, expect, it } from 'bun:test';
import { nextConnection, retryDelay } from './connection.js';

describe('nextConnection', () => {
	it('hello opens it; a drop after that is a reconnect, before it still connecting', () => {
		expect(nextConnection('connecting', 'hello')).toBe('open');
		expect(nextConnection('open', 'dropped')).toBe('reconnecting');
		expect(nextConnection('connecting', 'dropped')).toBe('connecting');
		expect(nextConnection('reconnecting', 'hello')).toBe('open');
	});

	it('signed out is the end: nothing reopens it', () => {
		expect(nextConnection('open', 'unauthorized')).toBe('unauthorized');
		expect(nextConnection('unauthorized', 'hello')).toBe('unauthorized');
	});
});

describe('retryDelay', () => {
	it('longer each try, then steady', () => {
		expect([0, 1, 2, 3, 9].map(retryDelay)).toEqual([1_000, 2_000, 5_000, 10_000, 10_000]);
	});
});
