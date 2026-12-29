import { describe, expect, it } from 'bun:test';
import type { ClientMessage } from '../shared/os-protocol.js';
import { closeReasonOf, limitKindOf } from './limits.js';

describe('limitKindOf', () => {
	it.each<[string, ClientMessage, ReturnType<typeof limitKindOf>]>([
		['typed words → a turn', { type: 'say', text: 'hi', source: 'typed' }, 'turn'],
		['sending a dictation → a turn: it runs an action', { type: 'dictation', op: 'send' }, 'turn'],
		['editing a dictation → its own', { type: 'dictation', op: 'set', text: 'a' }, 'dictation'],
		['cancelling one → never a turn', { type: 'dictation', op: 'cancel' }, 'dictation'],
		['voice on → voice', { type: 'voice', on: true }, 'voice'],
		['voice off → free: it always goes through', { type: 'voice', on: false }, null],
		['a report → its own', { type: 'report', panes: [] } as ClientMessage, 'report'],
		['the tab looked at → free', { type: 'seen' }, null],
		['the page on screen, said all along → free', { type: 'on_screen', on: true }, null],
	])('%s', (_name, message, kind) => {
		expect(limitKindOf(message)).toBe(kind);
	});
});

describe('closeReasonOf', () => {
	it('a short sentence → itself', () => expect(closeReasonOf('Bye.')).toBe('Bye.'));

	it('a long one → at most 123 bytes, never cut inside a character', () => {
		const reason = closeReasonOf('é'.repeat(100));

		expect(Buffer.byteLength(reason)).toBe(122);
		expect(reason).toBe('é'.repeat(61));
	});
});
