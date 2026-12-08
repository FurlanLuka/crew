import { describe, expect, it } from 'bun:test';
import type { Narration } from './narrator-prompt.js';
import { narrateFromTag, settleOwedReport } from './turn.js';

describe('settleOwedReport', () => {
	const narration = (patch: Partial<Narration>): Narration => ({
		speak: true,
		needs_user: false,
		priority: 'normal',
		text: '',
		...patch,
	});

	it('nothing owed → the narration as it was', () => {
		const quiet = narration({ speak: false, priority: 'low' });
		expect(settleOwedReport({ narration: quiet, isOwed: false, sessionText: 'x' })).toBe(quiet);
	});

	it('the narrator stayed silent → spoken, high, its own words kept', () => {
		expect(
			settleOwedReport({
				narration: narration({ speak: false, priority: 'low', text: 'Three timeouts.' }),
				isOwed: true,
				sessionText: 'x',
			}),
		).toMatchObject({ speak: true, priority: 'high', text: 'Three timeouts.' });
	});

	it("nothing written by the narrator → the session's first sentence; nothing at all → it finished", () => {
		const settle = (sessionText: string) =>
			settleOwedReport({ narration: narration({ speak: false }), isOwed: true, sessionText }).text;

		expect(settle("I couldn't read the logs: permission denied. Details follow.")).toBe(
			"I couldn't read the logs: permission denied.",
		);
		expect(settle('')).toBe('It finished.');
	});
});

describe('narrateFromTag', () => {
	it("the session's own line → spoken as it is, high; a question waits on the developer", () => {
		expect(narrateFromTag({ text: 'Tests pass.', isAsking: false })).toEqual({
			speak: true,
			needs_user: false,
			priority: 'high',
			text: 'Tests pass.',
		});
		expect(narrateFromTag({ text: 'Push it?', isAsking: true }).needs_user).toBe(true);
	});
});
