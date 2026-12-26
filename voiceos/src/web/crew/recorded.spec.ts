import { describe, expect, it } from 'bun:test';
import type { StreamItem } from '../../shared/protocol.js';
import { describeRecorded, listRecordedLines, splitCommands } from './recorded.js';

describe('"✓ recorded" lines', () => {
	it.each([
		'crew rm workstream store-front/main --dry-run',
		'crew import setup.json --plan',
		'crew add binding store-front API_URL --dry-run',
		'crew server machines run vm1 -- rm store-front --dry-run',
	])('%s only says what it would do → nothing recorded', (command) =>
		expect(describeRecorded(command)).toBeNull(),
	);

	it('a shell line → its commands: quoted words kept together, redirects left out', () =>
		expect(
			splitCommands(`crew dev add signals --cmd="a && b; c" 2>&1 > out.log && crew ls; echo 'x'`),
		).toEqual([
			{ words: ['crew', 'dev', 'add', 'signals', '--cmd=a && b; c'], joiner: '&&' },
			{ words: ['crew', 'ls'], joiner: ';' },
			{ words: ['echo', 'x'], joiner: '' },
		]));

	it.each([
		[
			'run crew dev setup store-front --apply --port=3000 && crew add binding store-front --var=API_URL --value=x',
			'Dev server for store-front, :3000 · Environment: API_URL',
		],
		['run cd /tmp && crew add repo signals /work/signals 2>&1', 'Added signals'],
		['run crew ls repos; crew add repo signals /work/signals', 'Added signals'],
		// Whether it worked is not known: the line answered with another command's.
		['run crew add workstream store-front/main store-front --wait; echo "exit $?"', null],
		['run crew add repo signals /work/signals 2>&1 | tail -5', null],
		['run crew ls repos || crew add repo signals /work/signals', null],
		['run crew add repo signals /work/signals &> /tmp/out', 'Added signals'],
		['run crew add repo signals /work/signals;', 'Added signals'],
		['run crew add repo signals /work/signals &', null],
		// Cut by the stream: what followed is not known, and the last word is not whole.
		['run crew add repo signals /work/signals && crew add binding signals --var=API_U…', null],
		[
			'run crew add binding signals --var=API_URL --value=http://a-long-on…',
			'Environment: API_URL',
		],
		['run crew check repo signals --status', null],
		['run crew check repo signals', null],
		['run crew check repo signals --wait', 'Checked signals'],
	])('several commands: %s → %p', (command, line) => expect(describeRecorded(command)).toBe(line));

	it.each([
		['run crew add project payments https://github.com/acme/payments.git', 'Added payments'],
		['run crew add project signals --setup="pnpm install"', 'Install: pnpm install'],
		['run crew dev add signals --name=dashboard --port=5173', 'Dev server: dashboard :5173'],
		['run crew dev add signals --name=worker', "Dev server: worker (no port, it doesn't listen)"],
		['run crew dev add signals --name=api --rename=server', 'Renamed dev server server → api'],
		[
			'run crew dev add signals --name=api --rename=api --port=0',
			"Dev server: api (no port, it doesn't listen)",
		],
		[
			"run crew add binding signals --var=DATABASE_URL --value='postgres://u:secret@db/x'",
			'Environment: DATABASE_URL',
		],
		[
			'run crew add binding signals/worker --var=REDIS_URL --value=x',
			'Environment: REDIS_URL (worker only)',
		],
		['run crew add workspace payments payments', 'Project: payments (payments)'],
		[
			'run crew add workstream store-front/latency store-front store-api --pull',
			'Workstream: store-front/latency (store-front, store-api)',
		],
		[
			'run crew add workstream store-front/wrk2 --like=store-front/main',
			'Workstream: store-front/wrk2 (like store-front/main)',
		],
		['run crew add repo store-front/main signals --direct', 'Added signals to store-front/main'],
		['run crew add repo payments https://github.com/acme/payments.git', 'Added payments'],
		['run crew rm worktree store-front/wrk1', 'Removed workstream store-front/wrk1'],
		[
			'run crew rename workstream store-front/wrk1 checkout',
			'Renamed store-front/wrk1 to checkout',
		],
		[
			'run crew add override store-front/main store-front.STRIPE_KEY=sk_test',
			'Set for store-front/main: STRIPE_KEY',
		],
		['run crew server machines add dev@gpu-box --name=gpu', 'Machine: gpu (dev@gpu-box)'],
		[
			'run crew server machines run vm1 -- add workstream store-front/main store-front',
			'Workstream: store-front/main (store-front), on vm1',
		],
		['run crew server machines run vm1 -- ls projects', null],
		['run crew ls projects --json', null],
		['run bun test', null],
	])('%s → %p', (command, line) => expect(describeRecorded(command)).toBe(line));

	it('a value is never said: only its name', () =>
		expect(
			describeRecorded("run crew add binding signals --var=TOKEN --value='hunter2'"),
		).not.toContain('hunter2'));

	it('only a crew call that succeeded records anything', () => {
		const stream: StreamItem[] = [
			{
				id: 't1',
				at: 1,
				kind: 'tool',
				name: 'Bash',
				summary: 'run crew dev add signals --name=web --port=3000',
			},
			{ id: 'r1', at: 2, kind: 'tool_result', ok: true, summary: 'Added dev server' },
			{
				id: 't2',
				at: 3,
				kind: 'tool',
				name: 'Bash',
				summary: 'run crew dev add signals --name=api --port=3001',
			},
			{ id: 'r2', at: 4, kind: 'tool_result', ok: false, summary: 'Error: no project' },
			{ id: 't3', at: 5, kind: 'text', text: 'I recorded everything.' },
		];

		expect(listRecordedLines(stream)).toEqual([{ afterId: 't1', text: 'Dev server: web :3000' }]);
	});
});
