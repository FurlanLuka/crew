// The Crew session's "✓ recorded" lines, pure: read from the crew commands it ran, never from its
// prose.
import type { StreamItem } from '../../shared/protocol.js';

// The stream cuts a long command short, and ends it so.
const CUT = '…';

interface ShellCommand {
	words: string[];
	// What joins it to the next one; '' at the line's end.
	joiner: string;
}

const REDIRECT = /^(\d*|&)(>>?|<)/;
const BARE_REDIRECT = /^(\d*|&)(>>?|<)$/;

// A redirect is no word of the command, nor is the file it names.
const dropRedirects = (words: string[]): string[] =>
	words.filter(
		(word, index) => !REDIRECT.test(word) && !BARE_REDIRECT.test(words[index - 1] ?? ''),
	);

// The & of 2>&1 and of &> joins nothing.
const isRedirectMark = (line: string, at: number): boolean =>
	line[at] === '&' && (line[at - 1] === '>' || line[at + 1] === '>');

// A shell line's commands, split like a shell would: quotes kept together, quotes dropped.
export const splitCommands = (line: string): ShellCommand[] => {
	const commands: ShellCommand[] = [];
	let words: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	let hasWord = false;

	const endWord = (): void => {
		if (hasWord || current) {
			words.push(current);
		}

		current = '';
		hasWord = false;
	};

	const endCommand = (joiner: string): void => {
		endWord();
		commands.push({ words: dropRedirects(words), joiner });
		words = [];
	};

	for (let at = 0; at < line.length; at += 1) {
		const char = line[at] as string;

		if (quote) {
			if (char === quote) {
				quote = null;
			} else {
				current += char;
			}
		} else if (char === '"' || char === "'") {
			quote = char;
			hasWord = true;
		} else if (/[;|&\n]/.test(char) && !isRedirectMark(line, at)) {
			const isDouble = (char === '&' || char === '|') && line[at + 1] === char;

			endCommand(isDouble ? char + char : char);
			at += isDouble ? 1 : 0;
		} else if (/\s/.test(char)) {
			endWord();
		} else {
			current += char;
		}
	}

	endCommand('');

	return commands;
};

const readFlag = (args: string[], name: string): string | null => {
	const prefix = `--${name}=`;

	return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length) ?? null;
};

const positional = (args: string[]): string[] => args.filter((arg) => !arg.startsWith('-'));

export interface CrewCall {
	// null: this Mac.
	machine: string | null;
	// Its words after crew.
	args: string[];
}

// crew server machines run <id> -- <crew words>: that command, on that machine.
const REMOTE_RUN = ['server', 'machines', 'run'];

const readCrewCall = (words: string[]): CrewCall | null => {
	const start = words.indexOf('crew');

	if (start < 0) {
		return null;
	}

	const args = words.slice(start + 1);
	const [machine, mark, ...inner] = args.slice(REMOTE_RUN.length);

	return REMOTE_RUN.every((word, index) => args[index] === word) && machine && mark === '--'
		? { machine, args: inner }
		: { machine: null, args };
};

// The commands from which a line's success speaks for each: a shell answers with its last one, so only
// those joined to the end by && are known to have worked.
const findProvenFrom = (commands: ShellCommand[]): number => {
	const lastOther = commands.findLastIndex(({ joiner }) => joiner !== '' && joiner !== '&&');

	return commands[lastOther]?.joiner === '||' ? commands.length : lastOther + 1;
};

// A line's commands, those it proves apart. Cut short, the word it was cut in is none, and what followed is
// unknown: it only speaks for a line of one long command.
const readCommands = (line: string): { command: ShellCommand; isProven: boolean }[] => {
	const commands = splitCommands(line.replace(/[;\s]+$/, ''));
	const isCut = line.endsWith(CUT);
	const provenFrom = isCut
		? commands.length === 1
			? 0
			: commands.length
		: findProvenFrom(commands);

	return commands.map((command, index) => ({
		command:
			isCut && index === commands.length - 1
				? { ...command, words: command.words.slice(0, -1) }
				: command,
		isProven: index >= provenFrom,
	}));
};

export interface CrewLineCall extends CrewCall {
	// The line's success says that this one worked.
	isProven: boolean;
}

// The crew commands in a shell line, in order, each with the machine it runs on.
export const readCrewCalls = (line: string): CrewLineCall[] =>
	readCommands(line).flatMap(({ command, isProven }) => {
		const call = readCrewCall(command.words);

		return call ? [{ ...call, isProven }] : [];
	});

// Said what it would do, did nothing.
export const PREVIEW_FLAGS = ['--dry-run', '--plan'];

const describeCall = (call: CrewCall): string | null => {
	const line = PREVIEW_FLAGS.some((flag) => call.args.includes(flag))
		? null
		: describeArgs(call.args);

	return line && call.machine ? `${line}, on ${call.machine}` : line;
};

// What a successful shell line's crew commands recorded, in words; null for reads alone.
export const describeRecorded = (command: string): string | null => {
	const lines = readCrewCalls(command.replace(/^run\s+/, '').trim()).flatMap(
		(call) => (call.isProven && describeCall(call)) || [],
	);

	return lines.length > 0 ? lines.join(' · ') : null;
};

// Never a value: bindings and workstream values can carry credentials, so only their names are said.
const describeArgs = ([verb, noun, ...rest]: string[]): string | null => {
	const args = positional(rest);

	// crew add repo without a slash is crew add project; with one it adds repos to a workstream.
	if (verb === 'add' && noun === 'repo' && args[0]?.includes('/')) {
		return args.length > 1 ? `Added ${args.slice(1).join(', ')} to ${args[0]}` : null;
	}

	if (verb === 'add' && (noun === 'project' || noun === 'repo')) {
		const setup = readFlag(rest, 'setup');
		const envCmd = readFlag(rest, 'env-cmd');

		if (setup !== null || envCmd !== null) {
			return setup !== null ? `Install: ${setup || 'none'}` : 'Env command recorded';
		}

		return args[0] ? `Added ${args[0]}` : 'Added a repo';
	}

	if (verb === 'add' && noun === 'binding') {
		const name = readFlag(rest, 'var') ?? args[1];
		const scope = args[0]?.includes('/') ? ` (${args[0].split('/')[1]} only)` : '';

		return name ? `Environment: ${name}${scope}` : 'Environment recorded';
	}

	if (verb === 'add' && noun === 'workstream') {
		const like = readFlag(rest, 'like');
		const what = like
			? ` (like ${like})`
			: args.length > 1
				? ` (${args.slice(1).join(', ')})`
				: readFlag(rest, 'dir') !== null
					? ' (a folder)'
					: '';

		return args[0] ? `Workstream: ${args[0]}${what}` : null;
	}

	// The pre-8.0 spellings, said in today's words: a workspace was the project, with its repos.
	if (verb === 'add' && noun === 'workspace') {
		return args[0]
			? `Project: ${args[0]}${args.length > 1 ? ` (${args.slice(1).join(', ')})` : ''}`
			: null;
	}

	if (verb === 'add' && noun === 'worktree') {
		return args[0] ? `Workstream: ${args[0]}` : null;
	}

	if (verb === 'add' && noun === 'override') {
		const name = args[1]?.split('=')[0];

		return name ? `Set for ${args[0]}: ${name.replace(/^[^.]*\./, '')}` : null;
	}

	if (verb === 'dev' && noun === 'add') {
		const name = readFlag(rest, 'name') ?? args[1];
		const port = readFlag(rest, 'port');
		const renamed = readFlag(rest, 'rename');

		if (renamed && name && renamed !== name) {
			return `Renamed dev server ${renamed} → ${name}`;
		}

		return name
			? `Dev server: ${name}${port && port !== '0' ? ` :${port}` : " (no port, it doesn't listen)"}`
			: null;
	}

	if (verb === 'dev' && noun === 'setup' && rest.includes('--apply')) {
		const port = readFlag(rest, 'port');

		return args[0] ? `Dev server for ${args[0]}${port ? `, :${port}` : ''}` : null;
	}

	if (verb === 'dev' && noun === 'rm') {
		return args[1] ? `Removed dev server ${args[1]}` : null;
	}

	if (verb === 'rm' && noun) {
		const what = noun === 'worktree' ? 'workstream' : noun === 'workspace' ? 'project' : noun;

		return `Removed ${what}${args[0] ? ` ${args.join(' ')}` : ''}`;
	}

	// Without --wait it has only started, and --status only asks.
	if (verb === 'check' && (noun === 'project' || noun === 'repo')) {
		return args[0] && rest.includes('--wait') ? `Checked ${args[0]}` : null;
	}

	if (verb === 'rename' && (noun === 'worktree' || noun === 'workstream')) {
		return args[0] && args[1] ? `Renamed ${args[0]} to ${args[1]}` : null;
	}

	if (verb === 'duplicate') {
		return noun && args[0] ? `Duplicated ${noun} as ${args[0]}` : null;
	}

	if ((verb === 'voice' || verb === 'server') && noun === 'machines' && rest[0] === 'add') {
		return args[1] ? `Machine: ${readFlag(rest, 'name') ?? args[1]} (${args[1]})` : null;
	}

	if (verb === 'config' && noun === 'set') {
		return args[0] ? `Setting: ${args[0]}` : null;
	}

	if (verb === 'import') {
		return 'Imported';
	}

	return null;
};

export interface RecordedLine {
	// The tool line it follows in the stream.
	afterId: string;
	text: string;
}

// Whether the command at this place in the stream worked; null: no answer yet.
export const readOutcome = (stream: StreamItem[], index: number): boolean | null => {
	const result = stream
		.slice(index + 1)
		.find((later) => later.kind === 'tool_result' || later.kind === 'tool');

	return result?.kind === 'tool_result' ? result.ok : null;
};

// "✓ recorded" lines from the Crew session's own successful crew calls: from the command, never
// from what Claude says it did.
export const listRecordedLines = (stream: StreamItem[]): RecordedLine[] => {
	const lines: RecordedLine[] = [];

	stream.forEach((item, index) => {
		if (item.kind !== 'tool' || !item.summary.startsWith('run ')) {
			return;
		}

		if (!readOutcome(stream, index)) {
			return;
		}

		const text = describeRecorded(item.summary);

		if (text) {
			lines.push({ afterId: item.id, text });
		}
	});

	return lines;
};
