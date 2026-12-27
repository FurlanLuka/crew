import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	CrewAdapter,
	parseProjects,
	parseTasks,
	parseTools,
	withWorkstreamExtras,
	parseWorktrees,
	toWorktreeInfo,
	type CrewRunResult,
	type CrewRunner,
} from './adapter.js';
import { configureLog } from '../log.js';

configureLog({ quiet: true });

const readGolden = (name: string) => {
	// Golden files come from crew's own Go tests (cmd_voice_test.go), so `crew … --json` cannot drift.
	return readFileSync(join(import.meta.dir, '..', '..', 'testdata', name), 'utf8');
};

describe('parseWorktrees', () => {
	it('golden crew ls worktrees --json → rows, checks excluded', () => {
		const rows = parseWorktrees(readGolden('ls-worktrees.json'));

		expect(rows.map((row) => row.ref)).toEqual(['store-front/main', 'store-front/wrk1']);
	});

	it('not an array → throws a clear error', () =>
		expect(() => parseWorktrees('{}')).toThrow('expected a JSON array'));
});

describe('toWorktreeInfo', () => {
	const row = {
		ref: 'store-front/main',
		path: '/w/store-front/main',
		dev_running: false,
		installing: false,
	};

	it('several projects → root cwd, every checkout added', () => {
		const projects = parseProjects(readGolden('show-worktree.json'));

		expect(toWorktreeInfo({ row, projects, branch: 'b' })).toEqual({
			ref: 'store-front/main',
			label: 'store-front/main',
			branch: 'b',
			cwd: '/w/store-front/main',
			dirs: projects.map((project) => project.path),
			isPinned: false,
		});
	});

	it('one project → cwd is its checkout, no extra dirs', () => {
		const info = toWorktreeInfo({
			row,
			projects: [{ name: 'store-api', path: '/w/x/store-api', mode: 'worktree' }],
			branch: '',
		});

		expect(info).toMatchObject({ cwd: '/w/x/store-api', dirs: [] });
	});
});

describe('CrewAdapter', () => {
	const show = JSON.stringify([
		{ name: 'store-api', path: '/w/store-front/main/store-api', mode: 'worktree' },
	]);

	const createAdapter = (respond: (args: string[]) => CrewRunResult) => {
		const calls: string[][] = [];

		const run: CrewRunner = async (args) => {
			calls.push(args);

			return respond(args);
		};

		return { crew: new CrewAdapter(run, async (path) => `branch-of:${path}`), calls };
	};

	it.each([
		["Error: project 'store-front' not found\n", 1, true],
		["Error: project 'store-front' has no workstream 'main' (have: wrk1)\n", 1, true],
		["Error: project 'store-front' cannot be read: unexpected end of JSON input\n", 1, false],
		['Error: crew has records from before 8.0\n', 1, false],
		['', 0, false],
	])('crew show says %j (exit %d) → removed: %p', async (stderr, code, isRemoved) => {
		const { crew, calls } = createAdapter(() => ({ code, stdout: show, stderr }));

		expect(await crew.isRemoved('store-front/main')).toBe(isRemoved);
		expect(calls).toEqual([['show', 'store-front/main', '--json']]);
	});

	it('asks crew for --json and resolves each worktree with its branch', async () => {
		const { crew, calls } = createAdapter((args) => ({
			code: 0,
			stdout:
				args[1] === 'worktrees'
					? readGolden('ls-worktrees.json')
					: args[1] === 'chats'
						? readGolden('ls-chats.json')
						: show,
			stderr: '',
		}));
		const infos = await crew.listWorktrees();

		expect(calls[0]).toEqual(['ls', 'worktrees', '--json']);
		expect(calls).toContainEqual(['ls', 'chats', '--json']);
		expect(calls).toContainEqual(['ls', 'workstreams', '--json']);
		expect(calls).toContainEqual(['task', 'ls', '--all', '--json']);
		expect(
			calls
				.filter((call) => call[0] !== 'ls' && call[0] !== 'task')
				.every((call) => call[0] === 'show' && call.at(-1) === '--json'),
		).toBe(true);
		expect(infos.map((info) => [info.ref, info.branch])).toEqual([
			['store-front/main', 'branch-of:/w/store-front/main/store-api'],
			['store-front/wrk1', 'branch-of:/w/store-front/main/store-api'],
			['chat/3fa9c1', ''],
			['chat/a0b1c2', ''],
		]);
	});

	it('plain sessions (crew ls chats) → listed after the worktrees, named, in their folder, marked', async () => {
		const { crew } = createAdapter((args) => ({
			code: 0,
			stdout: args[1] === 'chats' ? readGolden('ls-chats.json') : '[]',
			stderr: '',
		}));

		expect(await crew.listWorktrees()).toEqual([
			{
				ref: 'chat/3fa9c1',
				label: 'research',
				branch: '',
				cwd: '/Users/dev',
				dirs: [],
				isPinned: false,
				isChat: true,
				chatName: 'research',
			},
			// Unnamed: labelled by its folder, so two unnamed ones still read apart; no given name.
			{
				ref: 'chat/a0b1c2',
				label: 'notes',
				branch: '',
				cwd: '/Users/dev/notes',
				dirs: [],
				isPinned: false,
				isChat: true,
			},
		]);
	});

	it('a crew with no chats command → the worktrees alone, never a broken list', async () => {
		const { crew } = createAdapter((args) => {
			if (args[1] === 'chats') {
				return { code: 1, stdout: '', stderr: "Unknown ls target 'chats'." };
			}

			return {
				code: 0,
				stdout: args[1] === 'worktrees' ? readGolden('ls-worktrees.json') : show,
				stderr: '',
			};
		});

		expect((await crew.listWorktrees()).map((info) => info.ref)).toEqual([
			'store-front/main',
			'store-front/wrk1',
		]);
	});

	it('a plain session gets no crew orientation: crew start is never asked', async () => {
		const { crew, calls } = createAdapter(() => ({ code: 0, stdout: 'orientation', stderr: '' }));

		expect(await crew.fetchOrientation('chat/3fa9c1')).toBe('');
		expect(calls).toEqual([]);
	});

	it('one worktree failing → left out, the others still list', async () => {
		const { crew } = createAdapter((args) => {
			if (args[0] === 'ls') {
				return {
					code: 0,
					stdout: args[1] === 'worktrees' ? readGolden('ls-worktrees.json') : '[]',
					stderr: '',
				};
			}

			if (args[1] === 'store-front/wrk1') {
				return { code: 1, stdout: '', stderr: 'broken checkout' };
			}

			return { code: 0, stdout: show, stderr: '' };
		});

		expect((await crew.listWorktrees()).map((info) => info.ref)).toEqual(['store-front/main']);
	});

	it('crew failing outright → error carries its stderr', async () => {
		const { crew } = createAdapter(() => ({ code: 2, stdout: '', stderr: 'no config' }));

		await expect(crew.listWorktrees()).rejects.toThrow('no config');
	});

	it('orientation → the text crew start prints', async () => {
		const { crew, calls } = createAdapter(() => ({
			code: 0,
			stdout: 'You are working in store-front/main.',
			stderr: '',
		}));

		expect(await crew.fetchOrientation('store-front/main')).toBe(
			'You are working in store-front/main.',
		);
		expect(calls[0]).toEqual(['start', 'store-front/main']);
	});
});

describe('tasks and workstream folders', () => {
	const NOW = Date.parse('2026-10-03T00:00:00Z');

	it('crew task ls --all → by workstream; a closed one kept while recent', () => {
		const tasks = parseTasks(readGolden('task-ls.json'), NOW);

		expect(Object.keys(tasks).sort()).toEqual(['checkout-api/main', 'store-front/main']);
		expect(tasks['store-front/main']?.map((task) => [task.n, task.status])).toEqual([
			[3, 'working'],
		]);
		expect(tasks['checkout-api/main']?.[0]?.about).toBe('store-front/main#2');
	});

	it('a closed task long gone → left out; one still owing a report elsewhere → kept', () => {
		const later = NOW + 30 * 24 * 60 * 60 * 1000;
		const rows = JSON.parse(readGolden('task-ls.json')) as Record<string, unknown>[];
		const owing = { ...rows[1], report: { to: 'vm1:search/main', pending: true } };

		expect(parseTasks(JSON.stringify([rows[1]]), later)).toEqual({});
		expect(Object.keys(parseTasks(JSON.stringify([owing]), later))).toEqual(['checkout-api/main']);
	});

	it('a workstream row → its folder, no repos marked, its tasks laid on', () => {
		const info = toWorktreeInfo({
			row: {
				ref: 'notes/research',
				path: '/w/notes/research',
				dev_running: false,
				installing: false,
			},
			projects: [],
			branch: '',
		});
		const tasks = parseTasks(readGolden('task-ls.json'), NOW);

		expect(
			withWorkstreamExtras(info, {
				workstreams: [{ ref: 'notes/research', path: '/Users/dev/notes', repos: [] }],
				tasks: { 'notes/research': tasks['store-front/main'] ?? [] },
			}),
		).toMatchObject({
			root: '/Users/dev/notes',
			cwd: '/Users/dev/notes',
			isRepoless: true,
			tasks: [{ n: 3 }],
		});
		expect(withWorkstreamExtras(info, { workstreams: [], tasks: {} })).toEqual(info);
	});

	it('crew tool ls → the tools', () => {
		expect(parseTools(readGolden('tool-ls.json')).map((tool) => tool.name)).toEqual([
			'Review PR',
			'Logs',
		]);
	});
});
