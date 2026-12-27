import { describe, expect, it } from 'bun:test';
import type { Input, State } from '../shared/protocol.js';
import { run, worktree } from '../../test/support/reduce.js';

const REF = 'store-front/main';
const NEW = 'store-front/cart';
const OTHER = 'signals/main';

const listed = (...refs: string[]): Input => ({ type: 'worktrees', worktrees: refs.map(worktree) });

const start = (): State =>
	run([
		listed(REF, OTHER),
		{ type: 'activate', ref: OTHER },
		{ type: 'activate', ref: REF },
		{ type: 'rename_session', ref: REF, name: 'shop' },
		{ type: 'set_mode', ref: REF, mode: 'skip', by: 'page' },
		{ type: 'assistant_text', ref: REF, text: 'The cart is fixed.' },
	]).state;

const gone = (movedTo: string | null): Input => ({ type: 'workstream_gone', ref: REF, movedTo });

const startsOf = (effects: { type: string }[]) =>
	effects.filter((effect) => effect.type === 'worker_start');

describe('workstream_gone, removed', () => {
	it('→ made again under its name, it starts in Auto', () => {
		const before = start();
		const { state } = run([gone(null), listed(OTHER), listed(OTHER, REF)], { start: before });

		expect(before.modes[REF]).toEqual({ mode: 'skip' });
		expect(state.modes[REF]).toBeUndefined();
	});

	it('→ another workstream keeps its mode', () => {
		const { state } = run(
			[{ type: 'set_mode', ref: OTHER, mode: 'plan', by: 'page' }, gone(null)],
			{
				start: start(),
			},
		);

		expect(state.modes[OTHER]).toEqual({ mode: 'plan' });
	});
});

describe('workstream_gone, renamed', () => {
	it('→ its mode, name and place follow, and its Claude starts there', () => {
		const { state, effects } = run([listed(OTHER, NEW), gone(NEW)], { start: start() });

		expect(state.modes).toEqual({ [NEW]: { mode: 'skip' } });
		expect(state.names).toEqual({ [NEW]: 'shop' });
		expect(state.active).toEqual([OTHER, NEW]);
		expect(startsOf(effects)).toEqual([
			expect.objectContaining({ ref: NEW, mode: 'bypassPermissions' }),
		]);
	});

	it('→ heard of before the new one is listed, it starts once it is', () => {
		const heard = run([gone(NEW)], { start: start() });
		const { effects } = run([listed(OTHER, NEW)], { start: heard.state });

		expect([...startsOf(heard.effects), ...startsOf(effects)]).toEqual([
			expect.objectContaining({ ref: NEW }),
		]);
	});

	it('→ what was said shows on under the new name', () => {
		const { state } = run([listed(REF, OTHER, NEW), gone(NEW)], { start: start() });

		expect(JSON.stringify(state.sessions[NEW]?.stream)).toContain('The cart is fixed.');
	});

	it('→ its group keeps it', () => {
		const grouped = run([{ type: 'create_group', refs: [OTHER, REF], name: 'cart work' }], {
			start: start(),
		}).state;
		const { state } = run([listed(OTHER, NEW), gone(NEW)], { start: grouped });

		expect(state.groups[0]?.refs).toEqual([OTHER, NEW]);
	});

	it('an inactive one → its name follows, and nothing starts', () => {
		const asleep = run([{ type: 'deactivate', ref: REF }], { start: start() }).state;
		const { state, effects } = run([listed(OTHER, NEW), gone(NEW)], { start: asleep });

		expect(state.names[NEW]).toBe('shop');
		expect(state.active).toEqual([OTHER]);
		expect(startsOf(effects)).toEqual([]);
	});
});
