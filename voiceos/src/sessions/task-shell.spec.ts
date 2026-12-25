import { describe, expect, it } from 'bun:test';
import {
	IN_TASK_REFUSAL,
	MAIN_CHECKOUT_REFUSAL,
	ROOT_REFUSAL,
	STRICT_HINT,
	STRING_COMMAND_REFUSAL,
	TASK_OWN_REFUSAL,
	isUnmodelled,
	refuseInTask,
} from './task-shell.js';

// Which refusal, the strict reading's hint aside.
const readKind = (refusal: string | null) => refusal?.replace(STRICT_HINT, '') ?? null;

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
		expect(readKind(refuseInTask(command))).toBe(IN_TASK_REFUSAL);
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
		'env -i PATH=/usr/bin crew task set store-front/main#3 --status=done',
		// Behind wrappers and shell keywords.
		'time crew task set store-front/main#3 --budget=50',
		'nohup crew task start store-front/main#3',
		'timeout 30 crew task stop store-front/main#3',
		'timeout -s KILL 30 crew task stop store-front/main#3',
		'nice crew task set store-front/main#3 --rounds=9',
		'exec -a name env -i crew task ls',
		// The claim is the server's.
		'crew task start store-front/main#3 --owner=1',
		'crew task stop store-front/main#3',
		'crew --json task stop store-front/main#3 --idle',
		'exec -c crew task ls',
		'env -u HOME -i crew task ls',
		'env -iv crew task ls',
		'exec -l -c crew task ls',
		'exec -a x -c crew task ls',
		'exec -lc crew task ls',
	])("%s → refused: a task's own limits and claim are not its to change", (command) => {
		expect(readKind(refuseInTask(command))).toBe(TASK_OWN_REFUSAL);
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
		'sh -c "nohup sudo make"',
		'bash -c "FOO=1 sudo ls"',
		"bash -lc 'cd x && sudo ls'",
		'su -c whoami',
		'pkexec ls',
		'run0 ls',
		'echo $(sudo whoami)',
		'echo "$(sudo whoami)"',
	])('%s → refused: a task never needs root', (command) => {
		expect(readKind(refuseInTask(command))).toBe(ROOT_REFUSAL);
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
		'env | grep CREW',
		'grep -i env .env.example',
		'export PATH=$PATH:/opt/bin',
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
		'kubectl exec -c app pod -- ls',
		'echo "sudo is refused" | tee notes.txt',
		'env -u HOME crew task ls',
	])('%s → allowed', (command) => {
		expect(refuseInTask(command)).toBeNull();
	});

	describe('what the quote-aware reading does not model → the strict reading, which fails closed', () => {
		it.each([
			// Quoted values: the name= before the quote is what assigns.
			['NODE_ENV="production" npm install', IN_TASK_REFUSAL],
			// Builtins read by their arguments' text, quoted or not.
			// A backslash, a heredoc, a substitution: read strictly.
			['echo \\"; sudo ls; echo \\"', ROOT_REFUSAL],
			['cat <<EOF\nhi\nEOF\nsudo ls', ROOT_REFUSAL],
			['echo $(true) && crew task set store-front/main#3 --budget=5', TASK_OWN_REFUSAL],
			['echo $( (cd x); sudo ls )', ROOT_REFUSAL],
			['echo "unbalanced; sudo ls', ROOT_REFUSAL],
			['env -S "sudo ls"', ROOT_REFUSAL],
			// A string run as a command beside unread shell: refused outright.
			['bash -c "npm install"; echo a\\ b', STRING_COMMAND_REFUSAL],
			['env -S "npm install"', STRING_COMMAND_REFUSAL],
			['env -S"npm install"', STRING_COMMAND_REFUSAL],
			['env -Snpm true', STRING_COMMAND_REFUSAL],
			['sh -c "git status" `date`', STRING_COMMAND_REFUSAL],
			// Root still wins over the string and the hint.
			['bash -c "ls"; sudo ls; echo a\\ b', ROOT_REFUSAL],
			['echo $(sudo ls) && crew task set store-front/main#3 --budget=5', ROOT_REFUSAL],
		])('%s → refused', (command, refusal) => {
			expect(readKind(refuseInTask(command))).toBe(refusal);
		});

		it('a strict refusal says how to commit text that only names these', () => {
			expect(refuseInTask('CREW_TASK+=x crew task ls')).toBe(`${TASK_OWN_REFUSAL}${STRICT_HINT}`);
			expect(STRICT_HINT).toContain('git commit -F');
		});

		it.each([
			'echo \\"hello\\"',
			'git commit -m "it\'s done"',
			'cat <<EOF\nhello\nEOF',
			'echo $(git rev-parse HEAD)',
			'env -C /tmp ls',
			'env --chdir=/tmp ls',
			'NODE_ENV="production" npm test',
		])('%s → still allowed', (command) => {
			expect(refuseInTask(command)).toBeNull();
		});

		it.each([
			['plain', 'git status', false],
			['a backslash', 'echo a\\ b', true],
			['a heredoc', 'cat <<EOF', true],
			['a substitution', 'echo $(date)', true],
			['backticks', 'echo `date`', true],
			['an append', 'X+=1', true],
			['an odd quote', 'echo "x', true],
			['a writer without it', 'read line', false],
		])('isUnmodelled: %s', (_, command, isStrict) => {
			expect(isUnmodelled(command)).toBe(isStrict);
		});
	});

	describe('CREW_TASK: refused wherever its text appears, but for four plain reads', () => {
		it.each([
			'CREW_TASK=x crew task ls',
			'unset CREW_TASK',
			'export CREW_TASK=other/main#1',
			'env -u CREW_TASK crew task ls',
			'declare -n ref=CREW_TASK',
			'printf -vCREW_TASK x',
			'CREW_TASK[0]=x crew task ls',
			'let CREW_TASK=1',
			'getopts ab CREW_TASK',
			'select CREW_TASK in a b; do break; done',
			'(( CREW_TASK = 1 ))',
			'export CREW_TASK',
			'declare -p CREW_TASK',
			// Only a mention: still refused, with the way to commit such text.
			'git commit -m "fix CREW_TASK refusal"',
			'rg -n CREW_TASK src',
			'echo $CREW_TASK > /tmp/x',
			// Through quotes and backslashes.
			'unset "CREW_"TASK',
			'env -u CREW_""TASK crew task ls',
			'export CREW_"TASK"=x',
			'unset CREW_\\TASK',
			// A read beside a command that names it: that command is refused.
			'echo $CREW_TASK; unset CREW_TASK',
			'ls && export CREW_TASK=x',
		])('%s → refused, with the git commit -F hint', (command) => {
			expect(refuseInTask(command)).toBe(`${TASK_OWN_REFUSAL}${STRICT_HINT}`);
		});

		it.each([
			'echo $CREW_TASK',
			'echo "$CREW_TASK"',
			'echo ${CREW_TASK}',
			'printenv CREW_TASK',
			// Each command judged alone.
			'echo $CREW_TASK; ls',
			'echo "$CREW_TASK" && git status',
			'git status | head; printenv CREW_TASK',
		])('%s → allowed: only read', (command) => {
			expect(refuseInTask(command)).toBeNull();
		});

		it('root still wins over it', () => {
			expect(refuseInTask('sudo env -u CREW_TASK ls')).toBe(ROOT_REFUSAL);
		});
	});

	describe('the strict reading reads a string command by its command word', () => {
		it.each([
			['/usr/bin/env -S "npm install" \\', STRING_COMMAND_REFUSAL],
			['bash -c "ls" \\', STRING_COMMAND_REFUSAL],
			// A shell anywhere in the command, with a -c anywhere after it.
			['bash -l -c "npm install" \\', STRING_COMMAND_REFUSAL],
			['env FOO=1 bash -c "npm install" \\', STRING_COMMAND_REFUSAL],
			['xargs sh -c "npm install" \\', STRING_COMMAND_REFUSAL],
			['find . -exec dash -c "ls" \\;', STRING_COMMAND_REFUSAL],
			['ksh -x -c "ls" \\', STRING_COMMAND_REFUSAL],
		])('%s → refused', (command, refusal) => {
			expect(readKind(refuseInTask(command))).toBe(refusal);
		});

		it.each(['grep -c bash $(ls)', 'git log -S env $(git rev-parse HEAD)'])(
			'%s → allowed',
			(command) => {
				expect(refuseInTask(command)).toBeNull();
			},
		);

		it('a hint from a command read inside another is kept, once', () => {
			expect(refuseInTask('eval "npm install \\\\ x"')).toBe(`${IN_TASK_REFUSAL}${STRICT_HINT}`);
		});
	});

	describe('a shell further on in a command runs its -c string', () => {
		it.each([
			["xargs sh -c 'npm install'", IN_TASK_REFUSAL],
			["find . -name x -exec sh -c 'sudo ls' +", ROOT_REFUSAL],
			["xargs -0 bash -lc 'crew task stop store-front/main#3'", TASK_OWN_REFUSAL],
			["fish -c 'npm install'", IN_TASK_REFUSAL],
			["mksh -c 'npm install'", IN_TASK_REFUSAL],
			["ash -c 'npm install'", IN_TASK_REFUSAL],
			["tcsh -c 'npm install'", IN_TASK_REFUSAL],
			["csh -c 'npm install'", IN_TASK_REFUSAL],
			// Read strictly (a trailing backslash): refused outright, by where the shell stands.
			['xargs -0 sh -c ls \\', STRING_COMMAND_REFUSAL],
			['find . -execdir zsh -c ls \\;', STRING_COMMAND_REFUSAL],
			['nice -n 5 fish -c ls \\', STRING_COMMAND_REFUSAL],
			// Any shell with a -c after it, strictly: false positives accepted, the hint covers them.
			["setsid sh -c 'ls' \\", STRING_COMMAND_REFUSAL],
			["ssh host bash -c 'ls' \\", STRING_COMMAND_REFUSAL],
			['grep sh -c file \\', STRING_COMMAND_REFUSAL],
			// A quoted shell word after a launcher is still the shell.
			["xargs 'sh' -c 'npm install'", IN_TASK_REFUSAL],
		])('%s → refused', (command, refusal) => {
			expect(readKind(refuseInTask(command))).toBe(refusal);
		});

		it.each([
			"xargs sh -c 'git status'",
			"find . -exec sh -c 'wc -l' +",
			'grep sh -c file',
			// Only an argument: nothing runs it.
			"echo bash -c 'sudo make install'",
			"grep sh -c 'npm install'",
		])('%s → allowed', (command) => {
			expect(refuseInTask(command)).toBeNull();
		});
	});
});

describe('refuseInTask: writes into the main checkout', () => {
	const MAIN = '/w/store-front/main/store-api';
	const CHECKOUTS = {
		paths: [MAIN],
		cwd: '/h/.crew/tasks/scratch/a1b2c3',
		home: '/h',
	};

	it.each([
		`echo x > ${MAIN}/notes.md`,
		`echo x >> ${MAIN}/notes.md`,
		`echo x >${MAIN}/notes.md`,
		`printf x 2> ${MAIN}/err.log`,
		`cat a &> ${MAIN}/out`,
		`echo x > "${MAIN}/quoted name.md"`,
		`cd ${MAIN}`,
		`cd ${MAIN}/src && vim a.ts`,
		`pushd ${MAIN}`,
		`cd /w/store-front/main/store-api/../store-api`,
		`git -C ${MAIN} commit -am wip`,
		`git -C ${MAIN} checkout -b other`,
		`git -c core.pager=cat -C ${MAIN} reset --hard`,
		`ls; git -C ${MAIN} stash`,
		`sh -c "cd ${MAIN}"`,
		`echo $(cd ${MAIN})`,
	])('%s → refused', (line) => {
		expect(readKind(refuseInTask(line, CHECKOUTS))).toBe(MAIN_CHECKOUT_REFUSAL);
	});

	it('~ and $HOME are read as HOME', () => {
		const home = { paths: ['/h/work/api'], cwd: '/tmp', home: '/h' };

		expect(refuseInTask('cd ~/work/api', home)).toBe(MAIN_CHECKOUT_REFUSAL);
		expect(refuseInTask('echo x > $HOME/work/api/a', home)).toBe(MAIN_CHECKOUT_REFUSAL);
	});

	it.each([
		`git -C ${MAIN} status`,
		`git -C ${MAIN} log --oneline`,
		`git -C ${MAIN} diff`,
		`cat ${MAIN}/package.json`,
		`grep -r cart ${MAIN}/src`,
		`echo "${MAIN}" > notes.md`,
		`echo x > ${MAIN}-old/notes.md`,
		'cd ../other && ls',
		'git commit -am wip',
		'echo x > out.txt',
	])('%s → allowed', (line) => {
		expect(refuseInTask(line, CHECKOUTS)).toBeNull();
	});

	it('no checkouts given (a repo-less workstream) → only the usual refusals', () => {
		expect(refuseInTask(`cd ${MAIN}`)).toBeNull();
		expect(refuseInTask(`cd ${MAIN}`, { ...CHECKOUTS, paths: [] })).toBeNull();
	});
});
