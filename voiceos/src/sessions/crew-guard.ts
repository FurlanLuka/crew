// The prompt before anything destructive in the Crew session: a PreToolUse hook that sends the call
// to the developer, whatever the permission mode. It stops accidents and misheard words, not a
// hostile model (the accepted risk CLAUDE.md records), so the reading errs towards asking: quotes
// are ignored, and a crew command counts wherever it stands in the line (behind ssh, inside a
// command run from a string, after xargs, even in an echo). Names built by expansion are out of its
// reach.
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
	discord: ['off'],
};

const isFlag = (word: string): boolean => word.startsWith('-');

const asksOnServer = (args: string[]): boolean => {
	const [noun = '', verb = ''] = args.filter((word) => !isFlag(word));

	if (noun === 'machines' && verb === 'run') {
		const at = args.indexOf('--');

		return at >= 0 && asksInCrew(args.slice(at + 1));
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
	const isDryRun = rest.includes('--dry-run');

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
		case 'chat':
		case 'dev':
		case 'tool':
			return noun === 'rm';
		default:
			return false;
	}
};

// The line's commands as plain words: quotes and escapes dropped, split wherever a shell could start
// another command, a comment left out.
const readPlainCommands = (line: string): string[][] =>
	line
		.replace(/\\\r?\n/g, ' ')
		.replace(/[\\'"]/g, '')
		.split(/[;&|\n()`{}<>]/)
		.map((part) => {
			const words = part.split(/\s+/).filter(Boolean);
			const comment = words.findIndex((word) => word.startsWith('#'));

			return comment < 0 ? words : words.slice(0, comment);
		});

export const needsDeveloper = (line: string): boolean =>
	readPlainCommands(line).some((words) =>
		words.some((word, at) => word.split('/').pop() === 'crew' && asksInCrew(words.slice(at + 1))),
	);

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
