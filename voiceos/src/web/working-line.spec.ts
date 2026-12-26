import { describe, expect, it } from 'bun:test';
import type { StreamItem } from '../shared/protocol.js';
import { type WorkingInput, readWorkingState } from './working-line.js';

const tool = (id: string, at: number): StreamItem => ({
	id,
	at,
	kind: 'tool',
	name: 'Bash',
	summary: 'run pnpm test',
});
const result: StreamItem = { id: 'r', at: 9, kind: 'tool_result', ok: true, summary: '' };

const input = (patch: Partial<WorkingInput>): WorkingInput => ({
	status: 'running',
	hasAsk: false,
	isCompacting: false,
	hasDraft: false,
	last: undefined,
	askedAt: 1000,
	...patch,
});

describe('readWorkingState', () => {
	it('running, nothing yet → thinking, since the request', () =>
		expect(readWorkingState(input({}))).toEqual({
			kind: 'thinking',
			since: 1000,
		}));

	it('a tool with no result yet → that tool, since it started: shown on its own line', () =>
		expect(readWorkingState(input({ last: tool('t1', 2000) }))).toEqual({
			kind: 'tool',
			itemId: 't1',
			since: 2000,
		}));

	it('the tool came back → thinking again', () =>
		expect(readWorkingState(input({ last: result }))).toMatchObject({
			kind: 'thinking',
		}));

	it('a reply arriving → nothing more: its caret says it', () =>
		expect(readWorkingState(input({ hasDraft: true }))).toBeNull());

	it('blocked, or a question open for it → waiting on you', () => {
		expect(readWorkingState(input({ status: 'blocked' }))).toEqual({
			kind: 'waiting',
		});
		expect(readWorkingState(input({ hasAsk: true }))).toEqual({ kind: 'waiting' });
	});

	it('idle, stopped or compacting → nothing', () => {
		expect(readWorkingState(input({ status: 'idle' }))).toBeNull();
		expect(readWorkingState(input({ status: 'stopped' }))).toBeNull();
		expect(readWorkingState(input({ isCompacting: true }))).toBeNull();
	});
});
