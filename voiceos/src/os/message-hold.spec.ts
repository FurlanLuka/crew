import { describe, expect, it } from 'bun:test';
import { MAX_DICTATION_CHARS } from '../shared/os-protocol.js';
import { MESSAGE_HOLD_MS, MessageHold } from './message-hold.js';
import type { DirectTarget } from './rules/direct.js';
import { action, fakeClock } from './test-support.js';

const targetOf = (paneId: string): DirectTarget => ({
	kind: 'action',
	key: `${paneId}.send`,
	label: 'Send a message',
	action: action({ id: 'send' }),
	paneId,
	resultId: 'r1',
});

const setup = () => {
	const clock = fakeClock();
	const sent: string[] = [];
	const state = { isDeciding: false };
	const hold = new MessageHold({
		clock,
		holdMs: MESSAGE_HOLD_MS,
		isDeciding: () => state.isDeciding,
		send: async ({ target, text }) => {
			sent.push(`${target.paneId}: ${text}`);
		},
	});

	const add = (text: string, paneId = 'p1') => {
		hold.heard();

		return hold.add({ target: targetOf(paneId), text, turnId: 't1' });
	};

	return { clock, sent, state, hold, add };
};

describe('MessageHold', () => {
	it('a turn still deciding when the wait is over → waits for it', async () => {
		const { clock, sent, state, add } = setup();

		await add('first');
		state.isDeciding = true;
		clock.advance(MESSAGE_HOLD_MS * 2);
		expect(sent).toEqual([]);
		state.isDeciding = false;
		clock.advance(250);

		expect(sent).toEqual(['p1: first']);
	});

	it('words for another pane → what is held goes first, to its own', async () => {
		const { clock, sent, add } = setup();

		await add('first');
		await add('second', 'p2');
		expect(sent).toEqual(['p1: first']);
		clock.advance(MESSAGE_HOLD_MS);

		expect(sent).toEqual(['p1: first', 'p2: second']);
	});

	it('more than a message holds → goes as two, nothing lost', async () => {
		const { clock, sent, add } = setup();
		const long = 'a'.repeat(MAX_DICTATION_CHARS - 2);

		await add(long);
		await add('and more');
		clock.advance(MESSAGE_HOLD_MS);

		expect(sent).toEqual([`p1: ${long}`, 'p1: and more']);
	});

	it('nothing held → release sends nothing', async () => {
		const { sent, hold } = setup();

		await hold.release();

		expect(sent).toEqual([]);
	});
});
