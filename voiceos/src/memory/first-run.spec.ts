import { describe, expect, it } from 'bun:test';
import { Store } from '../state/store.js';
import type { WorktreeInfo } from '../shared/protocol.js';
import { createFirstRun } from './first-run.js';

const workstream = { ref: 'store-front/main' } as WorktreeInfo;

describe('createFirstRun', () => {
	it('crew has not answered yet → not a first run', () => {
		expect(createFirstRun(new Store()).isOnboarded()).toBe(true);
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
		expect(store.state.onboarded).toBe(true);
	});
});
