import { afterEach, describe, expect, it } from 'bun:test';
import {
	forgetUpdateCheck,
	keepUpdateCheck,
	needsUpdateCheck,
	readUpdateCheck,
	watchUpdateCheck,
} from './update-check.js';

const MINUTE = 60_000;
const OUT = { current: '8.1.0', latest: '8.2.0', available: true };

describe('the last answer about a newer crew', () => {
	afterEach(forgetUpdateCheck);

	it('none yet → asked; kept → not again within the hour', () => {
		expect(needsUpdateCheck(0)).toBe(true);
		keepUpdateCheck(OUT, 0);
		expect(needsUpdateCheck(59 * MINUTE)).toBe(false);
		expect(needsUpdateCheck(60 * MINUTE)).toBe(true);
	});

	it('one that could not ask → the earlier one stays, and it is asked again', () => {
		const failed = {
			current: '8.1.0',
			latest: '',
			available: false,
			error: 'could not reach github.com',
		};

		keepUpdateCheck(failed, 0);
		expect(needsUpdateCheck(1)).toBe(true);
		keepUpdateCheck(OUT, 0);
		keepUpdateCheck(failed, 1);
		expect(readUpdateCheck()).toEqual(OUT);
		// Another crew installed since: what was known is about the one before it.
		keepUpdateCheck({ ...failed, current: '8.2.0' }, 2);
		expect(readUpdateCheck()?.current).toBe('8.2.0');
		expect(needsUpdateCheck(3)).toBe(true);
	});

	it('an update installed → forgotten, and who watches hears it', () => {
		const heard: unknown[] = [];
		const stop = watchUpdateCheck((check) => heard.push(check?.latest ?? null));

		keepUpdateCheck(OUT);
		forgetUpdateCheck();
		stop();
		keepUpdateCheck(OUT);
		expect(heard).toEqual(['8.2.0', null]);
	});
});
