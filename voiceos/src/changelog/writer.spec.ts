import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CrewRunner } from '../crew/adapter.js';
import { buildWriteUpRequest, parseJobs, readWriteUp } from './write-up.js';
import { ChangelogWriter } from './writer.js';

const DUE = readFileSync(new URL('../../testdata/changelog-due.json', import.meta.url), 'utf8');
const [closing, open] = parseJobs(DUE);

if (!closing || !open) {
	throw new Error('the golden holds a closing entry and an open one');
}

const ANSWER = JSON.stringify({
	title: 'Phone alerts',
	summary: 'A phone rings when a session asks.',
	steps: [{ item: 4, kind: 'shipped', text: 'The alerts were merged.' }],
	finished: true,
	outcome: 'Merged',
	same_as: 0,
	continues: 0,
});

describe('the write-up', () => {
	it('an entry that is over → the log by number, and the entries it could belong with', () => {
		const request = buildWriteUpRequest(closing);

		expect(request).toContain('[1] 2026-12-01 09:30 Developer: Send me an alert on the phone');
		expect(request).toContain('[4] 2026-12-01 09:42 Merged: #121 Alerts for asks');
		expect(request).toContain('The entry is over');
		expect(request).toContain('2: Retry button (open, begun 2026-12-01 10:00).');
	});

	it('an entry still open → no other entries to pair it with', () => {
		const request = buildWriteUpRequest(open);

		expect(request).toContain('still being worked on');
		expect(request).not.toContain('<other_entries>');
	});

	it('an answer in prose or a fence → its object, with what was read', () => {
		expect(readWriteUp(closing, `Here:\n\`\`\`json\n${ANSWER}\n\`\`\``)).toMatchObject({
			rev: 1,
			read: [1, 2, 3, 4],
			outcome: 'Merged',
			steps: [{ item: 4 }],
		});
	});

	it('parts left out → read without them; no summary → no write-up', () => {
		expect(readWriteUp(open, '{"summary":"Fixed."}')).toMatchObject({
			title: '',
			steps: [],
			finished: false,
			same_as: 0,
		});
		expect(readWriteUp(open, '{"title":"x"}')).toBeNull();
		expect(readWriteUp(open, 'I cannot do that.')).toBeNull();
	});
});

interface HarnessParams {
	answers?: unknown[][];
	writeCode?: number;
	claude?: string | null;
}

const createWriter = ({ answers = [], writeCode = 0, claude = '/c' }: HarnessParams = {}) => {
	const calls: string[] = [];
	const asked: Record<string, unknown>[] = [];
	const clock = { now: 1_000 };
	const run: CrewRunner = async (args) => {
		calls.push(args.slice(1).join(' '));

		return { code: args[1] === '_write' ? writeCode : 0, stdout: DUE, stderr: '' };
	};
	const runQuery = (({ options }: { options: Record<string, unknown> }) => {
		asked.push(options);

		const messages = answers.shift() ?? [
			{ type: 'result', subtype: 'success', is_error: false, result: ANSWER },
		];

		return (async function* () {
			yield* messages;
		})();
	}) as never;
	const writer = new ChangelogWriter({
		run,
		env: { HOME: '/h' },
		findClaude: () => claude,
		dir: mkdtempSync(join(tmpdir(), 'crew-writer-')),
		runQuery,
		now: () => clock.now,
	});

	return { writer, calls, asked, clock };
};

const REFUSED = [
	{ type: 'assistant', error: 'rate_limit' },
	{ type: 'result', subtype: 'success', is_error: true, result: 'limit reached' },
];

describe('ChangelogWriter', () => {
	it('writes up each entry that is due, with a model that can do nothing but answer', async () => {
		const { writer, calls, asked } = createWriter();

		await writer.look();

		expect(calls.filter((call) => call.startsWith('_write')).sort()).toEqual([
			'_write store-front/main 1',
			'_write store-front/main 2',
			'_write store-front/main 3',
		]);
		expect(asked[0]).toMatchObject({
			model: 'claude-sonnet-5-6',
			tools: [],
			settingSources: [],
			strictMcpConfig: true,
			persistSession: false,
		});
	});

	it('Claude refuses → says why once, waits, and clears it with the next write-up', async () => {
		const { writer, calls, asked, clock } = createWriter({ answers: [REFUSED, REFUSED] });

		await writer.look();
		expect(calls).toEqual(['_due', '_paused limit']);

		clock.now += 60_000;
		await writer.look();
		expect(asked).toHaveLength(2);

		clock.now += 5 * 60_000;
		await writer.look();
		expect(calls.filter((call) => call.startsWith('_paused'))).toEqual([
			'_paused limit',
			'_paused',
		]);
		expect(calls.filter((call) => call.startsWith('_write'))).toHaveLength(3);
	});

	it('an answer that is none → that entry waits, the others are written', async () => {
		const nonsense = [{ type: 'result', subtype: 'success', is_error: false, result: 'No.' }];
		const { writer, calls, asked } = createWriter({ answers: [nonsense] });

		await writer.look();
		expect(calls.filter((call) => call.startsWith('_write'))).toHaveLength(2);

		// Still due as far as crew knows, and not asked again yet
		await writer.look();
		expect(asked).toHaveLength(5);
	});

	it('one that fails → only that entry waits; two in a row → all of them, and it is said', async () => {
		const failed = [{ type: 'result', subtype: 'error_during_execution', is_error: true }];
		const one = createWriter({ answers: [failed] });

		await one.writer.look();
		expect(one.calls.filter((call) => call.startsWith('_write'))).toHaveLength(2);
		expect(one.calls).not.toContain('_paused error');

		const two = createWriter({ answers: [failed, failed] });

		await two.writer.look();
		expect(two.calls).toContain('_paused error');
	});

	it('crew does not take it → not asked again at once', async () => {
		const { writer, asked } = createWriter({ writeCode: 1 });

		await writer.look();
		await writer.look();
		expect(asked).toHaveLength(3);
	});

	it('no Claude Code here → nothing is asked', async () => {
		const { writer, calls } = createWriter({ claude: null });

		await writer.look();
		expect(calls).toEqual([]);
	});
});
