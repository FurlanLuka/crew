import { describe, expect, it } from 'bun:test';
import { IN_TASK_REFUSAL, buildTaskOrientation, refuseInTask } from './task-run.js';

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
		'',
	])('%s → allowed', (command) => {
		expect(refuseInTask(command)).toBeNull();
	});
});

describe('buildTaskOrientation', () => {
	it('a task with repos → enter its scratch copy first, by its id', () => {
		const text = buildTaskOrientation({
			ref: 'store-front/main#3',
			id: 'a1b2c3',
			isRepoless: false,
		});

		expect(text).toContain('call EnterWorktree with name "a1b2c3"');
		expect(text).toContain('task/a1b2c3');
		expect(text).toContain('hand_over');
	});

	it('a repo-less workstream → no copy to enter', () => {
		const text = buildTaskOrientation({ ref: 'notes/research#1', id: 'd4e5f6', isRepoless: true });

		expect(text).not.toContain('EnterWorktree');
		expect(text).toContain('work in its folder');
	});
});
