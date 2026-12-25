import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
	decideOpening,
	OPENINGS,
	readAlwaysChat,
	readOpening,
	writeAlwaysChat,
	writeOpening,
} from './prefs.js';

describe('decideOpening', () => {
	it.each([
		[true, 'chat', false, 'chat'],
		[true, 'os', false, 'os'],
		[true, 'home', false, null],
		// A first run: Home stays for Chat; Voice OS works with no repos.
		[true, 'chat', true, null],
		[true, 'home', true, null],
		[true, 'os', true, 'os'],
		// crew's reads not back yet: nothing decided.
		[true, 'os', null, null],
		// The crew mark, a link to Home: always Home.
		[false, 'chat', false, null],
		[false, 'os', false, null],
	] as const)(
		'fresh %p, opens on %p, first run %p → %p',
		(isFreshHome, opening, isFirstRun, expected) => {
			expect(decideOpening({ isFreshHome, opening, isFirstRun })).toBe(expected);
		},
	);
});

describe('what crew opens on, as saved', () => {
	let saved: Map<string, string>;

	beforeEach(() => {
		saved = new Map();
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			writable: true,
			value: {
				getItem: (key: string) => saved.get(key) ?? null,
				setItem: (key: string, value: string) => saved.set(key, value),
			},
		});
	});

	afterEach(() => {
		Reflect.deleteProperty(globalThis, 'localStorage');
	});

	it('nothing saved → Home', () => {
		expect(readOpening()).toBe('home');
	});

	it('each choice reads back', () => {
		for (const opening of OPENINGS) {
			writeOpening(opening);
			expect(readOpening()).toBe(opening);
		}
	});

	it('“Always open Chat” from an earlier build → Chat, and unticking it → Home', () => {
		writeAlwaysChat(true);
		expect([...saved.values()]).toEqual(['1']);
		expect(readOpening()).toBe('chat');
		writeAlwaysChat(false);
		expect(readOpening()).toBe('home');
		writeOpening('os');
		expect(readAlwaysChat()).toBe(false);
	});
});
