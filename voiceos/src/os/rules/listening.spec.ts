import { describe, expect, it } from 'bun:test';
import { listeningCommandOf } from './listening.js';

describe('listeningCommandOf', () => {
	it.each([
		['Stop listening.', 'stop'],
		['uh, stop listening now please', 'stop'],
		['Don’t listen', 'stop'],
		['Listen.', 'listen'],
		['okay, listen', 'listen'],
		['start listening again', 'listen'],
		// Said about something else, or to someone else
		['stop listening on port 3000', null],
		['listen, I think we should leave', null],
		['stop', null],
		['constructor', null],
		['okay', null],
		['', null],
	] as const)('%p → %p', (heard, expected) => {
		expect(listeningCommandOf(heard)).toBe(expected);
	});
});
