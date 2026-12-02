import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { REF, permissionAsk, run, worktree } from '../../test/support/reduce.js';
import { listSessions, listTasks, readSession } from './read.js';
import { sessionSchema } from './schema.js';

const withStream = (count: number): State => {
	const inputs: Input[] = [
		{ type: 'worktrees', worktrees: [worktree(REF)] },
		{ type: 'activate', ref: REF },
		{ type: 'session_started', ref: REF },
	];

	for (let index = 0; index < count; index++) {
		inputs.push({ type: 'session_notice', ref: REF, text: `line ${index}` });
	}

	return run(inputs).state;
};

const textsOf = (state: State, before?: string, limit = 3) =>
	readSession({ state, ref: REF, limit, ...(before ? { before } : {}) })?.stream;

describe('readSession', () => {
	it('the stream → its newest page, and a cursor to the one before', () => {
		const state = withStream(5);
		const page = textsOf(state);
		const items = state.sessions[REF]!.stream;

		expect(page?.items.map((item) => item.id)).toEqual(items.slice(-3).map((item) => item.id));
		expect(page?.before).toBe(items.at(-3)!.id);
	});

	it('before → the page ending there; the first page → before null', () => {
		const state = withStream(5);
		const items = state.sessions[REF]!.stream;
		const page = textsOf(state, items.at(-3)!.id);

		expect(page?.items.map((item) => item.id)).toEqual(items.slice(0, -3).map((item) => item.id));
		expect(page?.before).toBeNull();
	});

	it('matches the wire schema and leaves voice out', () => {
		const state = run([{ type: 'ask_opened', ask: permissionAsk('ask-1') }], {
			start: withStream(1),
		}).state;
		const session = readSession({ state, ref: REF, limit: 50 });

		expect(sessionSchema.safeParse(session).success).toBe(true);
		expect(Object.keys(session!)).not.toContain('spokenInTurn');
		expect(Object.keys(session!)).not.toContain('heldLine');
		expect(session?.asks).toEqual([
			{
				id: 'ask-1',
				ref: REF,
				at: 1,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run git push',
				input: { command: 'git push' },
			},
		]);
	});

	it('an unknown ref → undefined', () => {
		expect(readSession({ state: withStream(0), ref: 'nope/main', limit: 10 })).toBeUndefined();
	});
});

describe('listSessions', () => {
	it('the setup session and a chat → their kinds', () => {
		const { state } = run([
			{
				type: 'worktrees',
				worktrees: [
					{ ...worktree('setup'), isPinned: true },
					{ ...worktree('chat/abc'), isChat: true },
				],
			},
		]);

		expect(listSessions(state).map(({ ref, kind }) => ({ ref, kind }))).toEqual([
			{ ref: 'setup', kind: 'setup' },
			{ ref: 'chat/abc', kind: 'chat' },
		]);
	});
});

describe('listTasks', () => {
	it('several statuses → any of them', () => {
		const task = (n: number, status: 'working' | 'waiting' | 'needs_you') => ({
			n,
			id: `id${n}`,
			title: `T${n}`,
			status,
			budget: { spent: 0 },
			rounds: { count: 0 },
			created: '',
			updated: '',
		});
		const { state } = run([
			{
				type: 'worktrees',
				worktrees: [
					{
						...worktree(REF),
						tasks: [task(1, 'working'), task(2, 'waiting'), task(3, 'needs_you')],
					},
				],
			},
		]);

		expect(listTasks(state, { status: ['working', 'needs_you'] }).map((task) => task.n)).toEqual([
			1, 3,
		]);
	});
});
