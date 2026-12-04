import { describe, expect, it } from 'bun:test';
import { holdFor, REPORT_SETTLE_MS } from './PaneView.js';

describe('holdFor', () => {
	it('never reported → a click goes at once', () => {
		expect(holdFor(null, 100)).toBe(0);
	});

	it('100 ms after a report → it waits the rest of the settle', () => {
		expect(holdFor(1_000, 1_100)).toBe(REPORT_SETTLE_MS - 100);
		expect(holdFor(1_000, 1_100)).toBe(250);
	});

	it('the settle over → at once', () => {
		expect(holdFor(1_000, 1_350)).toBe(0);
		expect(holdFor(1_000, 9_000)).toBe(0);
	});
});
