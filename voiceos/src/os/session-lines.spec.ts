import { describe, expect, it } from 'bun:test';
import type { Input, State, WorktreeInfo } from '../shared/protocol.js';
import { createInitialState, createSession } from '../state/reducer.js';
import { type SessionLine, SessionLines } from './session-lines.js';

const REF = 'store-front/main';
const FIXED = '<spoken>Fixed.</spoken>';

const worktree: WorktreeInfo = {
	ref: REF,
	label: REF,
	branch: '',
	cwd: '/w',
	dirs: [],
	isPinned: false,
};

const stateWith = (draft: string): State => ({
	...createInitialState(),
	sessions: { [REF]: { ...createSession(worktree), draft } },
});

const setup = () => {
	const lines = new SessionLines('b1');
	const said: SessionLine[] = [];
	const listener = { isThere: true };
	let seq = 0;

	const follow = (input: Input, draft = ''): boolean => {
		seq += 1;

		return lines.follow({ seq, at: 0, id: `i${seq}`, input }, stateWith(draft), (line) => {
			if (listener.isThere) {
				said.push(line);
			}

			return listener.isThere;
		});
	};

	return {
		listener,
		follow,
		texts: () => said.map((line) => line.text),
		said,
		draft: (text: string) => follow({ type: 'text_delta', ref: REF, text: '' }, text),
		message: (text: string, ref = REF) => follow({ type: 'assistant_text', ref, text }),
		end: (text: string, turnId?: string) =>
			follow({
				type: 'turn_ended',
				ref: REF,
				costUsd: 0,
				text,
				...(turnId ? { turnId } : {}),
			}),
	};
};

describe('SessionLines', () => {
	it('a tag still open → not said; closed mid-draft → said once for the whole turn', () => {
		const { draft, message, end, texts } = setup();

		expect(draft('<spoken>Fix')).toBe(false);
		expect(draft(FIXED)).toBe(true);
		expect(message(FIXED)).toBe(true);
		expect(end(FIXED)).toBe(true);
		expect(texts()).toEqual(['Fixed.']);
	});

	it('nobody listens → tried again on the next input', () => {
		const { listener, message, end, texts } = setup();
		listener.isThere = false;

		expect(message(FIXED)).toBe(false);
		listener.isThere = true;
		expect(end(FIXED)).toBe(true);
		expect(texts()).toEqual(['Fixed.']);
	});

	it('the same turn ended twice → said once; the next turn, in the same words → said', () => {
		const { end, texts } = setup();

		expect(end(FIXED, 'tu-1')).toBe(true);
		expect(end(FIXED, 'tu-1')).toBe(true);
		expect(end(FIXED, 'tu-2')).toBe(true);
		expect(texts()).toEqual(['Fixed.', 'Fixed.']);
	});

	it.each<[string, Input]>([
		['Claude stops mid-turn', { type: 'worker_exited', ref: REF, error: null }],
		['the conversation is cleared', { type: 'conversation_reset', ref: REF }],
	])('%s → the next turn says the same line again', (_name, cutOff) => {
		const { follow, message, texts, said } = setup();
		message(FIXED);

		expect(follow(cutOff)).toBe(false);
		message(FIXED);

		expect(texts()).toEqual(['Fixed.', 'Fixed.']);
		expect(said[1]?.turn).not.toBe(said[0]?.turn);
	});

	it("the Crew session → said; a remote's setup session → never", () => {
		const { message, texts } = setup();

		expect(message(FIXED, 'vm1:setup')).toBe(false);
		expect(texts()).toEqual([]);
		expect(message(FIXED, 'setup')).toBe(true);
		expect(texts()).toEqual(['Fixed.']);
	});

	it('a line that asks → says so', () => {
		const { message, said } = setup();

		message('<spoken asks>Push it?</spoken>');

		expect(said[0]).toMatchObject({ text: 'Push it?', isAsking: true });
	});
});
