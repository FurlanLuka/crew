import { describe, expect, it } from 'bun:test';
import { readBlockedHint } from './box-hint.js';

describe('readBlockedHint', () => {
	it('words and no session → open a session to send them', () =>
		expect(readBlockedHint({ draft: 'run it', hasSession: false, isAskOpen: false })).toBe(
			'Open a session to send it',
		));

	it('words while the session waits on its buttons → answer it with them', () =>
		expect(readBlockedHint({ draft: 'yes', hasSession: true, isAskOpen: true })).toBe(
			'Answer it with the buttons above',
		));

	it('nothing typed, a command, or a session free to take them → no line', () => {
		expect(readBlockedHint({ draft: '  ', hasSession: false, isAskOpen: false })).toBeNull();
		expect(readBlockedHint({ draft: '/mode', hasSession: true, isAskOpen: true })).toBeNull();
		expect(readBlockedHint({ draft: 'run it', hasSession: true, isAskOpen: false })).toBeNull();
	});
});
