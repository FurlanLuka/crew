import { describe, expect, it } from 'bun:test';
import { Store } from '../state/store.js';
import type { WorktreeInfo } from '../shared/protocol.js';
import { createFirstRun } from './first-run.js';

const workstream = { ref: 'store-front/main' } as WorktreeInfo;

describe('createFirstRun', () => {
	it('crew has not answered yet → not a first run', () => {
		expect(createFirstRun(new Store()).isOnboarded()).toBe(true);
	});

	it('asked before crew answered → waits for its list; an answer that never comes is not waited for', async () => {
		const firstRun = createFirstRun(new Store(), 5_000);
		const known = firstRun.known().then(() => firstRun.isOnboarded());

		firstRun.noteListed([]);
		expect(await known).toBe(false);

		const silent = createFirstRun(new Store(), 5);

		await silent.known();
		expect(silent.isOnboarded()).toBe(true);
	});

	it('crew has nothing → a first run, until it is finished', () => {
		const firstRun = createFirstRun(new Store());

		firstRun.noteListed([]);
		expect(firstRun.isOnboarded()).toBe(false);

		firstRun.finish();
		expect(firstRun.isOnboarded()).toBe(true);
	});

	it('a workstream was there once → over for good, also when emptied later', () => {
		const store = new Store();
		const firstRun = createFirstRun(store);

		firstRun.noteListed([workstream]);
		firstRun.noteListed([]);

		expect(firstRun.isOnboarded()).toBe(true);
		expect(store.state.firstRun).toBe('done');
	});

	it('the first workstream listed while it is under way → it goes on until finished', () => {
		const firstRun = createFirstRun(new Store());

		firstRun.noteListed([]);
		firstRun.begin();
		firstRun.noteListed([workstream]);
		expect([firstRun.isOnboarded(), firstRun.isUnderway()]).toEqual([false, true]);

		firstRun.finish();
		expect([firstRun.isOnboarded(), firstRun.isUnderway()]).toEqual([true, false]);
	});

	it('under way, crew not answering after a restart → still shown', () => {
		const store = new Store();

		store.dispatch({ type: 'set_first_run', firstRun: 'underway' });
		expect(createFirstRun(store).isOnboarded()).toBe(false);
	});

	it('left, then begun again → it ends again', () => {
		const firstRun = createFirstRun(new Store());

		firstRun.finish();
		firstRun.begin();
		expect(firstRun.isOnboarded()).toBe(false);

		firstRun.finish();
		expect(firstRun.isOnboarded()).toBe(true);
	});
});
