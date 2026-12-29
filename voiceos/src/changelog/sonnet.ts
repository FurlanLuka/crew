// One question to Claude Sonnet, on the developer's own Claude login. It only reads what it is given: no
// tools, no settings, no servers, no project's instructions, and nothing of it is kept.
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { createLogger } from '../log.js';

const log = createLogger('changelog');

const MODEL = 'claude-sonnet-5-6';
const TIMEOUT_MS = 3 * 60_000;

export type PauseReason = 'limit' | 'login' | 'error';

export type Asked = { kind: 'answered'; text: string } | { kind: 'refused'; reason: PauseReason };

const LOGIN_ERRORS = new Set([
	'authentication_failed',
	'oauth_org_not_allowed',
	'account_on_hold',
	'verification_required',
]);
const LIMIT_ERRORS = new Set(['rate_limit', 'billing_error']);

const reasonOf = (error: unknown): PauseReason => {
	if (typeof error !== 'string') {
		return 'error';
	}

	if (LOGIN_ERRORS.has(error)) {
		return 'login';
	}

	return LIMIT_ERRORS.has(error) ? 'limit' : 'error';
};

export interface SonnetOptions {
	// A session's own environment: the developer's Claude login, never an API key
	env: Record<string, string | undefined>;
	// null: no Claude Code on this machine
	findClaude: () => string | null | undefined;
	// An empty folder to run in
	dir: string;
	runQuery?: typeof sdkQuery;
}

interface AskSonnetParams {
	systemPrompt: string;
	prompt: string;
	// What it is about, for the log
	about: Record<string, unknown>;
	signal: AbortSignal;
}

export const askSonnet = async (
	{ env, findClaude, dir, runQuery = sdkQuery }: SonnetOptions,
	{ systemPrompt, prompt, about, signal }: AskSonnetParams,
): Promise<Asked> => {
	const abort = new AbortController();
	const stop = () => abort.abort();
	const timer = setTimeout(stop, TIMEOUT_MS);
	const claudeBin = findClaude();
	let error: unknown;

	signal.addEventListener('abort', stop, { once: true });

	try {
		const answers = runQuery({
			prompt,
			options: {
				abortController: abort,
				model: MODEL,
				effort: 'medium',
				systemPrompt,
				tools: [],
				settingSources: [],
				strictMcpConfig: true,
				persistSession: false,
				maxTurns: 1,
				cwd: dir,
				env,
				...(claudeBin ? { pathToClaudeCodeExecutable: claudeBin } : {}),
			},
		});

		for await (const message of answers) {
			if (message.type === 'assistant' && message.error) {
				error = message.error;
			}

			if (message.type === 'result' && message.subtype === 'success' && !message.is_error) {
				return { kind: 'answered', text: message.result };
			}
		}
	} catch (thrown) {
		// The SDK ends a refused run by throwing; what Claude Code said before it is the reason
		// Its words stay out of the log: they can quote what was asked
		log.warn('Sonnet did not answer', {
			...about,
			error: thrown instanceof Error ? thrown.name : typeof thrown,
			reason: reasonOf(error),
		});
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', stop);
	}

	return { kind: 'refused', reason: reasonOf(error) };
};
