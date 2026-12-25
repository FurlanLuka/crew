import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFixtureState } from '../../test/support/state.js';
import { createDebugNote, saveDebugNote } from './debug-notes.js';

describe('createDebugNote', () => {
	const now = Date.parse('2026-09-25T13:15:00Z');
	const state = createFixtureState(
		{
			needs: 'store-front/wrk1',
			ask: 'permission',
			work: [{ ref: 'setup', request: 'Set up wrk3.', minutesAgo: 4 }],
		},
		now,
	);

	it("the developer's note, its session and what waited at that moment", () =>
		expect(
			createDebugNote({
				state,
				text: 'it asked me the same question again',
				now,
				ref: 'store-front/wrk1',
			}),
		).toEqual({
			at: '2026-09-25T13:15:00.000Z',
			text: 'it asked me the same question again',
			view: 'store-front/wrk1',
			sessions: expect.any(Array),
			asks: [{ ref: 'store-front/wrk1', kind: 'permission' }],
		}));

	it('every session with its status, what it waits on and what it was last asked', () => {
		const sessions = createDebugNote({ state, text: 'x', now }).sessions;
		expect(sessions.find((session) => session.ref === 'setup')).toEqual({
			ref: 'setup',
			status: 'running',
			queued: 0,
			needsUser: null,
			lastAsked: 'Set up wrk3.',
		});
		expect(sessions.find((session) => session.ref === 'store-front/wrk1')?.needsUser).toContain(
			'asks',
		);
	});

	it('one that names no session → no session', () =>
		expect(createDebugNote({ state, text: 'x', now }).view).toBe(''));

	it('saved one JSON line per note', () => {
		const file = join(mkdtempSync(join(tmpdir(), 'notes-')), 'logs', 'debug-notes.jsonl');
		saveDebugNote(file, createDebugNote({ state, text: 'first', now }));
		saveDebugNote(file, createDebugNote({ state, text: 'second', now }));
		expect(
			readFileSync(file, 'utf8')
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line).text),
		).toEqual(['first', 'second']);
	});
});
