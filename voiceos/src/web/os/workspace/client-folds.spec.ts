import { describe, expect, it } from 'bun:test';
import {
	backoffMs,
	closeOutcomeOf,
	createOutcomeOf,
	endedNoticeOf,
	IDLE_TURN,
	type Toast,
	toastsOnState,
	turnCaptionOf,
	withAnnouncement,
	withoutToast,
	withToast,
} from './client-folds.js';

const toast = (id: string, overrides: Partial<Toast> = {}): Toast => ({
	id,
	text: id,
	undoable: false,
	historyDepth: 0,
	...overrides,
});

const news = (id: string, openLabel: string | null = 'Open it') =>
	({ type: 'announce', id, text: id, priority: 'normal', openLabel }) as const;

describe('backoffMs', () => {
	it.each([
		[0, 300],
		[1, 600],
		[3, 2400],
		[4, 4800],
		[5, 5000],
		[20, 5000],
	])('attempt %i → %i ms', (attempt, expected) => {
		expect(backoffMs(attempt)).toBe(expected);
	});
});

describe('toastsOnState', () => {
	it.each<[string, Toast[], number, string[]]>([
		['no toasts → none', [], 3, []],
		[
			'an undoable toast from this depth → kept',
			[toast('n1', { undoable: true, historyDepth: 3 })],
			3,
			['n1'],
		],
		[
			'an undoable toast from an older depth → dropped: its Undo would undo something else',
			[toast('n1', { undoable: true, historyDepth: 3 })],
			4,
			[],
		],
		[
			'a plain toast from an older depth → kept',
			[toast('n1', { historyDepth: 3 }), toast('n2', { undoable: true, historyDepth: 3 })],
			4,
			['n1'],
		],
	])('%s', (_name, toasts, depth, expected) => {
		expect(toastsOnState(toasts, depth).map((t) => t.id)).toEqual(expected);
	});

	it('nothing dropped → the same array, so subscribers see no change', () => {
		const toasts = [toast('n1')];

		expect(toastsOnState(toasts, 9)).toBe(toasts);
	});
});

describe('withToast / withoutToast', () => {
	it('a toast message → appended with its depth', () => {
		const out = withToast([toast('a')], {
			type: 'toast',
			id: 'n1',
			text: 'Kofi disabled',
			undoable: true,
			historyDepth: 3,
		});

		expect(out).toEqual([
			toast('a'),
			{ id: 'n1', text: 'Kofi disabled', undoable: true, historyDepth: 3 },
		]);
	});

	it('dismissing an id that is shown → removed', () => {
		expect(withoutToast([toast('a'), toast('b')], 'a').map((t) => t.id)).toEqual(['b']);
	});

	it('dismissing an id that is gone → the same array', () => {
		const toasts = [toast('a')];

		expect(withoutToast(toasts, 'zzz')).toBe(toasts);
	});
});

describe('withAnnouncement', () => {
	it('news → a toast in its own namespace, carrying its chip', () => {
		expect(withAnnouncement([], news('a1'))).toEqual([
			{
				id: 'announce:a1',
				text: 'a1',
				undoable: false,
				historyDepth: 0,
				announce: { announcementId: 'a1', priority: 'normal', openLabel: 'Open it' },
			},
		]);
	});

	it('the same id again → shown once', () => {
		const once = withAnnouncement([], news('a1'));

		expect(withAnnouncement(once, news('a1')).map((t) => t.id)).toEqual(['announce:a1']);
	});

	it('newer news → only its toast can still be opened; plain toasts untouched', () => {
		const before = withAnnouncement([toast('n1')], news('first'));

		const out = withAnnouncement(before, news('second'));

		expect(out.map((t) => [t.id, t.announce?.openLabel])).toEqual([
			['n1', undefined],
			['announce:first', null],
			['announce:second', 'Open it'],
		]);
		expect(out[0]).toBe(before[0] as Toast);
	});
});

describe('turnCaptionOf', () => {
	const turn = (phase: 'thinking' | 'speaking', heard: string, reply = '') =>
		({ type: 'turn', turnId: 't1', phase, heard, reply, via: 'transcript', call: '' }) as const;

	it('a turn with words → shows them', () => {
		expect(turnCaptionOf(IDLE_TURN, turn('thinking', 'show me the admins'))).toEqual({
			phase: 'thinking',
			heard: 'show me the admins',
			reply: '',
			via: 'transcript',
			call: '',
		});
	});

	it('a turn without words → keeps what was heard before', () => {
		const heard = turnCaptionOf(IDLE_TURN, turn('thinking', 'show me the admins'));

		expect(turnCaptionOf(heard, turn('speaking', '', '51 admins.'))).toMatchObject({
			phase: 'speaking',
			heard: 'show me the admins',
			reply: '51 admins.',
		});
	});
});

describe('createOutcomeOf', () => {
	it('201 with a session id → created', () => {
		expect(createOutcomeOf(201, { sessionId: 'abc' })).toEqual({
			kind: 'created',
			sessionId: 'abc',
		});
	});

	it('403 with a message → refused with that sentence', () => {
		expect(
			createOutcomeOf(403, {
				error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This address is not allowed.' },
			}),
		).toEqual({ kind: 'refused', message: 'This address is not allowed.' });
	});

	it('401 without a message → refused with the stock sentence', () => {
		expect(createOutcomeOf(401, { error: { code: 'UNAUTHORIZED' } })).toEqual({
			kind: 'refused',
			message: 'Voice OS is not available.',
		});
	});

	it('429, 503, a 201 with no id, an unreadable body → retry', () => {
		expect(createOutcomeOf(429, { error: { code: 'RATE_LIMITED' } }).kind).toBe('retry');
		expect(createOutcomeOf(503, { error: { code: 'SERVER_FULL' } }).kind).toBe('retry');
		expect(createOutcomeOf(201, {}).kind).toBe('retry');
		expect(createOutcomeOf(500, null).kind).toBe('retry');
	});
});

describe('closeOutcomeOf', () => {
	it('the protocol close codes → their outcomes; anything else reconnects', () => {
		expect(closeOutcomeOf(4000)).toBe('outdated');
		expect(closeOutcomeOf(4001)).toBe('replaced');
		expect(closeOutcomeOf(4002)).toBe('ended');
		expect(closeOutcomeOf(1006)).toBe('reconnect');
		expect(closeOutcomeOf(4004)).toBe('reconnect');
	});

	it('an ended session with no reason → the stock sentence', () => {
		expect(endedNoticeOf('')).toBe('This session has ended.');
		expect(endedNoticeOf('Monthly limit reached.')).toBe('Monthly limit reached.');
	});
});
