import { describe, expect, it } from 'bun:test';
import type { PaneResult } from '../../../shared/os-protocol.js';
import { PaneReports } from './pane-reports.js';

const result = (title: string): PaneResult => ({
	title,
	spokenTitle: `the ${title}`,
	subtitle: '',
	summary: '',
	speech: '',
	size: 'wide',
	context: null,
	entities: [],
	actions: [],
});

/** Describes each result as whatever the test last put there */
const described = (titles: Record<string, string | null>) => (resultId: string) => {
	const title = titles[resultId];

	return title ? result(title) : null;
};

describe('PaneReports', () => {
	it('a marked pane whose description changed → taken, with its pane', () => {
		const reports = new PaneReports();
		reports.seed('r1', result('Two sessions'));
		reports.mark('p1', 'r1');

		expect(reports.collect(described({ r1: 'Three sessions' }))).toEqual([
			{ paneId: 'p1', resultId: 'r1', result: result('Three sessions') },
		]);
	});

	it('a marked pane that reads the same as the server has it → nothing taken, no longer due', () => {
		const reports = new PaneReports();
		reports.seed('r1', result('Two sessions'));
		reports.mark('p1', 'r1');

		expect(reports.collect(described({ r1: 'Two sessions' }))).toEqual([]);
		expect(reports.hasDue).toBe(false);
	});

	it('taken but never sent → still due, taken again', () => {
		const reports = new PaneReports();
		reports.mark('p1', 'r1');
		reports.collect(described({ r1: 'Three sessions' }));

		expect(reports.hasDue).toBe(true);
		expect(reports.collect(described({ r1: 'Three sessions' }))).toHaveLength(1);
	});

	it('sent → not due, and the same description later is not news', () => {
		const reports = new PaneReports();
		reports.mark('p1', 'r1');
		reports.sent(reports.collect(described({ r1: 'Three sessions' })));
		reports.mark('p1', 'r1');

		expect(reports.collect(described({ r1: 'Three sessions' }))).toEqual([]);
	});

	it('back to what the load described → news again (the server has the report, not the load)', () => {
		const reports = new PaneReports();
		reports.seed('r1', result('Two sessions'));
		reports.mark('p1', 'r1');
		reports.sent(reports.collect(described({ r1: 'Three sessions' })));
		reports.mark('p1', 'r1');

		expect(reports.collect(described({ r1: 'Two sessions' }))).toHaveLength(1);
	});

	it('a pane that cannot be described → dropped', () => {
		const reports = new PaneReports();
		reports.mark('p1', 'r1');

		expect(reports.collect(described({ r1: null }))).toEqual([]);
		expect(reports.hasDue).toBe(false);
	});

	it('a result the server let go of → nothing left to report', () => {
		const reports = new PaneReports();
		reports.mark('p1', 'r1');
		reports.mark('p2', 'r2');

		reports.retain(['r2']);

		expect(reports.collect(described({ r1: 'Gone', r2: 'Kept' })).map((r) => r.resultId)).toEqual([
			'r2',
		]);
	});

	it('more due panes than one message carries → sixteen now, the rest stay due', () => {
		const reports = new PaneReports();
		const titles: Record<string, string> = {};

		for (let i = 0; i < 18; i++) {
			reports.mark(`p${i}`, `r${i}`);
			titles[`r${i}`] = `Pane ${i}`;
		}

		const first = reports.collect(described(titles));
		reports.sent(first);

		expect(first).toHaveLength(16);
		expect(reports.collect(described(titles))).toHaveLength(2);
	});
});
