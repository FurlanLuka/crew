import { describe, expect, it } from 'bun:test';
import { readCrewReason } from './reason.js';

describe('readCrewReason', () => {
	it.each([
		['Error: task 3 is closed\n', 1, 'task 3 is closed'],
		['no such workstream\n', 1, 'no such workstream'],
		['', 2, 'crew exited 2'],
		['  \n', -1, 'crew exited -1'],
	])('%j, code %d → %s', (stderr, code, reason) => {
		expect(readCrewReason(stderr, code)).toBe(reason);
	});
});
