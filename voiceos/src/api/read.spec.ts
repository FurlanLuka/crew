import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { REF, permissionAsk, run, worktree } from '../../test/support/reduce.js';
import {
	listGroups,
	listSessions,
	listTasks,
	readDevServers,
	readSession,
	readSessionRuns,
} from './read.js';
import { devServersSchema, groupListSchema, sessionRunsSchema, sessionSchema } from './schema.js';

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
				suggestions: [],
			},
		]);
		expect(session?.draft).toBe('');
	});

	it('a reply arriving → its draft as the page shows it, never the spoken markup', () => {
		const state = run(
			[
				{ type: 'turn_started', ref: REF },
				{ type: 'text_delta', ref: REF, text: '<spoken>Three timeouts in' },
			],
			{ start: withStream(0) },
		).state;

		expect(readSession({ state, ref: REF, limit: 10 })?.draft).toBe('Three timeouts in');
	});

	it('an unknown ref → undefined', () => {
		expect(readSession({ state: withStream(0), ref: 'nope/main', limit: 10 })).toBeUndefined();
	});
});

describe('readSession: a message with a spoken line', () => {
	it('→ the line comes with it: the Voice OS tab’s voice speaks from it', () => {
		const state = withStream(1);
		const session = state.sessions[REF]!;
		const spoken = {
			...session.stream[0]!,
			id: 's1',
			kind: 'text',
			text: 'All 96.',
			spoken: 'Tests pass.',
		};
		const page = readSession({
			state: {
				...state,
				sessions: { ...state.sessions, [REF]: { ...session, stream: [spoken as never] } },
			},
			ref: REF,
			limit: 5,
		})!.stream;

		expect(page.items).toMatchObject([{ id: 's1', text: 'All 96.', spoken: 'Tests pass.' }]);
	});
});

describe('readSession paging', () => {
	const walk = (state: State, limit: number): string[] => {
		const seen: string[] = [];
		let before: string | undefined;

		for (;;) {
			const page = readSession({ state, ref: REF, limit, ...(before ? { before } : {}) })!.stream;

			seen.unshift(...page.items.map((item) => item.id));

			if (!page.before) {
				return seen;
			}

			before = page.before;
		}
	};

	it('walking every page → each item once, in order', () => {
		const state = withStream(11);

		expect(walk(state, 3)).toEqual(state.sessions[REF]!.stream.map((item) => item.id));
	});

	it('a limit past the stream → all of it, before null', () => {
		const state = withStream(4);
		const page = readSession({ state, ref: REF, limit: 200 })!.stream;

		expect(page.items).toHaveLength(state.sessions[REF]!.stream.length);
		expect(page.before).toBeNull();
	});

	it('an unknown before → an empty page', () => {
		expect(textsOf(withStream(4), 'gone')).toEqual({ items: [], before: null });
	});

	it('new items do not shift an older page', () => {
		const state = withStream(6);
		const cursor = textsOf(state)!.before!;
		const older = textsOf(state, cursor);
		const grown = run([{ type: 'session_notice', ref: REF, text: 'newer' }], {
			start: state,
		}).state;

		expect(textsOf(grown, cursor)).toEqual(older);
	});
});

describe('no voice fields', () => {
	it('the raw read → exactly what the schema keeps, even from items and queue entries voice marks', () => {
		const start = withStream(0);
		const session = start.sessions[REF]!;
		const state: State = {
			...start,
			sessions: {
				...start.sessions,
				[REF]: {
					...session,
					stream: [
						{
							id: 'a1',
							at: 1,
							kind: 'aside',
							question: 'Why?',
							answer: 'Because.',
							status: 'answered',
							note: 'context',
						},
						// Every other kind, each with a field the State may gain later: copied by name.
						...(
							[
								{ id: 't1', at: 1, kind: 'text', text: 'Hi' },
								{ id: 't2', at: 1, kind: 'tool', name: 'Bash', summary: 'ls', toolUseId: 'u1' },
								{ id: 't3', at: 1, kind: 'tool_result', ok: true, summary: 'ok' },
								{ id: 't4', at: 1, kind: 'diff', filePath: 'a.ts', lines: ['+a'] },
								{ id: 't5', at: 1, kind: 'notice', text: 'Note.' },
								{ id: 't6', at: 1, kind: 'image', name: 'a.png', alt: 'A' },
								{ id: 't7', at: 1, kind: 'doc', url: 'https://x.dev', title: 'X' },
							] as const
						).map((item) => ({ ...item, extra: 1 }) as never),
						{
							id: 'p1',
							at: 2,
							kind: 'session_ask',
							requestId: 'r1',
							request: 'ask',
							peer: 'checkout',
							peerRef: 'checkout/main',
							text: 'Which port?',
							status: 'answered',
							answer: '4100',
							files: [],
							read: ['a.ts'],
							settledAt: 3,
						},
					],
					queue: [
						{
							id: 'q1',
							text: 'later',
							at: 4,
							note: 'aside',
							// A field the State may gain later: copied by name, it never reaches the wire.
							attachments: [
								{ id: 'f1', name: 'a.png', kind: 'image', bytes: 1, extra: 1 } as never,
							],
						},
					],
					subagents: [
						{
							taskId: 't1',
							agentType: null,
							description: 'look',
							startedAt: 5,
							step: null,
							isBackground: false,
						},
					],
				},
			},
			denials: [{ id: 'd1', ref: REF, toolName: 'Bash', summary: 'rm', at: 6, extra: 1 } as never],
			devServers: {
				[REF]: [
					{ name: 'api', port: 1, url: null, state: 'died', detail: null, extra: 1 } as never,
				],
			},
		};
		const raw = readSession({ state, ref: REF, limit: 50 });
		const servers = readDevServers(state, REF);

		expect(raw).toStrictEqual(sessionSchema.parse(raw));
		expect(servers).toStrictEqual(devServersSchema.parse(servers));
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

describe('readSessionRuns', () => {
	it("another session's ask of this one → its copy's steps, copied by name", () => {
		const start = withStream(0);
		const session = start.sessions[REF]!;
		const state: State = {
			...start,
			sessions: {
				...start.sessions,
				[REF]: {
					...session,
					peerRuns: [
						{
							requestId: 'r1',
							kind: 'ask',
							fromRef: 'checkout/main',
							fromLabel: 'checkout/main',
							text: 'Which port?',
							status: 'answered',
							startedAt: 1,
							settledAt: 2,
							step: null,
							items: [{ id: 'i1', at: 1, kind: 'tool', name: 'Read', summary: 'Read a.ts' }],
							answer: '4100',
							extra: 1,
						} as never,
					],
				},
			},
		};
		const runs = readSessionRuns(state, REF);

		expect(runs).toStrictEqual(sessionRunsSchema.parse(runs));
		expect(runs?.peers.map((peer) => [peer.requestId, peer.answer])).toEqual([['r1', '4100']]);
		expect(readSessionRuns(state, 'nope/main')).toBeUndefined();
	});
});

describe('listGroups', () => {
	const refs = ['a/main', 'b/main', 'c/main', 'd/main', 'e/main'];
	const grouped = (): State =>
		run([
			{ type: 'worktrees', worktrees: refs.map(worktree) },
			...refs.map((ref): Input => ({ type: 'activate', ref })),
			{ type: 'create_group', refs: ['d/main', 'e/main'], name: 'work', color: 'blue' },
			{ type: 'create_group', refs: ['b/main', 'c/main'], name: 'personal', color: 'pink' },
		]).state;

	it("the groups in the bar's order, members and active in the developer's order", () => {
		const listed = groupListSchema.parse(listGroups(grouped()));

		expect(listed.groups.map(({ name, members }) => [name, members])).toEqual([
			['personal', ['b/main', 'c/main']],
			['work', ['d/main', 'e/main']],
		]);
		expect(listed.groups[0]?.color).toBe('pink');
		expect(listed.active).toEqual(refs);
	});

	it('no groups → an empty list, the active set still listed', () => {
		const state = run([
			{ type: 'worktrees', worktrees: [worktree('a/main'), worktree('b/main')] },
			{ type: 'activate', ref: 'b/main' },
		]).state;

		expect(listGroups(state)).toEqual({ groups: [], active: ['b/main'] });
	});

	it('a member deactivated leaves; a group left with one is gone', () => {
		const state = run([{ type: 'deactivate', ref: 'b/main' }], { start: grouped() }).state;

		expect(listGroups(state).groups.map((group) => group.name)).toEqual(['work']);
		expect(listGroups(state).active).not.toContain('b/main');
	});
});
