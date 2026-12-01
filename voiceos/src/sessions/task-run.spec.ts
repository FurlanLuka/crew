import { describe, expect, it } from 'bun:test';
import {
	IN_TASK_REFUSAL,
	addCostTotal,
	buildTaskOrientation,
	readRunSpent,
	refuseInTask,
	startRunSpend,
} from './task-run.js';

describe('refuseInTask', () => {
	it.each([
		'npm install',
		'npm i lodash',
		'npm ci',
		'pnpm install',
		'pnpm add zod',
		'yarn',
		'yarn add react',
		'bun install',
		'bun add zod',
		'pip install requests',
		'python -m pip install requests',
		'uv sync',
		'uv pip install x',
		'poetry install',
		'mise install',
		'brew install jq',
		'go mod download',
		'cargo fetch',
		'crew dev start store-front/main',
		'crew dev logs store-front/main web',
		'cd store-api && pnpm install',
		'git pull; npm install',
		'NODE_ENV=test npm ci',
		'sudo brew install jq',
		'/usr/local/bin/npm install',
		'echo $(npm install)',
		// Leading flags and their values.
		'pnpm -C store-api install',
		'npm --prefix store-api install',
		'yarn --cwd store-api add zod',
		'npm --prefix=store-api ci',
		'crew --json dev start store-front/main',
		// Inside a shell's -c, and down a chain.
		'sh -c "npm install"',
		"bash -lc 'cd store-api && pnpm i'",
		'zsh -c "git pull; yarn"',
		'git status | pnpm install',
		// crew's commands on the real checkout.
		'crew setup store-front/main',
		'crew verify store-front/main',
		'crew fix store-front/main',
		// Alone, these install.
		'pnpm',
		'yarn --cwd store-api',
		'bundle',
		// Dev servers.
		'npm run dev',
		'npm start',
		'pnpm run start',
		'pnpm dev',
		'yarn dev',
		'yarn serve',
		'bun run dev',
		'bun --cwd web run serve',
		'next dev',
		'npx next dev',
		'vite',
		'vite --port 3000',
		'bunx vite dev',
		'pnpm exec vite',
		'cd web && npm run dev -- --port 3001',
	])('%s → refused: it belongs to the main session', (command) => {
		expect(refuseInTask(command)).toBe(IN_TASK_REFUSAL);
	});

	it.each([
		'git status',
		'npm test',
		'npm run build',
		'pnpm test --filter api',
		'bun test src',
		'go test ./...',
		'cargo build',
		'crew task set store-front/main#3 --status=waiting',
		'crew ls workstreams',
		'grep -r "npm install" README.md',
		'echo install',
		'uv run pytest',
		'pnpm -C store-api test',
		'npm --prefix store-api run build',
		'crew --json task ls store-front/main',
		'bash -c "git log --oneline"',
		'next build',
		'vite build',
		'npx tsc --noEmit',
		'npm run lint',
		'bundle exec rspec',
		'',
	])('%s → allowed', (command) => {
		expect(refuseInTask(command)).toBeNull();
	});
});

describe('buildTaskOrientation', () => {
	it('a task with repos → it already works in its scratch copy: nothing to enter', () => {
		const text = buildTaskOrientation({
			ref: 'store-front/main#3',
			id: 'a1b2c3',
			isRepoless: false,
		});

		expect(text).not.toContain('EnterWorktree');
		expect(text).toContain('the folder you start in');
		expect(text).toContain('task/a1b2c3');
		expect(text).toContain('hand_over');
	});

	it('a repo-less workstream → its folder', () => {
		const text = buildTaskOrientation({ ref: 'notes/research#1', id: 'd4e5f6', isRepoless: true });

		expect(text).not.toContain('EnterWorktree');
		expect(text).toContain('work in its folder');
	});
});

describe("a run's spend from the SDK's running totals", () => {
	const spentAfter = (totals: readonly number[], base = 0) =>
		readRunSpent(totals.reduce(addCostTotal, startRunSpend(base)));

	it.each([
		{
			totals: [0.4, 0.8, 1.3],
			base: 0,
			spent: 1.3,
			why: 'rising totals: the latest, never the sum',
		},
		{ totals: [2.4, 2.8], base: 2, spent: 0.8, why: 'resumed: only what this run adds' },
		{
			totals: [0.4, 0, 0.9],
			base: 0,
			spent: 0.9,
			why: 'a zeroed result (an interrupt) says nothing',
		},
		{
			totals: [1, 0.3, 0.5],
			base: 0,
			spent: 1.5,
			why: 'a /clear starts the total over, the earlier kept',
		},
		{ totals: [0.4], base: 2, spent: 0.4, why: 'a resume that started fresh: all of it' },
		{ totals: [], base: 2, spent: 0, why: 'no turn: nothing' },
	])('$why → $spent', ({ totals, base, spent }) => expect(spentAfter(totals, base)).toBe(spent));
});
