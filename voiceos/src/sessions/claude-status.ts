// Whether sessions can run here: Claude Code is found, and signed in. Asked by the first run.
import { createLogger } from '../log.js';
import type { ApiClaudeStatus } from '../api/schema.js';

const log = createLogger('sessions');

const STATUS_TIMEOUT_MS = 10_000;

export type RunClaude = (bin: string, args: string[]) => Promise<string>;

// Only loggedIn is read: the rest of the answer names the account. null: it did not say.
export const readSignedIn = (output: string): boolean | null => {
	try {
		const { loggedIn } = JSON.parse(output) as { loggedIn?: unknown };

		return typeof loggedIn === 'boolean' ? loggedIn : null;
	} catch {
		return null;
	}
};

// In a session's environment, so an API key sessions never use does not count as signed in.
export const createClaudeRunner =
	(env: Record<string, string | undefined>, timeoutMs = STATUS_TIMEOUT_MS): RunClaude =>
	async (bin, args) => {
		const claude = Bun.spawn([bin, ...args], {
			env,
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'ignore',
			timeout: timeoutMs,
		});
		// The timeout above ends claude alone: a process it left holding stdout would keep this open.
		const late = Promise.withResolvers<never>();
		const timer = setTimeout(() => late.reject(new Error('timed out')), timeoutMs);

		try {
			return await Promise.race([new Response(claude.stdout).text(), late.promise]);
		} finally {
			clearTimeout(timer);
		}
	};

interface CreateClaudeStatusReaderParams {
	// null: not found; undefined: the SDK's own runs, which has no command to ask.
	findClaude: () => string | null | undefined;
	run: RunClaude;
}

export const createClaudeStatusReader = ({
	findClaude,
	run,
}: CreateClaudeStatusReaderParams): (() => Promise<ApiClaudeStatus>) => {
	const read = async (): Promise<ApiClaudeStatus> => {
		const bin = findClaude();

		if (bin === null) {
			return { isInstalled: false, isSignedIn: null };
		}

		if (bin === undefined) {
			return { isInstalled: true, isSignedIn: null };
		}

		try {
			return { isInstalled: true, isSignedIn: readSignedIn(await run(bin, ['auth', 'status'])) };
		} catch (error) {
			log.warn('claude status not read', { error: String(error) });

			return { isInstalled: true, isSignedIn: null };
		}
	};

	let current: Promise<ApiClaudeStatus> | null = null;

	// Each read starts a process, so every page asking at once shares one.
	return () => {
		current ??= read().finally(() => {
			current = null;
		});

		return current;
	};
};
