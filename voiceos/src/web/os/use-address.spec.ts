import { describe, expect, it } from 'bun:test';
import type { Screen } from './nav.js';
import { summary, task } from './spec-fixtures.js';
import { followCards, readAddress } from './use-address.js';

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

describe('followCards', () => {
	const cards = (mainId: string | null, ...paneIds: string[]) => ({ mainId, paneIds });

	it('another card opened over the first, or where there was none → left', () => {
		expect(followCards('p1', cards('p2', 'p2', 'p1')).isLeft).toBe(true);
		expect(followCards(null, cards('p1', 'p1')).isLeft).toBe(true);
	});

	it('the first closed by itself → not left, nor by Home or a parked card taking its place', () => {
		const closed = followCards('p1', cards(null));

		expect(closed.isLeft).toBe(false);
		expect(followCards(closed.anchor, cards('home', 'home')).isLeft).toBe(false);
		expect(followCards('p1', cards('p2', 'p2'))).toEqual({ anchor: 'p2', isLeft: false });
	});

	it('the workspace made anew → begins again', () => {
		const lost = followCards('p1', null);

		expect(lost).toEqual({ anchor: undefined, isLeft: false });
		expect(followCards(lost.anchor, cards(null))).toEqual({ anchor: null, isLeft: false });
	});
});
