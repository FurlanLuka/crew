import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../state/store.js';
import { configureLog } from '../log.js';
import type { FirstRunState } from '../shared/protocol.js';
import { loadFirstRun, persistFirstRun } from './onboarded.js';

configureLog({ quiet: true });

const scratch = () => join(mkdtempSync(join(tmpdir(), 'voiceos-onboarded-')), 'onboarded.json');

describe('the first run on disk', () => {
	it.each<[string, string | null, FirstRunState]>([
		['no file', null, 'new'],
		['a broken one', '{not json', 'new'],
		['an earlier release, done', '{"onboarded":true}', 'done'],
		['an earlier release, not done', '{"onboarded":false}', 'new'],
		['under way', '{"onboarded":false,"isUnderway":true}', 'underway'],
	])('%s → its state', (_, saved, state) => {
		const file = scratch();

		if (saved !== null) {
			writeFileSync(file, saved);
		}

		expect(loadFirstRun(file)).toBe(state);
	});

	it('each change is saved, and the next boot goes on from it; an earlier release reads `onboarded`', () => {
		const file = scratch();
		const store = new Store();

		persistFirstRun({ store, file });

		for (const firstRun of ['underway', 'done', 'underway', 'new'] as const) {
			store.dispatch({ type: 'set_first_run', firstRun });
			expect(loadFirstRun(file)).toBe(firstRun);
			expect(JSON.parse(readFileSync(file, 'utf8')).onboarded).toBe(firstRun === 'done');

			const next = new Store();

			persistFirstRun({ store: next, file });
			expect(next.state.firstRun).toBe(firstRun);
		}
	});
});
