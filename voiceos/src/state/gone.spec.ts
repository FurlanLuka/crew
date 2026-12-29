import { describe, expect, it } from 'bun:test';
import { listActiveRefs } from '../shared/active.js';
import { readMode } from '../shared/modes.js';
import { listKept } from './gone.js';
import type { Attachment, Input, Session, State } from '../shared/protocol.js';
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
		{ type: 'set_color', ref: REF, color: '#a98bff' },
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

	it('→ its name, color and place go too', () => {
		const { state } = run([gone(null)], { start: start() });

		expect(state.names).toEqual({});
		expect(state.colors).toEqual({});
		expect(state.active).toEqual([OTHER]);
		expect(listKept(state)).toEqual([OTHER]);
	});

	it('one never activated, only colored → still asked about', () => {
		const { state } = run([listed(REF), { type: 'set_color', ref: REF, color: '#a98bff' }]);

		expect(listKept(state)).toEqual([REF]);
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

	it('→ activated first, it stays first', () => {
		const first = run([
			listed(REF, OTHER),
			{ type: 'activate', ref: REF },
			{ type: 'activate', ref: OTHER },
		]).state;
		const active = (...inputs: Input[]) => listActiveRefs(run(inputs, { start: first }).state);

		expect(active(listed(OTHER, NEW), gone(NEW))).toEqual([NEW, OTHER]);
		expect(active(gone(NEW), listed(OTHER, NEW))).toEqual([NEW, OTHER]);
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

	it('→ what an earlier workstream left under the new name gives way', () => {
		const stale: Input[] = [
			listed(REF, OTHER, NEW),
			{ type: 'rename_session', ref: NEW, name: 'billing' },
			{ type: 'set_mode', ref: NEW, mode: 'skip', by: 'page' },
			{ type: 'set_mode', ref: REF, mode: 'auto', by: 'page' },
			gone(NEW),
		];
		const { state } = run(stale, { start: start() });

		expect(state.names).toEqual({ [NEW]: 'shop' });
		expect(readMode(state, NEW)).toBe('auto');
	});

	it('→ words and files that waited go with it, a task’s conversation too', () => {
		const both = run([listed(REF, OTHER, NEW)], { start: start() }).state;
		const queued = { id: 'q1', text: 'and the totals', at: 1 };
		const session = both.sessions[REF];
		const other = both.sessions[NEW];

		if (!session || !other) {
			throw new Error('not listed');
		}

		const file = { id: 'f1', name: 'cart.png' } as Attachment;
		const waiting: State = {
			...both,
			attachments: { [REF]: [file] },
			sessions: {
				...both.sessions,
				[REF]: { ...session, queue: [queued] as Session['queue'] },
				[`${REF}#1`]: { ...session, ref: `${REF}#1` },
				[`${NEW}#1`]: { ...other, ref: `${NEW}#1` },
			},
		};
		const { state } = run([gone(NEW)], { start: waiting });

		expect(state.attachments).toEqual({ [NEW]: [file] });
		expect(state.sessions[NEW]?.queue.map(({ id }) => id)).toEqual(['q1']);
		expect(state.sessions[REF]?.queue).toEqual([]);
		expect(JSON.stringify(state.sessions[`${NEW}#1`]?.stream)).toContain('The cart is fixed.');
	});

	it('→ its color goes with it', () => {
		const { state } = run([listed(OTHER, NEW), gone(NEW)], { start: start() });

		expect(state.colors).toEqual({ [NEW]: '#a98bff' });
	});

	it('an inactive one → its name follows, and nothing starts', () => {
		const asleep = run([{ type: 'deactivate', ref: REF }], { start: start() }).state;
		const { state, effects } = run([listed(OTHER, NEW), gone(NEW)], { start: asleep });

		expect(state.names[NEW]).toBe('shop');
		expect(state.active).toEqual([OTHER]);
		expect(startsOf(effects)).toEqual([]);
	});
});
