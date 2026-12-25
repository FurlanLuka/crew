import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { OPENINGS, readLastHalf, readOpening, writeLastHalf, writeOpening } from './prefs.js';

describe('what this browser remembers', () => {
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

	it('an earlier build opening Chat, or the Voice OS tab → Chat', () => {
		for (const value of ['1', 'os']) {
			saved.set('crew.alwaysVoice', value);
			expect(readOpening()).toBe('chat');
		}

		writeOpening('home');
		expect(readOpening()).toBe('home');
	});

	it('the half chosen last: Set up, else Chat, whatever an earlier build called it', () => {
		writeLastHalf('setup');
		expect(readLastHalf()).toBe('setup');

		for (const value of ['chat', 'voice', 'os']) {
			saved.set('crew.lastHalf', value);
			expect(readLastHalf()).toBe('chat');
		}
	});
});
