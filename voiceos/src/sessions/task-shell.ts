// What a task session's Bash commands may not do, read off the command text: installs, dev servers
// and crew's commands on the real checkout (the main session's), root, its own claim and limits,
// and CREW_TASK. A nudge that keeps the task's Claude on its own work, as CLAUDE.md records — not a
// security boundary: a determined command gets past any reading of shell. Pure.

export const TASK_ENV = 'CREW_TASK';

export const IN_TASK_REFUSAL =
	'Not in a task: that belongs to the main session (it owns installs, dev servers and the real checkout). Ask it with ask_main, or say in your status what it should run.';

export const TASK_OWN_REFUSAL =
	"Not in a task: its claim, budget, rounds, spend and session marks are the developer's and Voice OS's, and CREW_TASK stays as it is. Say in your status what should change.";

export const STRING_COMMAND_REFUSAL =
	'Not in a task: a command run from a string (sh -c, env -S) beside shell this guard does not read is refused. Run the command itself.';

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
const readEnvFlags = (
	words: Word[],
	from: number,
): { next: number; isCleared: boolean; unsets: string[] } => {
	const unsets: string[] = [];
	let next = from;
	let isCleared = false;

	while (next < words.length) {
		const word = words[next] as Word;

		if (word.text === '-' || word.text === '-i' || word.text === '--ignore-environment') {
			isCleared = true;
			next++;
		} else if (word.text === '--unset' || word.text === '-u') {
			unsets.push(words[next + 1]?.text ?? '');
			next += 2;
		} else if (ENV_VALUE_FLAGS.has(word.text)) {
			next += 2;
		} else if (word.text.startsWith('--unset=')) {
			unsets.push(word.text.slice('--unset='.length));
			next++;
		} else if (flagLetters(word).length) {
			const letters = flagLetters(word);
			const unsetAt = letters.indexOf('u');
			const before = unsetAt < 0 ? letters : letters.slice(0, unsetAt);

			isCleared ||= before.includes('i');

			if (unsetAt >= 0) {
				const glued = word.text.slice(unsetAt + 2);

				unsets.push(glued || (words[next + 1]?.text ?? ''));
				next += glued ? 1 : 2;
			} else {
				next++;
			}
		} else if (word.text.startsWith('-') && !word.isQuoted) {
			next++;
		} else if (isAssignment(word)) {
			next++;
		} else {
			break;
		}
	}

	return { next, isCleared, unsets };
};

// Ways to look at CREW_TASK that change nothing: a bare export or readonly, declare -p, typeset -p.
const isTaskEnvRead = (name: string, args: Word[]): boolean => {
	const flags = args.filter((arg) => arg.text.startsWith('-') || arg.text.startsWith('+'));

	switch (name) {
		case 'export':
			return flags.length === 0;
		case 'readonly':
			return true;
		case 'declare':
		case 'typeset':
			return (
				flags.some((flag) => /^-[A-Za-z]*p/.test(flag.text)) &&
				!flags.some((flag) => flag.text.startsWith('+'))
			);
		default:
			return false;
	}
};

// The builtins that set, unset, shadow or un-export a shell variable.
const VARIABLE_BUILTINS = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'unset']);

// A builtin's argument names CREW_TASK, quoted or not (unset "CREW_TASK" unsets it all the same),
// by its name alone: what comes before an =, or the whole of it. A value that mentions CREW_TASK
// (export MSG="CREW_TASK is fine") names MSG.
const namesTaskEnv = (word: Word): boolean => {
	const name = word.text.includes('=') ? word.text.slice(0, word.text.indexOf('=')) : word.text;

	// CREW_TASK, CREW_TASK[0], CREW_TASK+ (of +=): the variable, never a sentence that starts with it.
	return new RegExp(`^${TASK_ENV}(?:\\[[^\\]]*\\])?\\+?$`).test(name);
};

const ROOT_TOOLS = new Set(['sudo', 'doas', 'su', 'pkexec', 'run0']);
const SHELLS = new Set(['sh', 'bash', 'zsh']);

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

// crew's task flags only the developer and Voice OS set: the limits, the spend, the report and the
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
// The claim on a run is Voice OS's: a task never takes or drops one itself.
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

// One command's refusal, or null: what it runs, read from its command word on.
const refuseCommand = (words: Word[]): string | null => {
	const start = findCommandWord(words);

	if (start.assignments.some((word) => word.text.startsWith(`${TASK_ENV}=`))) {
		return TASK_OWN_REFUSAL;
	}

	let at = start.at;
	let isCleared = start.isCleared;
	let name = nameOf(words[at]);

	// env -i, env -u CREW_TASK: what it does to the environment, then the command it runs.
	if (name === 'env') {
		const flags = readEnvFlags(words, at + 1);

		if (
			flags.unsets.includes(TASK_ENV) ||
			words.slice(at + 1, flags.next).some((word) => word.text.startsWith(`${TASK_ENV}=`))
		) {
			return TASK_OWN_REFUSAL;
		}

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

	// sh -c "…", bash -lc '…', eval "…": the command inside, read the same way.
	if (SHELLS.has(name)) {
		const flagAt = args.findIndex((arg) => !arg.isQuoted && /^-[a-z]*c[a-z]*$/.test(arg.text));

		if (flagAt >= 0) {
			return refuseInTask(args[flagAt + 1]?.text ?? '');
		}
	}

	if (name === 'eval') {
		return refuseInTask(args.map((arg) => arg.text).join(' '));
	}

	const isTaskEnvSet = args.some((arg) => namesTaskEnv(arg) && arg.text.includes('='));

	if (
		VARIABLE_BUILTINS.has(name) &&
		args.some(namesTaskEnv) &&
		(isTaskEnvSet || !isTaskEnvRead(name, args))
	) {
		return TASK_OWN_REFUSAL;
	}

	const texts = words.slice(at).map((word) => word.text);

	if (isTaskOwnCommand(texts)) {
		return TASK_OWN_REFUSAL;
	}

	return isMainSessionWork(texts) ? IN_TASK_REFUSAL : null;
};

// The refusals, worst first: root, then the task's own, then the main session's.
const REFUSAL_RANK = [ROOT_REFUSAL, TASK_OWN_REFUSAL, STRING_COMMAND_REFUSAL, IN_TASK_REFUSAL];

// Which refusal a line gets of its commands' (each maybe with the strict hint, from a command read
// inside another): the worst one, its hint left to the caller.
const pickRefusal = (refusals: (string | null)[]): string | null =>
	REFUSAL_RANK.find((kind) => refusals.some((refusal) => refusal?.startsWith(kind))) ?? null;

// What the quote-aware reading does not model; a line with any of it is read strictly instead.
const UNMODELLED = [
	/\\/, // a backslash escape
	/<</, // a heredoc, which hides the lines after it
	/\$\(|`/, // a command substitution
	/\+=/, // an append
	/\benv\b.*\s(?:-[A-Za-z]*S|--split-string)/, // env -S runs a string as a command
];
// Commands that write a variable named in their arguments, in ways the quote-aware reading does not
// all model (read, printf -v, for …).
const VARIABLE_WRITERS = new Set([
	'read',
	'printf',
	'mapfile',
	'readarray',
	'for',
	'declare',
	'typeset',
	'local',
	'export',
	'unset',
	'readonly',
]);

// A command whose command word writes variables and one of whose arguments names CREW_TASK.
const writesTaskEnv = (words: Word[]): boolean => {
	const { at } = findCommandWord(words);

	return VARIABLE_WRITERS.has(nameOf(words[at])) && words.slice(at + 1).some(namesTaskEnv);
};

const countOf = (line: string, char: string): number => line.split(char).length - 1;

export const isUnmodelled = (line: string): boolean =>
	UNMODELLED.some((pattern) => pattern.test(line)) ||
	countOf(line, '"') % 2 === 1 ||
	countOf(line, "'") % 2 === 1 ||
	(line.includes(TASK_ENV) && readCommands(line).some(writesTaskEnv));

// The commands that only read CREW_TASK, for the strict reading.
const TASK_ENV_READS = [
	/^echo\s+"?\$\{?CREW_TASK\}?"?$/,
	/^printenv\s+CREW_TASK$/,
	/^(?:declare|typeset)(?:\s+-[A-Za-z]+)*\s+-[A-Za-z]*p[A-Za-z]*(?:\s+-[A-Za-z]+)*\s+CREW_TASK$/,
	/^(?:export|readonly)\s+CREW_TASK$/,
	/^(?:grep|egrep|rg)\s/,
];

export const STRICT_HINT =
	' If this is only text (a commit message), write it to a file and use git commit -F.';

// The strict reading: quotes ignored, the line split at every separator, a heredoc's lines and a
// substitution's text read as commands too; any root tool, any CREW_TASK outside a plain read, and
// the usual command-word checks.
const refuseStrictly = (line: string): string | null => {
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

		// A string run as a command (sh -c, env -S): its text cannot be read reliably here.
		if (
			(words.some((word) => SHELLS.has(nameOf(word))) &&
				texts.some((text) => /^-[a-z]*c[a-z]*$/.test(text))) ||
			(texts.includes('env') && texts.some((text) => /^(?:-[A-Za-z]*S|--split-string)/.test(text)))
		) {
			return STRING_COMMAND_REFUSAL;
		}

		if (part.includes(TASK_ENV) && !TASK_ENV_READS.some((read) => read.test(texts.join(' ')))) {
			return TASK_OWN_REFUSAL;
		}

		return refuseCommand(words);
	});
	const refusal = pickRefusal(refusals);

	return refusal ? `${refusal}${STRICT_HINT}` : null;
};

export const refuseInTask = (line: string): string | null =>
	isUnmodelled(line) ? refuseStrictly(line) : pickRefusal(readCommands(line).map(refuseCommand));
