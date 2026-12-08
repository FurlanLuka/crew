import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PendingAsk, Session, State } from '../../shared/protocol.js';
import { createInitialState, createSession } from '../../state/reducer.js';
import type { Dictation } from '../use-dictation.js';
import { BottomBar } from './BottomBar.js';

const idle: Dictation = {
	isAvailable: true,
	micStatus: 'idle',
	isDictating: false,
	startedAt: null,
	liveWords: null,
	kept: null,
	isSettling: false,
	takeKept: () => undefined,
	error: null,
	dismissError: () => undefined,
	isDiscardArmed: false,
	start: async () => undefined,
	stop: () => undefined,
	discard: () => undefined,
};

const render = (state: State, dictation: Dictation = idle): string =>
	renderToStaticMarkup(
		<BottomBar
			state={state}
			dictation={dictation}
			box={{ screen: 'home', draft: '', setDraft: () => undefined }}
			send={() => undefined}
		/>,
	);

const STORE = 'store-front/main';

const onSession = (): State => ({
	...createInitialState(),
	view: { kind: 'session', ref: STORE },
	active: [STORE],
	order: [STORE],
	sessions: {
		[STORE]: createSession({
			ref: STORE,
			label: STORE,
			branch: 'b',
			cwd: '/w',
			dirs: [],
			isPinned: false,
		}),
	},
});

describe('BottomBar', () => {
	it('docked: the box for the session on screen and its mic', () => {
		const html = render(onSession());

		expect(html).toContain('aria-label="Type a message"');
		expect(html).toContain(`placeholder="Message ${STORE}…"`);
		expect(html).toContain('aria-label="Dictate"');
	});

	it('a dictation the server could not run → why, beside the box', () => {
		const html = render(onSession(), {
			...idle,
			error: { message: 'Speech recognition failed: bad key' },
		});

		expect(html).toContain('role="alert">Speech recognition failed: bad key');
		expect(html).toContain('Dismiss');
	});

	it('off a session → the box says to open one; the mic still dictates into it', () => {
		const html = render(createInitialState());

		expect(html).toContain('Open a session to write to it');
		expect(html).toContain('aria-label="Dictate"');
	});

	it('no Soniox key → the mic is there but disabled, saying why', () => {
		const html = render(onSession(), { ...idle, isAvailable: false });

		expect(html).toContain('aria-label="Dictation needs a Soniox key"');
		expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Dictation needs a Soniox key"/);
	});

	it('dictating → the live words in the box, read-only, with the clock, Discard and Done; no mic', () => {
		const html = render(onSession(), {
			...idle,
			micStatus: 'live',
			isDictating: true,
			startedAt: Date.now(),
			liveWords: 'ship it, then tell me',
		});

		expect(html).toContain('ship it, then tell me</textarea>');
		expect(html).toContain('readOnly=""');
		expect(html).toContain('dictation-clock');
		expect(html).toContain('>Discard</button>');
		expect(html).toContain('>Done</button>');
		expect(html).not.toContain('aria-label="Dictate"');
	});

	it('a second Discard while words were heard → it asks first', () =>
		expect(
			render(onSession(), {
				...idle,
				isDictating: true,
				startedAt: Date.now(),
				liveWords: 'a long thought',
				isDiscardArmed: true,
			}),
		).toContain('>Discard all?</button>'));

	describe('the queue of the session on screen', () => {
		const withQueue = (patch: Partial<Session> = {}, active: string[] = [STORE]): State => ({
			...createInitialState(),
			view: { kind: 'session', ref: STORE },
			active,
			order: [STORE],
			sessions: {
				[STORE]: {
					...createSession({
						ref: STORE,
						label: STORE,
						branch: 'b',
						cwd: '/w',
						dirs: [],
						isPinned: false,
					}),
					status: 'running',
					queue: [
						{ id: 'q1', text: 'also update the changelog', at: 1 },
						{
							id: 'q2',
							text: 'heads up',
							at: 2,
							info: 'task #3',
						},
					],
					...patch,
				},
			},
		});

		it('folded into the box as "2 queued", saying one came from a task; no list above it', () => {
			const html = render(withQueue());

			expect(html).toContain('aria-label="2 queued, from task #3"');
			expect(html).toContain('<b class="qchip-n">2</b> queued');
			expect(html.indexOf('qchip')).toBeGreaterThan(html.indexOf('vo-composer'));
			expect(html).not.toContain('aria-label="queued"');
			expect(html).not.toContain('also update the changelog');
		});

		it('only your own words queued → no mark from a task', () => {
			const html = render(
				withQueue({ queue: [{ id: 'q1', text: 'also update the changelog', at: 1 }] }),
			);

			expect(html).toContain('aria-label="1 queued"');
			expect(html).not.toContain('dot run');
		});

		it('an inactive session → its queue still shows, beside Activate', () => {
			const html = render(withQueue({}, []));

			expect(html).toContain('isn&#x27;t active');
			expect(html).toContain('aria-label="2 queued, from task #3"');
		});

		it('nothing queued → no chip', () =>
			expect(render(withQueue({ queue: [] }))).not.toContain('qchip'));
	});

	describe('the ask of the session on screen', () => {
		const question: PendingAsk = {
			id: 'q1',
			ref: 'store-front/main',
			at: 1,
			kind: 'question',
			input: {},
			questions: [
				{
					question: 'A new events table, or a column on orders?',
					multiSelect: false,
					options: [{ label: 'A new events table' }, { label: 'A column on orders' }],
				},
			],
		};

		it('docked first in the bar, above the box, with an X to decline it', () => {
			const html = render({
				...createInitialState(),
				view: { kind: 'session', ref: 'store-front/main' },
				asks: [question],
			});

			expect(html.indexOf('aria-label="question"')).toBeGreaterThan(-1);
			expect(html.indexOf('aria-label="question"')).toBeLessThan(html.indexOf('vo-composer'));
			expect(html).toContain('A column on orders');
			expect(html).toContain('aria-label="Decline the question"');
		});

		it('a blocked call and a question together → the blocked one first, both above the box', () => {
			const html = render({
				...createInitialState(),
				view: { kind: 'session', ref: 'store-front/main' },
				asks: [question],
				denials: [
					{
						id: 'd1',
						ref: 'store-front/main',
						toolName: 'Bash',
						summary: 'run rm -rf dist',
						at: 1,
					},
				],
			});

			expect(html.indexOf('aria-label="denied"')).toBeGreaterThan(-1);
			expect(html.indexOf('aria-label="denied"')).toBeLessThan(
				html.indexOf('aria-label="question"'),
			);
			expect(html.indexOf('aria-label="question"')).toBeLessThan(html.indexOf('vo-composer'));
		});

		it("another session's ask stays on its own screen", () =>
			expect(
				render({
					...createInitialState(),
					view: { kind: 'session', ref: 'checkout-api/main' },
					asks: [question],
				}),
			).not.toContain('aria-label="question"'));
	});
});
