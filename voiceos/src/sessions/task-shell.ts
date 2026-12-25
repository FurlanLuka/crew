// What a task session's Bash commands may not do, read off the command text: installs, dev servers
// and crew's commands on the real checkout (the main session's), obvious writes into the main
// checkout (a redirect into it, cd into it, git -C it with a writing subcommand), root, its own
// claim and limits, and CREW_TASK. A nudge that keeps the task's Claude on its own work, as CLAUDE.md records — not a
// security boundary: a determined command gets past any reading of shell. Names built by expansion
// or indirection (${v}_TASK, $'…', a variable holding a command) are out of its reach on purpose:
// the accepted risk CLAUDE.md records. Pure.
import { resolve as resolvePath } from 'node:path';

export const TASK_ENV = 'CREW_TASK';

export const IN_TASK_REFUSAL =
	'Not in a task: that belongs to the main session (it owns installs, dev servers and the real checkout). Ask it with ask_main, or say in your status what it should run.';

export const TASK_OWN_REFUSAL =
	"Not in a task: its claim, budget, rounds, spend and session marks are the developer's and the server's, and CREW_TASK stays as it is. Say in your status what should change.";

export const STRING_COMMAND_REFUSAL =
	'Not in a task: a command run from a string (sh -c, env -S) beside shell this guard does not read is refused. Run the command itself.';

export const MAIN_CHECKOUT_REFUSAL =
	"Not in a task: the main checkout is the main session's. Work in your own copy, the folder you started in; for a change there, ask the main session with ask_main.";

// The workstream's main checkouts, resolved, and what a path in a command is read against: the
// folder the task runs in, and HOME for ~.
export interface MainCheckouts {
	paths: string[];
	cwd: string;
	home: string;
}

export const ROOT_REFUSAL =
	'Not in a task: a task never needs root (sudo, doas, su, pkexec, run0). Say in your status what needs it; the main session or the developer runs it.';

// One word as the shell reads it: its text without quotes, and whether any of it was quoted (then
// it is data — a message, a pattern — never a command or an assignment).
interface Word {
	text: string;
	isQuoted: boolean;
	// What comes before its first quote: an assignment's name= is read from here alone.
	bare: string;
}

// A command line split into commands at its unquoted separators (; & | newline, and a $(…) or
// `…` substitution, which runs even inside double quotes), each a list of words. Pure.
export const readCommands = (line: string): Word[][] => {
	const commands: Word[][] = [];
	let words: Word[] = [];
	let text = '';
	let bare = '';
	let isQuoted = false;
	let hasWord = false;
	let quote: '"' | "'" | null = null;
	// Each open substitution: what closes it, and the quote it opened inside (resumed after it).
	const substitutions: { closer: ')' | '`'; quote: '"' | null }[] = [];

	const endWord = () => {
		if (hasWord) {
			words.push({ text, isQuoted, bare });
		}

		text = '';
		bare = '';
		isQuoted = false;
		hasWord = false;
	};

	const endCommand = () => {
		endWord();

		if (words.length) {
			commands.push(words);
		}

		words = [];
	};

	for (let at = 0; at < line.length; at++) {
		const char = line[at] as string;

		if (quote === "'") {
			if (char === "'") {
				quote = null;
			} else {
				text += char;
			}

			continue;
		}

		const open = substitutions.at(-1);

		if (open && char === open.closer && quote === null) {
			endCommand();
			quote = open.quote;
			substitutions.pop();
			continue;
		}

		if (char === '`' || (char === '$' && line[at + 1] === '(')) {
			endCommand();
			substitutions.push({ closer: char === '`' ? '`' : ')', quote });
			quote = null;
			at += char === '$' ? 1 : 0;
			continue;
		}

		if (quote === '"') {
			if (char === '"') {
				quote = null;
			} else {
				text += char;
			}

			continue;
		}

		if (char === '"' || char === "'") {
			quote = char;
			isQuoted = true;
			hasWord = true;
		} else if (/[;&|\n]/.test(char)) {
			endCommand();
		} else if (/\s/.test(char)) {
			endWord();
		} else if (char === '(' || char === ')') {
			// A subshell's parentheses are not part of a word.
			endWord();
		} else {
			text += char;
			bare += isQuoted ? '' : char;
			hasWord = true;
		}
	}

	endCommand();

	return commands;
};

const isAssignment = (word: Word): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word.bare);

const nameOf = (word: Word | undefined): string => word?.text.split('/').pop() ?? '';

// The keywords a command can follow, and wrappers that run the command after their own options.
const SHELL_KEYWORDS = new Set(['{', 'if', 'elif', 'then', 'else', 'while', 'until', 'do', '!']);
const WRAPPERS = new Set(['command', 'builtin', 'time', 'nohup']);

// A short-flag group's letters: -iv is -i and -v (-uHOME: -u, its value glued on).
const flagLetters = (word: Word): string[] =>
	!word.isQuoted && /^-[A-Za-z]/.test(word.text) ? [...word.text.slice(1)] : [];

// exec's options up to the command: -a takes a value, and -c runs it with an emptied environment.
const readExecFlags = (words: Word[], from: number): { next: number; isCleared: boolean } => {
	let next = from;
	let isCleared = false;

	while (words[next]?.text.startsWith('-') && !words[next]?.isQuoted) {
		const letters = flagLetters(words[next] as Word);

		isCleared ||= letters.includes('c');
		next += letters.at(-1) === 'a' ? 2 : 1;
	}

	return { next, isCleared };
};

// Where a command's command word is: past assignments, keywords and wrappers with their options
// (timeout's duration, nice's -n value, exec's -a value). Whether exec -c empties its environment.
interface CommandStart {
	at: number;
	assignments: Word[];
	isCleared: boolean;
}

const findCommandWord = (words: Word[]): CommandStart => {
	const assignments: Word[] = [];
	let at = 0;
	let isCleared = false;

	while (at < words.length) {
		const word = words[at] as Word;
		const name = word.isQuoted ? '' : word.text;

		if (isAssignment(word)) {
			assignments.push(word);
			at++;
		} else if (name === 'command' && /^-[vV]$/.test(words[at + 1]?.text ?? '')) {
			// command -v pnpm only looks a command up: nothing runs.
			return { at: words.length, assignments, isCleared };
		} else if (SHELL_KEYWORDS.has(name) || WRAPPERS.has(name)) {
			at++;

			while (WRAPPERS.has(name) && words[at]?.text.startsWith('-')) {
				at++;
			}
		} else if (name === 'exec') {
			const flags = readExecFlags(words, at + 1);

			isCleared ||= flags.isCleared;
			at = flags.next;
		} else if (name === 'nice') {
			at += words[at + 1]?.text === '-n' ? 3 : 1;

			while (words[at]?.text.startsWith('-')) {
				at++;
			}
		} else if (name === 'timeout') {
			at++;

			while (words[at]?.text.startsWith('-')) {
				// -s KILL, -k 5: options with a value.
				at += words[at]?.text === '-s' || words[at]?.text === '-k' ? 2 : 1;
			}

			// Its duration.
			at++;
		} else {
			break;
		}
	}

	return { at, assignments, isCleared };
};

// env's options that take the next word as their value: -C dir, -P path (-S is read strictly).
const ENV_VALUE_FLAGS = new Set(['-C', '--chdir', '-P', '-S', '--split-string']);

// env's options up to the command it runs: -i (also inside a group: -iv) or - empties the
// environment; -u takes a value (also glued: -uHOME). Where its command starts.
const readEnvFlags = (words: Word[], from: number): { next: number; isCleared: boolean } => {
	let next = from;
	let isCleared = false;

	while (next < words.length) {
		const word = words[next] as Word;

		if (word.text === '-' || word.text === '-i' || word.text === '--ignore-environment') {
			isCleared = true;
			next++;
		} else if (word.text === '--unset' || word.text === '-u' || ENV_VALUE_FLAGS.has(word.text)) {
			next += 2;
		} else if (flagLetters(word).length) {
			const letters = flagLetters(word);
			const unsetAt = letters.indexOf('u');
			const before = unsetAt < 0 ? letters : letters.slice(0, unsetAt);

			isCleared ||= before.includes('i');

			// -u's value glued on (-uHOME) or the next word.
			next += unsetAt >= 0 && unsetAt === letters.length - 1 ? 2 : 1;
		} else if (word.text.startsWith('-') && !word.isQuoted) {
			next++;
		} else if (isAssignment(word)) {
			next++;
		} else {
			break;
		}
	}

	return { next, isCleared };
};

const ROOT_TOOLS = new Set(['sudo', 'doas', 'su', 'pkexec', 'run0']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'tcsh', 'csh']);
// Words that run the command after them: a shell after one of these is a command, not an argument.
const LAUNCHERS = new Set(['xargs', 'env', 'nohup', 'time', 'nice', 'timeout', 'exec', 'eval']);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const isShellFlag = (text: string): boolean => /^-[a-z]*c[a-z]*$/.test(text);

const INSTALLS: { tool: string; verbs: string[] }[] = [
	{ tool: 'npm', verbs: ['install', 'i', 'ci', 'add', 'update'] },
	{ tool: 'pnpm', verbs: ['install', 'i', 'add', 'update'] },
	{ tool: 'yarn', verbs: ['install', 'add'] },
	{ tool: 'bun', verbs: ['install', 'i', 'add'] },
	{ tool: 'pip', verbs: ['install'] },
	{ tool: 'pip3', verbs: ['install'] },
	{ tool: 'uv', verbs: ['sync', 'pip', 'add'] },
	{ tool: 'poetry', verbs: ['install', 'add'] },
	{ tool: 'mise', verbs: ['install'] },
	{ tool: 'brew', verbs: ['install'] },
	{ tool: 'cargo', verbs: ['fetch', 'install'] },
	{ tool: 'bundle', verbs: ['install'] },
	{ tool: 'gem', verbs: ['install'] },
	{ tool: 'composer', verbs: ['install', 'require'] },
];

// Alone, these install.
const INSTALLS_ALONE = new Set(['pnpm', 'yarn', 'bundle']);

// crew's commands that touch the real checkout, its install or its servers.
const CREW_REFUSED = new Set(['dev', 'setup', 'verify', 'fix']);

// Flags that take the next word as their value (`pnpm -C store-api install`, `vite --port 3000`).
const VALUE_FLAGS = new Set([
	'-C',
	'--prefix',
	'--cwd',
	'--dir',
	'--filter',
	'-F',
	'-w',
	'--workspace',
	'--port',
	'--host',
	'--config',
]);

const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const SCRIPT_TOOLS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const DEV_SCRIPTS = new Set(['dev', 'start', 'serve']);

// The words after a tool's leading flags and their values.
const skipFlags = (words: string[]): string[] => {
	let at = 0;

	while (at < words.length && (words[at] as string).startsWith('-')) {
		const flag = words[at] as string;

		at += !flag.includes('=') && VALUE_FLAGS.has(flag) ? 2 : 1;
	}

	return words.slice(at);
};

// An install, a dev server, or crew's commands on the real checkout: the main session's.
const isMainSessionWork = (words: string[]): boolean => {
	const [tool, ...rest] = words;
	const name = tool?.split('/').pop();

	if (!name) {
		return false;
	}

	// npx vite, python -m pip install: the tool they run.
	if (RUNNERS.has(name)) {
		return isMainSessionWork(skipFlags(rest));
	}

	if ((name === 'python' || name === 'python3') && rest[0] === '-m') {
		return isMainSessionWork(rest.slice(1));
	}

	const args = skipFlags(rest);
	const [verb, next] = args;

	if (name === 'vite') {
		return verb === undefined || verb === 'dev' || verb === 'serve';
	}

	if (verb === undefined) {
		return INSTALLS_ALONE.has(name);
	}

	if (name === 'crew') {
		return CREW_REFUSED.has(verb);
	}

	if (name === 'next') {
		return verb === 'dev';
	}

	if (name === 'go') {
		return verb === 'mod' && next === 'download';
	}

	if (SCRIPT_TOOLS.has(name)) {
		// npm run dev, pnpm dev, npm start: the dev server, the main session's. npm runs only start
		// without run.
		const isRun = verb === 'run' || verb === 'run-script';
		const script = isRun ? skipFlags(args.slice(1))[0] : verb;

		if (script && DEV_SCRIPTS.has(script) && (isRun || name !== 'npm' || script === 'start')) {
			return true;
		}

		// pnpm exec vite, yarn dlx next dev, bun x vite.
		if (verb === 'exec' || verb === 'dlx' || verb === 'x') {
			return isMainSessionWork(skipFlags(args.slice(1)));
		}
	}

	return INSTALLS.some((install) => install.tool === name && install.verbs.includes(verb));
};

// crew's task flags only the developer and the server set: the limits, the spend, the report and the
// open-session mark. crew refuses the first three under CREW_TASK; these stay refused without it.
const TASK_OWN_FLAGS = [
	'--budget',
	'--rounds',
	'--spent-run',
	'--reported',
	'--attached',
	'--detached',
];
const TASK_FLAGGED_VERBS = new Set(['set', 'add']);
// The claim on a run is the server's: a task never takes or drops one itself.
const TASK_CLAIM_VERBS = new Set(['start', 'stop']);

const isTaskOwnCommand = (words: string[]): boolean => {
	const [tool, ...rest] = words;

	if (tool?.split('/').pop() !== 'crew') {
		return false;
	}

	const [noun, verb = '', ...args] = skipFlags(rest);

	if (noun !== 'task') {
		return false;
	}

	return (
		TASK_CLAIM_VERBS.has(verb) ||
		(TASK_FLAGGED_VERBS.has(verb) &&
			args.some((arg) => TASK_OWN_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`))))
	);
};

// git's subcommands that change a checkout (or what it holds and pushes): never run on the main one.
const GIT_WRITES = new Set([
	'add',
	'am',
	'apply',
	'checkout',
	'cherry-pick',
	'clean',
	'commit',
	'merge',
	'mv',
	'pull',
	'push',
	'rebase',
	'reset',
	'restore',
	'revert',
	'rm',
	'stash',
	'switch',
	'worktree',
]);
// git's options before its subcommand that take the next word as their value.
const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const REDIRECT = /^(?:\d*|&)>>?/;

const expandHome = (text: string, home: string): string =>
	text === '~' || text === '$HOME' ? home : text.replace(/^(?:~|\$HOME|\$\{HOME\})\//, `${home}/`);

const isMainCheckout = (text: string, checkouts: MainCheckouts): boolean => {
	const path = resolvePath(checkouts.cwd, expandHome(text, checkouts.home));

	return checkouts.paths.some((root) => path === root || path.startsWith(`${root}/`));
};

// git -C <main checkout> … with a writing subcommand: the paths its -C options name, then the
// subcommand past its options.
const isGitWriteInMain = (args: Word[], checkouts: MainCheckouts): boolean => {
	let isInMain = false;
	let at = 0;

	while (at < args.length && args[at]?.text.startsWith('-')) {
		const flag = args[at]?.text ?? '';
		const value = GIT_VALUE_FLAGS.has(flag) ? args[at + 1]?.text : undefined;

		if (flag === '-C' && value !== undefined) {
			isInMain ||= isMainCheckout(value, checkouts);
		}

		at += value === undefined ? 1 : 2;
	}

	return isInMain && GIT_WRITES.has(args[at]?.text ?? '');
};

// An obvious write into the main checkout: a > or >> into it (anywhere in the command), cd or
// pushd into it, git -C it with a writing subcommand.
const writesMainCheckout = (
	words: Word[],
	name: string,
	args: Word[],
	checkouts: MainCheckouts | undefined,
): boolean => {
	if (!checkouts?.paths.length) {
		return false;
	}

	const isRedirectInMain = words.some((word, index) => {
		const operator = REDIRECT.exec(word.bare)?.[0];

		if (!operator) {
			return false;
		}

		const target = word.text.slice(operator.length) || words[index + 1]?.text || '';

		return target !== '' && isMainCheckout(target, checkouts);
	});

	if (isRedirectInMain) {
		return true;
	}

	if (name === 'cd' || name === 'pushd') {
		const target = args.find((arg) => !arg.text.startsWith('-'))?.text;

		return target !== undefined && isMainCheckout(target, checkouts);
	}

	return name === 'git' && isGitWriteInMain(args, checkouts);
};

// One command's refusal, or null: what it runs, read from its command word on.
const refuseCommand = (words: Word[], checkouts?: MainCheckouts): string | null => {
	const start = findCommandWord(words);

	let at = start.at;
	let isCleared = start.isCleared;
	let name = nameOf(words[at]);

	// env -i: what it does to the environment, then the command it runs.
	if (name === 'env') {
		const flags = readEnvFlags(words, at + 1);

		isCleared ||= flags.isCleared;

		const rest = findCommandWord(words.slice(flags.next));

		isCleared ||= rest.isCleared;
		at = flags.next + rest.at;
		name = nameOf(words[at]);
	}

	if (isCleared && at < words.length) {
		return TASK_OWN_REFUSAL;
	}

	const args = words.slice(at + 1);

	if (ROOT_TOOLS.has(name)) {
		return ROOT_REFUSAL;
	}

	if (writesMainCheckout(words, name, args, checkouts)) {
		return MAIN_CHECKOUT_REFUSAL;
	}

	// sh -c "…", bash -lc '…', and a shell after a word that runs one (xargs sh -c '…', find …
	// -exec sh -c '…' +): the string after its -c, read the same way. A shell that is only an
	// argument (echo bash -c …, grep sh -c …) runs nothing. eval "…": all of it.
	const names = [name, ...args.map(nameOf)];
	const shellAt = names.findIndex(
		(word, index) =>
			SHELLS.has(word) &&
			(index === 0 ||
				names.slice(0, index).some((before) => LAUNCHERS.has(before) || FIND_EXEC.has(before))),
	);
	const flagAt =
		shellAt < 0
			? -1
			: args.findIndex((arg, index) => index >= shellAt && !arg.isQuoted && isShellFlag(arg.text));

	if (flagAt >= 0) {
		const inside = refuseInTask(args[flagAt + 1]?.text ?? '', checkouts);

		if (inside || shellAt === 0) {
			return inside;
		}
	}

	if (name === 'eval') {
		return refuseInTask(args.map((arg) => arg.text).join(' '), checkouts);
	}

	const texts = words.slice(at).map((word) => word.text);

	if (isTaskOwnCommand(texts)) {
		return TASK_OWN_REFUSAL;
	}

	return isMainSessionWork(texts) ? IN_TASK_REFUSAL : null;
};

// The refusals, worst first: root, then the task's own, then the main session's.
const REFUSAL_RANK = [
	ROOT_REFUSAL,
	TASK_OWN_REFUSAL,
	STRING_COMMAND_REFUSAL,
	MAIN_CHECKOUT_REFUSAL,
	IN_TASK_REFUSAL,
];

// Which refusal a line gets of its commands': the worst one, as it was said (with the strict
// reading's hint when a command read inside another produced it).
const pickRefusal = (refusals: (string | null)[]): string | null => {
	const kind = REFUSAL_RANK.find((rank) => refusals.some((refusal) => refusal?.startsWith(rank)));

	return kind ? (refusals.find((refusal) => refusal?.startsWith(kind)) ?? null) : null;
};

const withHint = (refusal: string | null): string | null =>
	refusal && !refusal.endsWith(STRICT_HINT) ? `${refusal}${STRICT_HINT}` : refusal;

// What the quote-aware reading does not model; a line with any of it is read strictly instead.
const UNMODELLED = [
	/\\/, // a backslash escape
	/<</, // a heredoc, which hides the lines after it
	/\$\(|`/, // a command substitution
	/\+=/, // an append
	/\benv\b.*\s(?:-[A-Za-z]*S|--split-string)/, // env -S runs a string as a command
];
const countOf = (line: string, char: string): number => line.split(char).length - 1;

export const isUnmodelled = (line: string): boolean =>
	UNMODELLED.some((pattern) => pattern.test(line)) ||
	countOf(line, '"') % 2 === 1 ||
	countOf(line, "'") % 2 === 1;

export const STRICT_HINT =
	' If this is only text (a commit message), write it to a file and use git commit -F.';

// The strict reading: quotes ignored, the line split at every separator, a heredoc's lines and a
// substitution's text read as commands too; any root tool, a string run as a command, and the usual
// command-word checks.
const refuseStrictly = (line: string, checkouts?: MainCheckouts): string | null => {
	const parts = line
		.split(/&&|\|\||[;&|\n()`]|\$\(|<</)
		.map((part) => part.trim())
		.filter(Boolean);
	const refusals = parts.map((part): string | null => {
		const texts = part
			.split(/\s+/)
			.map((word) => word.replace(/[\\'"]/g, ''))
			.filter(Boolean);
		const words = texts.map((text) => ({ text, isQuoted: false, bare: text }));

		if (words.some((word) => ROOT_TOOLS.has(nameOf(word)))) {
			return ROOT_REFUSAL;
		}

		// A string run as a command: any shell word with a -c after it (setsid sh -c, ssh host bash
		// -c), or env -S. Its text cannot be read reliably here; a shell that was only an argument is
		// refused too, and the hint says how to get past that.
		const { at } = findCommandWord(words);
		const after = words.slice(at + 1).map((word) => word.text);
		const isShellRun = words.some(
			(word, index) => SHELLS.has(nameOf(word)) && texts.slice(index + 1).some(isShellFlag),
		);

		if (
			isShellRun ||
			(nameOf(words[at]) === 'env' &&
				after.some((text) => /^(?:-[A-Za-z]*S|--split-string)/.test(text)))
		) {
			return STRING_COMMAND_REFUSAL;
		}

		return refuseCommand(words, checkouts);
	});

	return withHint(pickRefusal(refusals));
};

// The whole commands that only read CREW_TASK. Any other command with the text CREW_TASK in it is
// refused, quoted or not: bash has too many ways to write a variable to tell them from a mention.
const TASK_ENV_READS = new Set([
	'echo $CREW_TASK',
	'echo "$CREW_TASK"',
	'echo ${CREW_TASK}',
	'printenv CREW_TASK',
]);

// A command with CREW_TASK in its text, also once quotes and backslashes are taken out (unset
// "CREW_"TASK), that is not one of the plain reads. Each command of the line is judged alone, split
// at every separator, quoted or not: a separator inside quotes only splits the text more finely.
const namesTaskEnv = (line: string): boolean =>
	line
		.split(/&&|\|\||[;&|\n]/)
		.map((part) => part.trim())
		.some(
			(part) =>
				(part.includes(TASK_ENV) || part.replace(/["'\\]/g, '').includes(TASK_ENV)) &&
				!TASK_ENV_READS.has(part),
		);

export const refuseInTask = (line: string, checkouts?: MainCheckouts): string | null => {
	const refusal = isUnmodelled(line)
		? refuseStrictly(line, checkouts)
		: pickRefusal(readCommands(line).map((words) => refuseCommand(words, checkouts)));
	const isTaskEnvNamed = namesTaskEnv(line);

	return isTaskEnvNamed ? pickRefusal([refusal, withHint(TASK_OWN_REFUSAL)]) : refusal;
};
