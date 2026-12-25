import { describe, expect, it } from 'bun:test';
import { run, worktree } from '../../test/support/reduce.js';
import type { PendingAsk } from '../shared/protocol.js';
import type { Effect } from '../state/reducer.js';
import { readSessionAsk } from './screen-asks.js';

describe("a setup session's ask: Set up's to answer, never the server's", () => {
	const VM1 = { id: 'vm1', host: 'dev@vm1.example.com', name: 'Build box' };
	const SETUP_REFS = ['setup', 'vm1:setup'];

	const question = (ref: string): PendingAsk => ({
		id: `q-${ref}`,
		ref,
		at: 1,
		kind: 'question',
		input: {},
		questions: [
			{
				question: 'How should the worker reach Redis?',
				multiSelect: false,
				options: [{ label: 'I have Redis on :6379' }, { label: 'Skip the worker' }],
			},
		],
	});

	// This Mac's setup and vm1's, both running, each asking; a worktree session on screen.
	const opened = () =>
		run([
			{ type: 'machines', machines: [VM1] },
			{
				type: 'worktrees',
				worktrees: [
					{ ...worktree('setup'), isPinned: true },
					worktree('store-front/main'),
					{ ...worktree('vm1:setup'), label: 'setup', isPinned: true },
				],
			},
			{ type: 'session_started', ref: 'setup' },
			{
				type: 'machine_resynced',
				id: 'vm1',
				inputs: [{ type: 'session_started', ref: 'vm1:setup' }],
			},
			{ type: 'ask_opened', ask: question('setup') },
			{ type: 'ask_opened', ask: question('vm1:setup') },
		]);

	const resolved = (effects: Effect[]) =>
		effects.flatMap((effect) =>
			effect.type === 'resolve_ask' ? [{ ref: effect.ref, behavior: effect.result.behavior }] : [],
		);

	for (const ref of SETUP_REFS) {
		it(`${ref}: an option clicked → resolved there; ✕ → declined`, () => {
			const start = opened().state;
			const answered = run(
				[
					{
						type: 'answer_question',
						askId: `q-${ref}`,
						answers: { 'How should the worker reach Redis?': 'Skip the worker' },
					},
				],
				{ start },
			);

			expect(resolved(answered.effects)).toEqual([{ ref, behavior: 'allow' }]);
			expect(readSessionAsk(answered.state, ref)).toBeNull();

			const declined = run([{ type: 'decline_question', askId: `q-${ref}` }], { start });

			expect(resolved(declined.effects)).toEqual([{ ref, behavior: 'deny' }]);
			expect(readSessionAsk(declined.state, ref)).toBeNull();
		});
	}
});
