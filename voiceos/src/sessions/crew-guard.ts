// The prompt before anything destructive in the Crew session: a PreToolUse hook that sends the call
// to the developer, whatever the permission mode. It stops accidents and misheard words, not a
// hostile model (an accepted risk: its shell is the developer's), so the reading errs towards asking: the line is
// read with its quotes ignored and with them kept, either is enough, and a crew command counts wherever
// it stands (behind ssh, inside a command run from a string, after xargs, even in an echo). A command
// built by expansion is out of its reach; one whose arguments hold an expansion is not.
import type { HookCallbackMatcher, HookEvent } from '@anthropic-ai/claude-agent-sdk';
import { createLogger } from '../log.js';

const log = createLogger('sessions');

// Before it, Auto mode could answer a hook's ask by itself.
export const MIN_ASK_VERSION = '2.1.211';

export const UPDATE_CLAUDE_REFUSAL = `This needs the developer's OK, and asking for it needs Claude Code ${MIN_ASK_VERSION} or newer. Tell the developer to update Claude Code (claude update), or to run the command in a terminal.`;

const ASK_REASON = 'Destructive for crew: the developer decides.';

const ASK_UNLESS_DRY_RUN = new Set(['restore', 'migrate', 'kill', 'clean']);
// They take no --dry-run: with it, they would still act.
const ALWAYS_ASK = new Set(['uninstall', '_restore']);
// crew rm's nouns that take no --dry-run: with it, they would still remove.
const RM_WITHOUT_DRY_RUN = new Set(['binding', 'override', 'project']);
const SERVER_ASKS = new Set(['stop', 'restart', '_restart', '_dev-push']);

const SERVER_VERB_ASKS: Record<string, string[]> = {
	remote: ['stop'],
	dev: ['_handoff'],
	machines: ['rm'],
	phones: ['add', 'rm'],
	tailscale: ['serve', 'off'],
};

const isFlag = (word: string): boolean => word.startsWith('-');

const asksOnServer = (args: string[]): boolean => {
	const [noun = '', verb = ''] = args.filter((word) => !isFlag(word));

	if (noun === 'machines' && verb === 'run') {
		const at = args.indexOf('--');

		// No -- is a form crew refuses, so here the line was cut before it: what runs is not known.
		return at >= 0 ? asksInCrew(args.slice(at + 1)) : !args.includes('--help');
	}

	// The one command here with a dry run: the others ignore the flag and act.
	if (noun === 'dev' && verb === 'push') {
		return !args.includes('--dry-run');
	}

	return SERVER_ASKS.has(noun) || (SERVER_VERB_ASKS[noun] ?? []).includes(verb);
};

// The words after `crew`.
const asksInCrew = (args: string[]): boolean => {
	const at = args.findIndex((word) => !isFlag(word));
	const verb = args[at];

	if (verb === undefined) {
		return false;
	}

	const rest = args.slice(at + 1);
	const [noun = ''] = rest.filter((word) => !isFlag(word));
	// kill's own short form; the others know only the long one.
	const isDryRun = rest.includes('--dry-run') || (verb === 'kill' && rest.includes('-n'));

	if (verb === 'server' || verb === 'voice') {
		return asksOnServer(rest);
	}

	if (verb === 'rm') {
		return !isDryRun || RM_WITHOUT_DRY_RUN.has(noun);
	}

	if (ALWAYS_ASK.has(verb)) {
		return true;
	}

	if (ASK_UNLESS_DRY_RUN.has(verb)) {
		return !isDryRun;
	}

	switch (verb) {
		case 'update':
			return !rest.includes('--check');
		case 'import':
			return rest.includes('--replace');
		case 'trash':
			return noun === 'empty';
		case 'task':
			return noun === 'close';
		case 'changelog':
		case 'chat':
		case 'dev':
		case 'tool':
			return noun === 'rm';
		default:
			return false;
	}
};

// Innermost first, so a nested one is read from the inside out.
// $((…)) counts and <(…) runs a command: words too.
const EXPANSION = /\$\(\(([^()]*)\)\)|[$<>]\(([^()]*)\)|\$\{([^{}]*)\}|`([^`]*)`/;

// Stands where an expansion was: a word like any other, so it never cuts its command in two.
const EXPANDED = 'EXPANDED';

const isCrew = (word: string | undefined): boolean => word?.split('/').pop() === 'crew';

// The line with each expansion made one word, then what ran inside them, as lines of their own.
const liftExpansions = (line: string): string[] => {
	const inner: string[] = [];
	let outer = line;

	for (let match = EXPANSION.exec(outer); match; match = EXPANSION.exec(outer)) {
		const inside = match[1] ?? match[2] ?? match[3] ?? match[4] ?? '';
		// $(which crew) is crew.
		const word = isCrew(inside.trim().split(/\s+/).at(-1)) ? 'crew' : EXPANDED;

		inner.push(inside);
		outer = `${outer.slice(0, match.index)}${word}${outer.slice(match.index + match[0].length)}`;
	}

	return [outer, ...inner];
};

// A redirect and the file it names are no words of their command. Not <(…): that runs a command.
const REDIRECT = /(?:(?<!\S)\d+|&)?(?:<<<|<<-?|<>|<&|>>|>\||>&|<|>)\s*(?!\()[^\s;&|()<>]+/g;

const splitWords = (line: string, separators: RegExp): string[][] =>
	line.split(separators).map((part) => {
		const words = part.split(/\s+/).filter(Boolean);
		const comment = words.findIndex((word) => word.startsWith('#'));

		return comment < 0 ? words : words.slice(0, comment);
	});

// Quotes and escapes dropped, split wherever a shell could start another command. Once more without
// the redirects: one may stand between a command's words, or hold a command itself (<<< "crew …").
const readPlainCommands = (line: string): string[][] => {
	const plain = liftExpansions(line.replace(/[\\'"]/g, '')).join('\n');

	return [plain, plain.replace(REDIRECT, ' ')].flatMap((each) =>
		// xargs' {} is a word.
		splitWords(each.replace(/\{\}/g, EXPANDED), /[;&|\n()`{}<>]/),
	);
};

const QUOTED = /\\([\s\S])|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"/g;

// Quotes kept, as a shell reads them: what is quoted or escaped ends no word and no command, so
// "setup (1).json" is one word. What a quoted text would run is read as a line of its own.
const readQuotedCommands = (line: string): string[][] => {
	const inner: string[] = [];
	const [outer = '', ...expanded] = liftExpansions(line);
	const masked = outer.replace(QUOTED, (_, escaped?: string, single?: string, double?: string) => {
		const text = escaped ?? single ?? double ?? '';

		if (/\s/.test(text)) {
			inner.push(text.replace(/\\(["\\$`])/g, '$1'));
		}

		return text.replace(/[\s;&|()<>`#'"\\]/g, '_') || '_';
	});

	return [
		...splitWords(masked.replace(REDIRECT, ' '), /[;&|\n()`]/),
		...[...inner, ...expanded].flatMap(readQuotedCommands),
	];
};

const readCommands = (line: string): string[][] => {
	const joined = line.replace(/\\\r?\n/g, ' ');

	return [...readPlainCommands(joined), ...readQuotedCommands(joined)];
};

export const needsDeveloper = (line: string): boolean => {
	// An import that replaces asks wherever its flag stands: a file name can cut the command before it.
	const isReplacing = line.includes('--replace');

	return readCommands(line).some((words) =>
		words.some((word, at) => {
			const args = words.slice(at + 1);

			return (
				isCrew(word) &&
				(asksInCrew(args) || (isReplacing && args.find((each) => !isFlag(each)) === 'import'))
			);
		}),
	);
};

const readVersion = (text: string | null): number[] | null => {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? '');

	return match ? match.slice(1).map(Number) : null;
};

export const canAskFromHook = (version: string | null): boolean => {
	const running = readVersion(version);
	const needed = readVersion(MIN_ASK_VERSION) as number[];

	if (!running) {
		return false;
	}

	const at = running.findIndex((part, index) => part !== needed[index]);

	return at < 0 || (running[at] as number) > (needed[at] as number);
};

export interface CreateCrewGuardParams {
	ref: string;
	// The running Claude Code's version, known from its first message on.
	readClaudeVersion: () => string | null;
}

export const createCrewGuard = ({
	ref,
	readClaudeVersion,
}: CreateCrewGuardParams): Partial<Record<HookEvent, HookCallbackMatcher[]>> => ({
	PreToolUse: [
		{
			matcher: 'Bash|Monitor',
			hooks: [
				async (input) => {
					const command =
						input.hook_event_name === 'PreToolUse'
							? String((input.tool_input as { command?: unknown } | undefined)?.command ?? '')
							: '';

					if (!needsDeveloper(command)) {
						return {};
					}

					const version = readClaudeVersion();
					const canAsk = canAskFromHook(version);

					// Never the command: it may name anything.
					log.info('destructive crew command', { ref, canAsk, version });

					return {
						hookSpecificOutput: {
							hookEventName: 'PreToolUse',
							permissionDecision: canAsk ? 'ask' : 'deny',
							permissionDecisionReason: canAsk ? ASK_REASON : UPDATE_CLAUDE_REFUSAL,
						},
					};
				},
			],
		},
	],
});
