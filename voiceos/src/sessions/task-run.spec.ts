import { describe, expect, it } from 'bun:test';
import {
	IN_TASK_REFUSAL,
	ROOT_REFUSAL,
	TASK_OWN_REFUSAL,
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
		'time npm ci',
		'nohup npm run dev',
		'timeout 60 pnpm install',
		'nice -n 10 yarn',
		'{ npm install',
		'if npm install',
		'while pnpm install',
		'until yarn add zod',
		'exec -a name npm install',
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
		'crew task set store-front/main#3 --budget=50',
		'crew task set store-front/main#3 --rounds 9',
		'crew task set store-front/main#3 --spent-run=0',
		'crew task set store-front/main#3 --reported',
		'crew task set store-front/main#3 --attached=1',
		'crew task set store-front/main#3 --detached',
		'crew task add store-front/main "More" --budget=100',
		'crew task start store-front/main#3 --owner=1 --rounds=99',
		'crew --json task set store-front/main#3 --budget=50',
		'git status && crew task set store-front/main#3 --spent-run=0',
		// CREW_TASK unset or replaced: whatever runs is outside the task's rules.
		'env -u CREW_TASK crew task set store-front/main#3 --budget=50',
		'env -uCREW_TASK crew dev start store-front/main',
		'env --unset=CREW_TASK crew task ls',
		'env -i PATH=/usr/bin crew task set store-front/main#3 --status=done',
		'CREW_TASK= crew task set store-front/main#3 --budget=50',
		'CREW_TASK=store-front/main#1 crew task set store-front/main#1 --status=done',
		'export CREW_TASK=other/main#1',
		'unset CREW_TASK; crew task set store-front/main#3 --budget=50',
		'command env --unset CREW_TASK crew task ls',
		'FOO=1 CREW_TASK=x crew task ls',
		'CREW_TASK=other/main#1',
		// Behind wrappers and shell keywords.
		'time crew task set store-front/main#3 --budget=50',
		'nohup crew task start store-front/main#3',
		'timeout 30 crew task stop store-front/main#3',
		'timeout -s KILL 30 crew task stop store-front/main#3',
		'nice crew task set store-front/main#3 --rounds=9',
		'nice -n 5 env -u CREW_TASK crew task ls',
		'eval "unset CREW_TASK"',
		'{ unset CREW_TASK',
		'if true; then unset CREW_TASK',
		'for x in 1; do CREW_TASK= crew task ls',
		'! env -u CREW_TASK crew task ls',
		'export -n CREW_TASK',
		'declare -x CREW_TASK=other/main#1',
		'typeset -x CREW_TASK=other/main#1',
		'declare +x CREW_TASK',
		'typeset +x CREW_TASK',
		'local CREW_TASK=x',
		'local CREW_TASK',
		'declare CREW_TASK',
		'typeset CREW_TASK',
		'declare -x CREW_TASK',
		'if CREW_TASK=other crew task close x#1',
		'elif CREW_TASK= crew task ls',
		'while unset CREW_TASK',
		'until env -u CREW_TASK crew task ls',
		'exec -a name env -i crew task ls',
		// The claim is Voice OS's.
		'crew task start store-front/main#3 --owner=1',
		'crew task stop store-front/main#3',
		'crew --json task stop store-front/main#3 --idle',
		'sh -c "unset CREW_TASK && crew task ls"',
		// Naming CREW_TASK at all, unless the whole command only reads it.
		'rg -n CREW_TASK src',
		'grep -rn "unset CREW_TASK" docs',
		'cat .env | grep -v CREW_TASK=',
		'eval "echo $CREW_TASK"',
		'grep -rn CREW_TASK .',
		'declare +p CREW_TASK',
		'echo $CREW_TASK > /tmp/x',
		'exec -c crew task ls',
	])("%s → refused: a task's limits and CREW_TASK are not its own", (command) => {
		expect(refuseInTask(command)).toBe(TASK_OWN_REFUSAL);
	});

	it.each([
		'sudo brew install jq',
		'sudo -u me npm install',
		'sudo env -u CREW_TASK crew task ls',
		'sudo -E CREW_TASK=x crew task ls',
		'sudo --user me env -u CREW_TASK crew task ls',
		'sudo --user=me env -u CREW_TASK crew task ls',
		'sudo --chdir /tmp CREW_TASK=x crew task ls',
		'sudo --close-from 3 unset CREW_TASK',
		'sudo -r role -t type env -i crew task ls',
		'sudo -T 30 -U me -R /jail env -u CREW_TASK crew task ls',
		'sudo --command-timeout 30 --other-user me --chroot /jail env -i crew task ls',
		'sudo --group staff --host h --prompt p --role r --type t env -i crew task ls',
		'sudo -- env -u CREW_TASK crew task ls',
		'sudo -u me env -u CREW_TASK crew task ls',
		'sudo -g staff CREW_TASK=x crew task ls',
		'sudo --user me git status',
		'sudo -U me -l',
		'sudo -u me git status',
		// Grouped flags and BSD's -a/-c values: no flag reading, sudo itself is refused.
		'sudo -Eu me env -u CREW_TASK crew task ls',
		'sudo -a style -c class npm install',
		'sudo -nE git status',
		'doas npm install',
		'doas -u me git status',
		'nohup sudo make',
		'timeout 5 /usr/bin/sudo ls',
		'sh -c "sudo true"',
		'git status && sudo ls',
	])('%s → refused: a task never needs root', (command) => {
		expect(refuseInTask(command)).toBe(ROOT_REFUSAL);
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
		'crew task set store-front/main#3 --summary="budget is fine" --fact=PR=#4',
		'echo $CREW_TASK',
		'echo "$CREW_TASK"',
		'echo ${CREW_TASK}',
		'env | grep CREW_TASK',
		'printenv | grep -i CREW_TASK',
		'declare -pF CREW_TASK',
		'typeset -Xp CREW_TASK',
		'declare -x -p CREW_TASK',
		'env | grep CREW',
		'grep -i env .env.example',
		'printenv CREW_TASK',
		'export PATH=$PATH:/opt/bin',
		'export CREW_TASK',
		'declare -p CREW_TASK',
		'typeset -p CREW_TASK',
		'readonly CREW_TASK',
		'command -v pnpm',
		'command -V yarn',
		'if command -v npm',
		'if git diff --quiet',
		'declare -x FOO=1',
		'time npm test',
		'timeout 30 npm test',
		'nohup git fetch',
		'nice -n 5 go test ./...',
		'if true; then git status',
		'crew task show store-front/main#3',
		'crew task ls store-front/main',
		'crew task show store-front/main#3 --json',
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
