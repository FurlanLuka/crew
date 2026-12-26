import { describe, expect, it } from 'bun:test';
import {
	DELIVERED_WAIT_MS,
	EMPTY_QUIET,
	foldQuiet,
	HEARING_STALE_MS,
	isQuiet,
	PLAYBACK_TAIL_MS,
	type QuietEvent,
	REPLY_WAIT_MS,
} from './relay-quiet.js';

const fold = (events: QuietEvent[], at = 1000) =>
	events.reduce((state, event) => foldQuiet(state, event, at), EMPTY_QUIET);

describe('relay quiet', () => {
	it.each<[string, QuietEvent[], number, boolean]>([
		['nothing happened → quiet', [], 1000, true],
		['words heard → busy', [{ type: 'heard', text: 'show me' }], 1000, false],
		['only whitespace heard → quiet', [{ type: 'heard', text: '  ' }], 1000, true],
		[
			'words heard, then nothing for a while → quiet: an abandoned utterance',
			[{ type: 'heard', text: 'uh' }],
			1000 + HEARING_STALE_MS,
			true,
		],
		[
			'a reply is due → busy inside its window',
			[{ type: 'reply_due' }],
			1000 + REPLY_WAIT_MS - 1,
			false,
		],
		[
			'a reply is due → quiet once its window passed',
			[{ type: 'reply_due' }],
			1000 + REPLY_WAIT_MS,
			true,
		],
		[
			'the words went to a session → its answer waits only a moment',
			[{ type: 'reply_due' }, { type: 'delivered' }],
			1000 + DELIVERED_WAIT_MS,
			true,
		],
		[
			'audio arriving → busy, and the reply window is spent',
			[{ type: 'reply_due' }, { type: 'audio', index: 3 }],
			1000,
			false,
		],
		[
			'message ended → busy while the browser may still be playing it',
			[{ type: 'audio', index: 3 }, { type: 'message_end' }],
			1000 + PLAYBACK_TAIL_MS - 1,
			false,
		],
		[
			'message ended and the tail passed with no "done" → quiet',
			[{ type: 'audio', index: 3 }, { type: 'message_end' }],
			1000 + PLAYBACK_TAIL_MS,
			true,
		],
		[
			'message ended, then the browser finished playing → quiet',
			[{ type: 'audio', index: 3 }, { type: 'message_end' }, { type: 'played', done: true }],
			1000,
			true,
		],
		[
			'"done" for an older message while a newer one streams → busy',
			[
				{ type: 'audio', index: 4 },
				{ type: 'played', done: true },
			],
			1000,
			false,
		],
		[
			'message cancelled → quiet at once',
			[{ type: 'audio', index: 3 }, { type: 'message_cancel' }],
			1000,
			true,
		],
	])('%s', (_name, events, at, quiet) => {
		expect(isQuiet(fold(events), at)).toBe(quiet);
	});

	it('a reply window already over, then words delivered → stays quiet', () => {
		const later = 1000 + REPLY_WAIT_MS;
		const state = foldQuiet(fold([{ type: 'reply_due' }]), { type: 'delivered' }, later);

		expect(isQuiet(state, later)).toBe(true);
	});
});
