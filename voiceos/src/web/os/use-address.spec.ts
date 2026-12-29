import { describe, expect, it } from 'bun:test';
import type { Screen } from './nav.js';
import { summary, task } from './spec-fixtures.js';
import { followCard, readAddress } from './use-address.js';

const REF = 'store-front/main';

const read = (address: Screen | null, patch: Partial<Parameters<typeof readAddress>[0]> = {}) =>
	readAddress({ address, sessions: [summary(REF)], tasks: [], gone: [], isLate: false, ...patch });

const at = (ref: string): Screen => ({ kind: 'session', ref });

describe('readAddress', () => {
	it.each<[string, Screen | null]>([
		['none', null],
		['no session', { kind: 'home' }],
		['a listed one', at(REF)],
		['Setup, listed or not', at('setup')],
	])('%s → opened at once', (_name, address) => expect(read(address)).toEqual({ kind: 'open' }));

	it('not listed → waited for, until it is, or for long enough', () => {
		const address = at('vm1:signals/main');

		expect(read(address)).toEqual({ kind: 'waiting' });
		expect(read(address, { sessions: [summary('vm1:signals/main')] })).toEqual({ kind: 'open' });
		expect(read(address, { isLate: true })).toMatchObject({
			words: expect.stringContaining('may be out of reach'),
		});
	});

	it('removed, or called something else now → said, a task by its workstream', () => {
		const gone = (movedTo: string | null) => ({ gone: [{ ref: 'a/old', movedTo }] });

		expect(read(at('a/old'), gone(null))).toMatchObject({ words: 'a/old is no longer in crew.' });
		expect(read(at('a/old#2'), gone('a/new'))).toMatchObject({
			words: 'a/old is called a/new now. Open it from Sessions.',
		});
	});

	it('a task closed since → said at once; one crew has not listed → waited for, never called gone', () => {
		const tasks = [task(1, { isClosed: true })];

		expect(read(at(`${REF}#1`), { tasks })).toMatchObject({ words: `Task ${REF}#1 is closed.` });
		expect(read(at(`${REF}#2`), { tasks })).toEqual({ kind: 'waiting' });
		expect(read(at(`${REF}#2`), { tasks, isLate: true })).toMatchObject({
			words: `Couldn't open ${REF}#2: crew doesn't list it now.`,
		});
	});
});

describe('followCard', () => {
	const card = (id: string, own: { isHome?: boolean; isRemoved?: boolean } = {}) => ({
		id,
		isHome: false,
		isRemoved: false,
		...own,
	});
	const home = card('home', { isHome: true });

	// Whether the developer left, looked at after each change in turn.
	const follow = (...cards: Parameters<typeof followCard>[1][]): boolean => {
		let anchor: Parameters<typeof followCard>[0];

		return cards.some((each) => {
			const followed = followCard(anchor, each);

			anchor = followed.anchor;

			return followed.isLeft;
		});
	};

	it('another card, however it came: opened, changed in place, gone back to → left', () => {
		expect(follow(card('p1'), card('p2'))).toBe(true);
		expect(follow(home, card('p1'))).toBe(true);
		expect(follow(card('p1'), home)).toBe(true);
	});

	it('a card opened where there was none → left', () => {
		expect(follow(undefined, null, card('p1'))).toBe(true);
	});

	it('the same card, looked at again → not left', () => {
		expect(follow(card('p1'), card('p1'))).toBe(false);
	});

	it('its workstream gone → not left by what takes its place; the next change is', () => {
		const removed = card('p1', { isRemoved: true });

		expect(follow(card('p1'), removed, card('p2'))).toBe(false);
		expect(follow(card('p1'), removed, null, null, home)).toBe(false);
		expect(follow(card('p1'), removed, card('p2'), card('p3'))).toBe(true);
	});

	it('the workspace made anew → not left, nor by the Home it opens', () => {
		expect(follow(card('p1'), undefined, null, null, home)).toBe(false);
	});
});
