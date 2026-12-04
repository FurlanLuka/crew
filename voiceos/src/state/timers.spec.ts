import { describe, expect, it } from 'bun:test';
import { worktree } from '../../test/support/reduce.js';
import { configureLog } from '../log.js';
import { COMMAND_TTL_MS, type Input } from '../shared/protocol.js';
import { PEER_REQUEST_TTL_MS } from './session-asks.js';
import { Store } from './store.js';
import { connectTimers } from './timers.js';

configureLog({ quiet: true });

const STORE = 'store-front/main';
const CHECKOUT = 'checkout-api/main';

interface Timer {
	run: () => void;
	ms: number;
}

// A real Store and its timers, with a setTimer that only records: a test fires each when it wants.
const createHarness = () => {
	const store = new Store();
	const timers: Timer[] = [];

	connectTimers(store, (run, ms) => timers.push({ run, ms }));

	const inputs: Input[] = [
		{ type: 'worktrees', worktrees: [worktree(STORE), worktree(CHECKOUT)] },
		...[STORE, CHECKOUT].flatMap((ref): Input[] => [
			{ type: 'activate', ref },
			{ type: 'session_started', ref },
		]),
	];

	for (const input of inputs) {
		store.dispatch(input);
	}

	return { store, timers };
};

describe('connectTimers', () => {
	it('a held /clear → a timer at COMMAND_TTL_MS; fired → the confirm lapses with its notice', () => {
		const { store, timers } = createHarness();

		store.dispatch({ type: 'send', ref: STORE, text: '/clear' });

		expect(store.state.asks.map((ask) => ask.kind)).toEqual(['command']);
		expect(timers.map((timer) => timer.ms)).toEqual([COMMAND_TTL_MS]);

		timers[0]?.run();

		expect(store.state.asks).toEqual([]);
		expect(
			store.state.sessions[STORE]?.stream.flatMap((item) =>
				item.kind === 'notice' ? [item.text] : [],
			),
		).toContain('The /clear went unconfirmed and was dropped.');
	});

	it("a session's ask of another → a timer at its effect's ms; fired → the card fails", () => {
		const { store, timers } = createHarness();

		store.dispatch({
			type: 'session_ask_requested',
			ref: STORE,
			id: 'r1',
			kind: 'ask',
			session: CHECKOUT,
			text: 'Which port?',
			files: [],
		});

		expect(timers.map((timer) => timer.ms)).toEqual([PEER_REQUEST_TTL_MS]);

		timers[0]?.run();

		expect(
			store.state.sessions[STORE]?.stream.flatMap((item) =>
				item.kind === 'session_ask' ? [item.status] : [],
			),
		).toEqual(['failed']);
	});
});
