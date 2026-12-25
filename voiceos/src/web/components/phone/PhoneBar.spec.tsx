import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { State } from '../../../shared/protocol.js';
import { createInitialState, createSession } from '../../../state/reducer.js';
import type { Dictation } from '../../use-dictation.js';
import { PhoneBar } from './PhoneBar.js';

const STORE = 'store-front/main';

const dictation = (extra: Partial<Dictation> = {}): Dictation => ({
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
	...extra,
});

const onSession = (): State => {
	const state = createInitialState();

	return {
		...state,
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
		active: [STORE],
		order: [STORE],
		view: { kind: 'session', ref: STORE },
	};
};

const render = (input: Dictation, state: State = onSession(), hasChips = false): string =>
	renderToStaticMarkup(
		<PhoneBar
			state={state}
			dictation={input}
			box={{ screen: 'home', draft: '', setDraft: () => undefined }}
			hasChips={hasChips}
			send={() => undefined}
		/>,
	);

describe('PhoneBar', () => {
	it('on a session: a message box named after it, and the mic on the right', () => {
		const html = render(dictation());

		expect(html).toContain('placeholder="Message store-front/main"');
		expect(html).toContain('aria-label="Dictate"');
	});

	it('a dictation the server could not run → why, above the bar', () => {
		const html = render(dictation({ error: { message: 'Dictation needs a Soniox key' } }));

		expect(html).toContain('role="alert">Dictation needs a Soniox key');
	});

	it('dictating: the live words in the middle, the bar lit, Discard and Done on the right', () => {
		const html = render(
			dictation({
				micStatus: 'live',
				isDictating: true,
				startedAt: 1,
				liveWords: 'Also make the search ignore accents',
			}),
		);

		expect(html).toContain('Also make the search ignore accents');
		expect(html).toContain(' hot');
		expect(html).toContain(' tall');
		expect(html).toContain('aria-label="Discard"');
		expect(html).toContain('aria-label="Done"');
		expect(html).not.toContain('<textarea');
		expect(html).not.toContain('aria-label="Dictate"');
	});

	it('dictating, nothing heard yet → a hint, never an empty bar', () =>
		expect(render(dictation({ isDictating: true, startedAt: 1 }))).toContain(
			'Dictating: take your time',
		));

	it('no Soniox key → no mic, typing as always', () => {
		const html = render(dictation({ isAvailable: false }));

		expect(html).not.toContain('aria-label="Dictate"');
		expect(html).toContain('<textarea');
	});

	it('off a session (Home, Settings): no box, no keyboard for nothing; the mic still dictates', () => {
		const html = render(dictation(), { ...onSession(), view: { kind: 'settings' } });

		expect(html).not.toContain('<textarea');
		expect(html).toContain('Open a session to type');
		expect(html).toContain('aria-label="Dictate"');
	});

	it('an iPad: the mode and the model in the field; a phone has one icon for them', () => {
		const state = onSession();
		const withModel: State = {
			...state,
			sessions: { [STORE]: { ...state.sessions[STORE]!, model: 'claude-opus-5-5[1m]' } },
		};
		const html = render(dictation(), withModel, true);

		expect(html).toContain('aria-label="Permission mode: Auto"');
		expect(html).toContain('>Opus 5.5<');
		expect(html).toContain('placeholder="Message"');
		const phone = render(dictation(), withModel);
		expect(phone).not.toContain('perm-chip');
		expect(phone).toContain('aria-label="Model, permissions and context"');
	});

	it('off a session there is nothing to choose a model for', () =>
		expect(render(dictation(), { ...onSession(), view: { kind: 'settings' } }, true)).not.toContain(
			'mbar-chips',
		));

	it('off a session, no settings icon either', () =>
		expect(render(dictation(), { ...onSession(), view: { kind: 'settings' } })).not.toContain(
			'menu-btn',
		));

	it('no attachments', () => expect(render(dictation())).not.toContain('att-clip'));

	it('a refused mic: what to do, above the bar', () => {
		const html = render(dictation({ micStatus: 'denied' }));

		expect(html).toContain('class="phone-note mic-help" role="alert"');
		expect(html).toContain('then tap the mic again');
	});

	it('a task on screen whose workstream is gone → never an Activate bar', () => {
		const task = 'store-front/main#3';
		const state = onSession();
		const html = render(dictation(), {
			...state,
			sessions: { [task]: { ...state.sessions[STORE]!, ref: task } },
			active: [],
			view: { kind: 'session', ref: task },
		});

		expect(html).not.toContain('Activate');
		expect(html).toContain('<textarea');
	});

	it('an inactive session on screen: only the way to activate it', () => {
		const html = render(dictation(), { ...onSession(), active: [] });

		expect(html).toContain('isn&#x27;t active');
		expect(html).toContain('Activate');
	});
});
