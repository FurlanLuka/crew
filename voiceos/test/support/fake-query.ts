// Stands in for the Agent SDK's query(): the session manager's tests, and the link tests that run a
// real remote host over an in-memory link.

export interface FakeQueryParams {
	failResume?: boolean;
	// Why a resume fails: by default Claude's own "No conversation found"; a kill says something else.
	resumeError?: string;
	// When it says so: at once, unless words are to reach it first.
	resumeFails?: Promise<void>;
	holdTurns?: boolean;
	// What a side-answer fork replies; an Error makes the fork throw.
	sideReply?: unknown[] | Error;
	// A message containing these words asks permission mid-turn (a Bash call) and waits for the answer.
	askOn?: string;
	// The session's slash commands, as Claude Code lists them.
	commands?: { name: string; description: string; argumentHint: string }[];
	// The models it offers, as Claude Code's supportedModels() lists them.
	supportedModels?: {
		value: string;
		resolvedModel?: string;
		displayName: string;
		description: string;
	}[];
	// Listing the models fails with this (an older CLI, a control error).
	modelsError?: Error;
	// A plugin reload asked to hold on cache impact is held.
	holdReload?: boolean;
	// What the session lists after a reload (else the same commands).
	reloadedCommands?: { name: string; description: string; argumentHint: string }[];
	// Reload and model calls fail with this.
	controlError?: Error;
	// As the real CLI: its init message comes only with the first words.
	isInitLate?: boolean;
	// What each turn costs. Its result's total_cost_usd is the query's running total, as the SDK's.
	costUsd?: number;
	// A resumed query's total starts from what its transcript saved, as the SDK's does.
	resumedTotal?: number;
	// A message containing these words ends its turn at the run's maxBudgetUsd.
	budgetStopOn?: string;
	// A message containing these words gets no turn of its own: Claude Code folds it into the next
	// message's, one result naming both.
	foldOn?: string;
	// What the session does in the turn a message begins: Claude Code's messages ahead of its result.
	work?: (text: string) => unknown[];
}

interface FakeQueryCall {
	prompt: AsyncIterable<{ message: { content: string }; uuid?: string }>;
	options: {
		abortController: AbortController;
		cwd: string;
		resume?: string;
		forkSession?: boolean;
		persistSession?: boolean;
		permissionMode?: string;
		systemPrompt: { append: string };
		canUseTool?: (
			toolName: string,
			input: Record<string, unknown>,
			options: { signal: AbortSignal; suggestions: unknown[] },
		) => Promise<{ behavior: string }>;
	};
}

export const createFakeQuery = ({
	failResume = false,
	resumeError = 'No conversation found with session ID',
	resumeFails,
	holdTurns = false,
	sideReply = [],
	askOn,
	commands = [],
	supportedModels = [],
	modelsError,
	holdReload = false,
	reloadedCommands,
	controlError,
	isInitLate = false,
	costUsd = 0,
	resumedTotal = 0,
	budgetStopOn,
	foldOn,
	work,
}: FakeQueryParams = {}) => {
	const reloads: string[] = [];
	let pushCommands: (next: unknown[]) => void = () => undefined;
	const models: string[] = [];
	// The mode each query opened in, then every switch, in order.
	const modes: string[] = [];
	// Stands in for the Agent SDK; holdTurns: a turn only ends when interrupted, like a cut reply.
	const started: string[] = [];
	const prompts: string[] = [];
	const sent: string[] = [];
	// Counts interrupts across the fake's lifetime.
	let interrupts = 0;
	const forks: FakeQueryCall['options'][] = [];
	// A fork is asked with one prompt string: the side question.
	const forkPrompts: unknown[] = [];
	// How each mid-turn ask was answered, in order.
	const decisions: string[] = [];

	const runQuery = ((call: FakeQueryCall) => {
		// A side answer's fork keeps no transcript; a session started from another's (a task forked from
		// its main session) is a session like any other.
		if (call.options.forkSession && call.options.persistSession === false) {
			forks.push(call.options);
			forkPrompts.push(call.prompt);

			return {
				async *[Symbol.asyncIterator]() {
					if (sideReply instanceof Error) {
						throw sideReply;
					}

					yield* sideReply;
				},
			};
		}

		if (failResume && call.options.resume) {
			return {
				[Symbol.asyncIterator]: () => ({
					next: async () => {
						await resumeFails;
						throw new Error(resumeError);
					},
				}),
				interrupt: async () => undefined,
				setPermissionMode: async () => undefined,
			};
		}

		started.push(call.options.cwd);
		modes.push(`open ${call.options.permissionMode ?? 'none'}`);
		let listed = commands;
		prompts.push(call.options.systemPrompt.append);

		const { signal } = call.options.abortController;
		let total = call.options.resume ? resumedTotal : 0;
		const init = {
			type: 'system',
			subtype: 'init',
			session_id: `s-${started.length}`,
			claude_code_version: '2.1.358',
		};
		const queued: unknown[] = isInitLate ? [] : [init];
		let isInitSent = !isInitLate;

		// Replaced by each wait so a new message or interrupt wakes the stream.
		let wake: () => void = () => {
			// Nothing is waiting yet.
		};

		// The sends the next result answers, by their ids: as Claude Code's user_message_uuids.
		let answering: string[] = [];

		void (async () => {
			for await (const message of call.prompt) {
				sent.push(message.message.content);

				if (message.uuid) {
					answering.push(message.uuid);
				}

				if (foldOn && message.message.content.includes(foldOn)) {
					continue;
				}

				if (!isInitSent) {
					isInitSent = true;
					queued.push(init);
				}

				if (askOn && message.message.content.includes(askOn) && call.options.canUseTool) {
					const answer = await call.options.canUseTool(
						'Bash',
						{ command: 'git push' },
						{ signal, suggestions: [] },
					);

					decisions.push(answer.behavior);
				}

				queued.push(...(work?.(message.message.content) ?? []));

				if (!holdTurns) {
					total += costUsd;
					queued.push({
						type: 'result',
						subtype:
							budgetStopOn && message.message.content.includes(budgetStopOn)
								? 'error_max_budget_usd'
								: 'success',
						result: 'ok',
						total_cost_usd: total,
						// What it holds for later turns: never a send it has not read yet.
						queued_turn_count: 0,
						...(answering.length ? { user_message_uuids: answering } : {}),
					});
					answering = [];
				}

				wake();
			}
		})();

		// Claude Code's mid-session command list, pushed into the newest session.
		pushCommands = (next) => {
			queued.push({ type: 'system', subtype: 'commands_changed', commands: next });
			wake();
		};

		const interrupt = async () => {
			interrupts++;
			queued.push({ type: 'result', subtype: 'error_during_execution', total_cost_usd: 0 });
			wake();

			return { still_queued: [] };
		};

		return {
			async *[Symbol.asyncIterator]() {
				while (!signal.aborted) {
					while (queued.length) {
						yield queued.shift();
					}

					// Stopped from inside a message's handling: no abort event comes any more.
					if (signal.aborted) {
						break;
					}

					await new Promise<void>((resolve) => {
						wake = resolve;
						signal.addEventListener('abort', () => resolve(), { once: true });
					});
				}
			},
			interrupt,
			setPermissionMode: async (mode: string) => {
				modes.push(`set ${mode}`);
			},
			// As full as the turns so far: 1000 tokens each, against a 200k window.
			getContextUsage: async () => ({ totalTokens: 1000 * sent.length, rawMaxTokens: 200_000 }),
			supportedCommands: async () => listed,
			supportedModels: async () => {
				if (modelsError) {
					throw modelsError;
				}

				return supportedModels;
			},
			reloadSkills: async () => {
				reloads.push('skills');

				if (controlError) {
					throw controlError;
				}

				listed = reloadedCommands ?? listed;

				return { skills: listed.slice(0, 1) };
			},
			reloadPlugins: async (options?: { holdOnCacheImpact?: boolean }) => {
				reloads.push(options?.holdOnCacheImpact ? 'plugins:hold' : 'plugins');

				if (controlError) {
					throw controlError;
				}

				const isHeld = Boolean(options?.holdOnCacheImpact && holdReload);

				listed = isHeld ? listed : (reloadedCommands ?? listed);

				return {
					commands: listed,
					agents: [],
					plugins: [{ name: 'p', path: '/p' }],
					mcpServers: [],
					error_count: 0,
					...(isHeld ? { held: true } : {}),
				};
			},
			setModel: async (model?: string) => {
				models.push(model ?? '(default)');

				if (controlError) {
					throw controlError;
				}
			},
		};
	}) as never;

	return {
		runQuery,
		reloads,
		models,
		modes,
		pushCommands: (next: unknown[]) => pushCommands(next),
		started,
		prompts,
		sent,
		forks,
		forkPrompts,
		decisions,
		interrupts: () => interrupts,
	};
};
