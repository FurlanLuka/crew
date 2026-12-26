import { describe, expect, it } from 'bun:test';
import type { PendingAsk, Session, SubagentRun } from '../shared/protocol.js';
import { createSession } from '../state/reducer.js';

import {
	splitRunReport,
	describeSessionBadge,
	describePeerCard,
	readInitials,
	readSessionColor,
	SESSION_COLORS,
	classifyDiffLine,
	DIFF_FOLD_LINES,
	foldDiff,
} from './derive.js';

const createTestSession = (patch: Partial<Session> = {}): Session => ({
	...createSession({
		ref: 'store/main',
		label: 'store/main',
		branch: 'b',
		cwd: '/w',
		dirs: [],
		isPinned: false,
	}),
	...patch,
});
const createTestAsk = (
	id: string,
	ref: string,
	kind: 'permission' | 'question' = 'permission',
): PendingAsk =>
	kind === 'permission'
		? { id, ref, at: 1, kind, toolName: 'Bash', summary: 'run x', input: {}, suggestions: [] }
		: { id, ref, at: 1, kind, input: {}, questions: [] };

describe('describeSessionBadge', () => {
	it('pending permission outranks everything → red permission', () =>
		expect(
			describeSessionBadge(
				createTestSession({ status: 'blocked', needsUser: { text: 'x', at: 1 } }),
				[createTestAsk('a', 'store/main')],
			),
		).toEqual({ dot: 'blocked', label: 'permission', isAlarm: true }));
	it('turn ended in a question → asked you', () =>
		expect(
			describeSessionBadge(
				createTestSession({ status: 'idle', needsUser: { text: 'Push?', at: 1 } }),
				[],
			).label,
		).toBe('asked you'));
	it('setup session idle → setup badge', () =>
		expect(
			describeSessionBadge(createTestSession({ isPinned: true, status: 'idle' }), []).dot,
		).toBe('setup'));
	it('compacting → compacting, even while running', () =>
		expect(
			describeSessionBadge(createTestSession({ status: 'running', compactingSince: 1 }), []).label,
		).toBe('compacting'));
	it('turn over, background sub-agents still working → sub-agents, not idle', () =>
		expect(
			describeSessionBadge(
				createTestSession({
					status: 'idle',
					subagents: [
						{
							taskId: 't',
							agentType: null,
							description: 'research',
							startedAt: 0,
							step: null,
							isBackground: true,
						},
					],
				}),
				[],
			),
		).toEqual({ dot: 'running', label: 'sub-agents', isAlarm: false }));
	it('stopped after a crash → crashed', () =>
		expect(
			describeSessionBadge(createTestSession({ status: 'stopped', error: 'boom' }), []).label,
		).toBe('crashed'));
	it('a held /clear → confirm', () =>
		expect(
			describeSessionBadge(createTestSession({ status: 'idle' }), [
				{ id: 'c', ref: 'store/main', at: 1, kind: 'command', command: 'clear', text: '/clear' },
			]),
		).toEqual({ dot: 'needs', label: 'confirm', isAlarm: true }));
	it('a held switch → confirm', () =>
		expect(
			describeSessionBadge(createTestSession({ status: 'running' }), [
				{ id: 'r', ref: 'store/main', at: 1, kind: 'redirect', text: 'fix login', target: 's1' },
			]),
		).toEqual({ dot: 'needs', label: 'confirm', isAlarm: true }));
	it('another session’s ask does not flag this one', () =>
		expect(
			describeSessionBadge(createTestSession({ status: 'idle' }), [createTestAsk('a', 'other/x')])
				.isAlarm,
		).toBe(false));
});

describe('classifyDiffLine', () => {
	it('classifies hunk header, add, delete, context', () =>
		expect(['@@ -1 +1 @@', '+a', '-b', ' c'].map(classifyDiffLine)).toEqual([
			'h',
			'add',
			'del',
			'ctx',
		]));
});

describe('sub-agent transcripts', () => {
	const run = {
		taskId: 't1',
		toolUseId: 'toolu_1',
		agentType: null,
		description: 'd',
		startedAt: 0,
		items: [
			{ id: 'a', at: 1, kind: 'text', text: 'Looking.' },
			{ id: 'b', at: 2, kind: 'tool', name: 'Read', summary: 'read a.ts' },
			{ id: 'c', at: 3, kind: 'text', text: 'Found it.' },
		],
	} as const satisfies SubagentRun;

	it('ended on a call or a result (killed, failed) → no report, every line shown', () => {
		const cut = {
			...run,
			items: [
				{ id: 'a', at: 1, kind: 'text', text: 'Looking.' },
				{ id: 'b', at: 2, kind: 'tool', name: 'Read', summary: 'read a.ts' },
				{ id: 'c', at: 3, kind: 'tool_result', ok: false, summary: 'no match' },
			],
		} as const satisfies SubagentRun;

		expect(splitRunReport(cut, false)).toEqual({ lines: cut.items, report: null });
	});
});

describe('sessions asking sessions', () => {
	const card = (patch: Record<string, unknown>) =>
		({
			id: 'c',
			at: 1_000,
			kind: 'session_ask',
			requestId: 'r1',
			request: 'ask',
			peer: 'checkout',
			text: 'q',
			status: 'asking',
			...patch,
		}) as Parameters<typeof describePeerCard>[0];

	it('an ask: Asking while waiting, then Answered with how long the copy took', () => {
		expect(describePeerCard(card({}))).toMatchObject({
			verb: 'Asking',
			pill: { tone: 'wait', label: 'Waiting' },
			isWaiting: true,
		});
		expect(describePeerCard(card({ status: 'answered', settledAt: 9_400 }))).toMatchObject({
			verb: 'Asked',
			pill: { tone: 'ok', label: 'Answered · 8s' },
		});
	});

	it('a secret: Asked … for a secret; copying is waiting', () => {
		expect(describePeerCard(card({ request: 'secret', status: 'asking' }))).toMatchObject({
			verb: 'Asked',
			after: 'for a secret',
			pill: { label: 'Copying' },
			isWaiting: true,
		});
	});

	it('initials: a workspace of words → their first letters; one word → its first two', () => {
		expect(readInitials('store-front/main')).toBe('SF');
		expect(readInitials('checkout')).toBe('CH');
		expect(readInitials('vm1 api work')).toBe('VA');
	});

	it('a session always gets the same colour, one of the group palette; different sessions spread out', () => {
		const refs = [
			'store-front/main',
			'checkout-api/main',
			'admin/main',
			'signals/wrk1',
			'infra-ops/main',
		];

		for (const ref of refs) {
			expect(SESSION_COLORS).toContain(readSessionColor(ref));
			expect(readSessionColor(ref)).toBe(readSessionColor(ref));
		}

		expect(new Set(refs.map(readSessionColor)).size).toBeGreaterThan(1);
	});

	it.each<[string, string, Record<string, unknown>, string]>([
		['ask', 'asking', {}, 'Waiting'],
		['ask', 'refused', {}, 'Not asked'],
		['ask', 'failed', {}, 'No answer'],
		['ask', 'answered', {}, 'Answered'],
		['task', 'asking', {}, 'Opening'],
		['task', 'answered', {}, 'Opened'],
		['task', 'failed', {}, 'Not opened'],
		['secret', 'waiting_ok', {}, 'Needs your OK'],
		['secret', 'asking', {}, 'Copying'],
		['secret', 'answered', {}, 'Copied'],
		['secret', 'refused', {}, 'Refused'],
		['secret', 'failed', {}, 'Not copied'],
		['task', 'waiting_ok', {}, '…'],
	])('%s %s %o → %s', (request, status, patch, label) =>
		expect(describePeerCard(card({ request, status, ...patch })).pill.label).toBe(label),
	);
});

describe('foldDiff', () => {
	const many = (n: number) => Array.from({ length: n }, (_, index) => `+line ${index}`);

	it.each([
		['a short diff → whole', 4, false, 4, 0],
		[
			'two over the fold → whole: folding them saves nothing',
			DIFF_FOLD_LINES + 2,
			false,
			DIFF_FOLD_LINES + 2,
			0,
		],
		[
			'a long diff → cut at a line, the rest counted',
			40,
			false,
			DIFF_FOLD_LINES,
			40 - DIFF_FOLD_LINES,
		],
		['a long diff opened → whole', 40, true, 40, 0],
	])('%s', (_name, count, isOpen, shown, hidden) => {
		const folded = foldDiff(many(count), isOpen);

		expect([folded.shown.length, folded.hidden]).toEqual([shown, hidden]);
		expect(folded.shown).toEqual(many(count).slice(0, shown));
	});
});
