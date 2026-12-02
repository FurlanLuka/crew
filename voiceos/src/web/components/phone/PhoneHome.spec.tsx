import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PendingAsk, Session, State } from '../../../shared/protocol.js';
import type { TaskInfo } from '../../../shared/tasks.js';
import { createInitialState, createSession } from '../../../state/reducer.js';
import { PhoneHome } from './PhoneHome.js';

const session = (ref: string, patch: Partial<Session> = {}): Session => ({
	...createSession({ ref, label: ref, branch: 'b', cwd: '/w', dirs: [], isPinned: false }),
	status: 'idle',
	...patch,
});

const QUESTION: PendingAsk = {
	id: 'a1',
	ref: 'checkout-api/main',
	at: 1,
	kind: 'question',
	input: {},
	questions: [{ question: 'Merge it now?', multiSelect: false, options: [{ label: 'Yes' }] }],
};

const task = (n: number, status: TaskInfo['status']): TaskInfo => ({
	n,
	id: `t${n}`,
	title: `Task ${n}`,
	status,
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-01T10:00:00Z',
	updated: '2026-12-01T10:00:00Z',
});

const stateOf = (patch: Partial<State> = {}): State => {
	const sessions = [
		session('store-front/main'),
		session('store-front/search'),
		session('checkout-api/main', { status: 'blocked' }),
	];

	return {
		...createInitialState(),
		sessions: Object.fromEntries(sessions.map((item) => [item.ref, item])),
		order: sessions.map((item) => item.ref),
		active: ['store-front/main', 'checkout-api/main'],
		asks: [QUESTION],
		tasks: { 'store-front/main': [task(1, 'done'), task(2, 'working')] },
		...patch,
	};
};

const render = (state: State) =>
	renderToStaticMarkup(<PhoneHome state={state} dispatch={() => undefined} />);

describe('PhoneHome', () => {
	it('workstreams under their project, each with its task counts', () => {
		const html = render(stateOf());

		expect(html).toMatch(
			/aria-label="store-front"[\s\S]*?data-ref="store-front\/main"[\s\S]*?1 done · 2 tasks[\s\S]*?data-ref="store-front\/search"[\s\S]*?No tasks[\s\S]*?aria-label="checkout-api"/,
		);
		expect(html).toContain('3 workstreams in 2 projects.');
	});

	it('the one that asked: what it asks, with a badge; an inactive one dimmed and saying so', () => {
		const html = render(stateOf());

		expect(html).toContain('class="ph-row waiting" data-ref="checkout-api/main"');
		expect(html).toContain('Asks: Merge it now?');
		expect(html.match(/ph-badge/g)).toHaveLength(1);
		expect(html).toMatch(/ph-row off" data-ref="store-front\/search"[\s\S]*?Not active/);
	});

	it('groups first, in their colour; the rest under their projects', () => {
		const html = render(
			stateOf({
				groups: [
					{
						id: 'g1',
						name: 'Work',
						color: 'blue',
						refs: ['checkout-api/main', 'store-front/main'],
					},
				],
				active: ['checkout-api/main', 'store-front/main'],
			}),
		);

		expect(html).toContain(
			'data-color="blue" aria-label="Work"><h2 class="ph-cap"><span class="ph-swatch" aria-hidden="true"></span>Work</h2>',
		);
		expect([...html.matchAll(/data-ref="([^"]+)"/g)].map((match) => match[1])).toEqual([
			'checkout-api/main',
			'store-front/main',
			'store-front/search',
		]);
		expect(html).not.toContain('aria-label="checkout-api"');
	});

	it('no workstreams: the empty state', () =>
		expect(render(stateOf({ sessions: {}, order: [] }))).toContain('No workstreams yet'));
});
