// The Crew session's "✓ recorded" lines, pure: read from the crew commands it ran, never from its
// prose.
import type { StreamItem } from '../../shared/protocol.js';

// A crew command line, split like a shell would: quotes kept together, quotes dropped.
export const splitCommandLine = (line: string): string[] => {
	const words: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	let hasWord = false;

	for (const char of line) {
		if (quote) {
			if (char === quote) {
				quote = null;
			} else {
				current += char;
			}
		} else if (char === '"' || char === "'") {
			quote = char;
			hasWord = true;
		} else if (/\s/.test(char)) {
			if (hasWord || current) {
				words.push(current);
			}

			current = '';
			hasWord = false;
		} else {
			current += char;
		}
	}

	if (hasWord || current) {
		words.push(current);
	}

	return words;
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

// The first crew command in a shell line, and the machine it runs on.
export const readCrewCall = (command: string): CrewCall | null => {
	const words = splitCommandLine(command);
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

// Said what it would do, did nothing.
const PREVIEW_FLAGS = ['--dry-run', '--plan'];

// What a successful crew command recorded, in words; null for a read.
export const describeRecorded = (command: string): string | null => {
	const call = readCrewCall(command.replace(/^run\s+/, '').trim());
	const line =
		call && !PREVIEW_FLAGS.some((flag) => call.args.includes(flag))
			? describeArgs(call.args)
			: null;

	return line && call?.machine ? `${line}, on ${call.machine}` : line;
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

	if (verb === 'dev' && noun === 'rm') {
		return args[1] ? `Removed dev server ${args[1]}` : null;
	}

	if (verb === 'rm' && noun) {
		const what = noun === 'worktree' ? 'workstream' : noun === 'workspace' ? 'project' : noun;

		return `Removed ${what}${args[0] ? ` ${args.join(' ')}` : ''}`;
	}

	if (verb === 'check' && noun === 'project') {
		return args[0] ? `Checked ${args[0]}` : null;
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

// "✓ recorded" lines from the Crew session's own successful crew calls: from the command, never
// from what Claude says it did.
export const listRecordedLines = (stream: StreamItem[]): RecordedLine[] => {
	const lines: RecordedLine[] = [];

	stream.forEach((item, index) => {
		if (item.kind !== 'tool' || !item.summary.startsWith('run ')) {
			return;
		}

		const result = stream
			.slice(index + 1)
			.find((later) => later.kind === 'tool_result' || later.kind === 'tool');

		if (result?.kind !== 'tool_result' || !result.ok) {
			return;
		}

		const text = describeRecorded(item.summary);

		if (text) {
			lines.push({ afterId: item.id, text });
		}
	});

	return lines;
};
