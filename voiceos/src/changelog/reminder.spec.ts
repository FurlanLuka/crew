import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { buildReminder, parseBrief, stripReminder, type Brief } from './reminder.js';

const brief: Brief = {
	current: { n: 3, title: 'Settings page', state: 'open' },
	earlier: [{ n: 1, title: 'Phone alerts (all)', state: 'done' }],
	related: [{ n: 1, title: 'Phone alerts (all)', state: 'done', summary: 'Alerts\nring (once).' }],
};

describe('reminder', () => {
	it('names where the session is, what came before and what is like it, on one line', () => {
		expect(buildReminder(brief)).toBe(
			'(crew\'s changelog: you are on E3 "Settings page". Earlier: E1 "Phone alerts (all)" (done). Like this one: E1 "Phone alerts (all)" (done): "Alerts ring (once)." Mark your reply.)\n\n',
		);
	});

	it('work the developer closed unfinished → never passes for done', () => {
		const closed = { n: 1, title: 'Sounds', state: 'done', outcome: 'Unfinished' } as const;

		expect(buildReminder({ current: closed, earlier: [closed], related: [closed] })).toBe(
			'(crew\'s changelog: you are on E1 "Sounds" (closed unfinished). Earlier: E1 "Sounds" (closed unfinished). Like this one: E1 "Sounds" (closed unfinished) Mark your reply.)\n\n',
		);
	});

	it('with nothing yet → still asks for the mark', () => {
		expect(buildReminder({ current: null, earlier: [], related: [] })).toBe(
			"(crew's changelog: you are on no entry yet. Mark your reply.)\n\n",
		);
	});

	it("taken out again → the developer's words as they were", () => {
		const words = 'Fix it.\n\n(It fails.)\n\nThanks';

		expect(stripReminder(buildReminder(brief) + words)).toBe(words);
		expect(stripReminder(words)).toBe(words);
	});

	it("crew's own answer is read whole; what is no answer is none", () => {
		const golden = new URL('../../testdata/changelog-brief.json', import.meta.url);

		expect(parseBrief(readFileSync(golden, 'utf8'))).toMatchObject({
			current: { n: 3, title: 'Settings page', state: 'open' },
			earlier: [{ n: 2 }, { n: 1 }],
			related: [],
		});
		expect(parseBrief('crew: unknown command')).toBeNull();
	});
});
