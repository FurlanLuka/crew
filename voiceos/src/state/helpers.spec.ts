import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { readSessionLabel } from '../shared/machines.js';
import { run, worktree } from '../../test/support/reduce.js';
import { createStreamItem, releaseRefs, truncateText } from './helpers.js';
import { createInitialState } from './reducer.js';

describe('truncateText', () => {
	it('short text is kept whole', () => expect(truncateText('abc', 5)).toBe('abc'));
	it('long text is cut to the limit, marked with an ellipsis', () =>
		expect(truncateText('abcdef', 3)).toBe('abc…'));
});

describe('createStreamItem', () => {
	const textOf = (text: string) =>
		createStreamItem({
			observation: { type: 'assistant_text', ref: 'store-front/main', text },
			id: 'm1',
			at: 1,
		});

	it('a message with a spoken line → that line kept beside the shown text', () =>
		expect(textOf('<spoken>Tests pass.</spoken>\nAll 96.')).toEqual({
			id: 'm1',
			at: 1,
			kind: 'text',
			text: 'Tests pass.\n\nAll 96.',
			spoken: 'Tests pass.',
		}));

	it('one without → only its text', () =>
		expect(textOf('All 96.')).toEqual({ id: 'm1', at: 1, kind: 'text', text: 'All 96.' }));
});

describe('what a session is called', () => {
	const REMOTE = 'vm1:crew/main';
	const state = (extra: Input[] = []): State =>
		run([
			{ type: 'machines', machines: [{ id: 'vm1', host: 'vm1', name: 'Personal' }] },
			{
				type: 'worktrees',
				worktrees: [worktree('crew/main'), { ...worktree(REMOTE), label: 'crew/main' }],
			},
			{ type: 'machine_resynced', id: 'vm1', inputs: [] },
			...extra,
		]).state;
	it("no name → crew's label; a ref crew does not have → its local ref", () => {
		expect(readSessionLabel(state(), REMOTE)).toBe('crew/main');
		expect(readSessionLabel(state(), 'vm1:crew/wrk9')).toBe('crew/wrk9');
	});
});

describe('releaseRefs', () => {
	const base = (): State => ({
		...createInitialState(),
		denials: [
			{ id: 'd', ref: 'a', toolName: 'Bash', summary: 'rm', at: 1 },
			{ id: 'e', ref: 'b', toolName: 'Bash', summary: 'rm', at: 1 },
		],
	});

	it("a gone ref's denials go; the others' stay", () => {
		const released = releaseRefs(base(), (ref) => ref === 'a');

		expect(released.denials.map((denial) => denial.ref)).toEqual(['b']);
	});

	it('nothing gone → everything kept', () => {
		const state = base();

		expect(releaseRefs(state, () => false)).toEqual(state);
	});
});
