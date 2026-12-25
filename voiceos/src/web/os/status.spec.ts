import { describe, expect, it } from 'bun:test';
import { describeUsage, describeUsageShort } from './status.js';

describe('Claude usage in words', () => {
	it('both windows; one alone; none read yet → nothing', () => {
		const usage = { sevenDay: 40, fiveHour: 0, resetsAt: null };

		expect(describeUsageShort(usage)).toBe('week 40% · 5h 0%');
		expect(describeUsage(usage)).toBe('This week 40% · 5-hour window 0%');
		expect(describeUsageShort({ ...usage, fiveHour: null })).toBe('week 40%');
		expect(describeUsageShort({ sevenDay: null, fiveHour: null, resetsAt: null })).toBeNull();
		expect(describeUsage(undefined)).toBeNull();
	});
});
