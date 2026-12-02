import { describe, expect, it } from 'bun:test';
import type { State, WorktreeInfo } from '../shared/protocol.js';
import { createInitialState, createSession } from '../state/reducer.js';
import { findRefsByName, normalizeName } from './refs.js';

const createWorktreeInfo = (ref: string, isPinned = false): WorktreeInfo => ({
	ref,
	label: ref,
	branch: '',
	cwd: '/w',
	dirs: [],
	isPinned,
});

const createState = (patch: Partial<State> = {}): State => {
	const refs = ['store-front/main', 'store-front/wrk1', 'checkout-api/main', 'setup'];
	const sessions = Object.fromEntries(
		refs.map((ref) => [
			ref,
			{ ...createSession(createWorktreeInfo(ref, ref === 'setup')), status: 'idle' as const },
		]),
	);

	return { ...createInitialState(), sessions, order: refs, ...patch };
};

describe('normalizeName', () => {
	it('case, spacing, dashes and number words fold away; "work one" is wrk1', () => {
		expect(normalizeName('Store-Front work one')).toBe('storefrontwrk1');
		expect(normalizeName('store front / wrk 1')).toBe('storefrontwrk1');
		expect(normalizeName('checkout_api main')).toBe('checkoutapimain');
	});
});

describe('findRefsByName', () => {
	it('every candidate answering to the name, none outside the candidates', () => {
		const state = createState();

		expect(findRefsByName(state, 'main', state.order)).toEqual([
			'store-front/main',
			'checkout-api/main',
		]);
		expect(findRefsByName(state, 'the store front main session', ['store-front/wrk1'])).toEqual([]);
		expect(findRefsByName(state, '', state.order)).toEqual([]);
	});

	it('the setup session never answers', () => {
		const state = createState();

		expect(findRefsByName(state, 'setup', state.order)).toEqual([]);
	});

	it("the developer's own name, however it is spelled → that session; the crew words still work", () => {
		const state = createState({ names: { 'store-front/wrk1': 'voice os dev' } });

		for (const phrase of ['voice os dev', 'Voice-OS dev', 'the voice os dev session']) {
			expect(findRefsByName(state, phrase, state.order)).toEqual(['store-front/wrk1']);
		}

		expect(findRefsByName(state, 'store front work one', state.order)).toEqual([
			'store-front/wrk1',
		]);
	});
});
