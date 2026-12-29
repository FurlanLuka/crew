import type {
	HookCallbackMatcher,
	HookEvent,
	McpSdkServerConfigWithInstance,
} from '@anthropic-ai/claude-agent-sdk';
import { baseRef, isChatRef, isTaskRef } from '../shared/machine-ref.js';
import {
	query as sdkQuery,
	type ModelInfo,
	type Query,
	type SDKUserMessage,
	type SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import type { Observation, SdkMode, SessionCommand, SessionModel } from '../shared/protocol.js';
import { randomUUID } from 'node:crypto';
import { createLogger } from '../log.js';
import { readGuardedCommand } from '../state/commands.js';
import { createMapContext, mapMessage, readDenial, type RawMessage } from './events.js';
import { createMediaHooks } from './media.js';
import type { PermissionBridge } from './permissions.js';
import { buildBriefing } from './voice-context.js';
import { PEER_ALLOWED_TOOLS, PEER_SERVER_NAME } from './session-ask-tools.js';

const log = createLogger('worker');

const STRIPPED_ENV = [
	'ANTHROPIC_API_KEY',
	'ANTHROPIC_AUTH_TOKEN',
	'VOICEOS_ANTHROPIC_API_KEY',
	'SONIOX_API_KEY',
];

export interface BuildWorkerEnvParams {
	base: Record<string, string | undefined>;
	ref: string;
	home: string;
	shouldKeepApiKey: boolean;
}

export const buildWorkerEnv = ({
	base,
	ref,
	home,
	shouldKeepApiKey,
}: BuildWorkerEnvParams): Record<string, string | undefined> => {
	// The SDK offers its Artifact tools to a non-interactive session only with CLAUDE_CODE_ARTIFACT
	// set (the enableArtifact setting alone does not): sessions make docs the developer opens from
	// the page. A developer's own value, 0 included, stands.
	const env: Record<string, string | undefined> = {
		CLAUDE_CODE_ARTIFACT: '1',
		...base,
		HOME: home,
		// crew prints its page's links without the sign-in token here: the developer is signed in, and a
		// token printed would stay in the conversation (crew/internal/voice).
		CREW_IN_CHAT: '1',
		// A plain session is not a worktree: crew commands there must not think they are in one. A
		// task's crew commands are its workstream's, and CREW_TASK says which task.
		...(isChatRef(ref) ? {} : { CREW_REF: baseRef(ref) }),
		...(isTaskRef(ref) ? { CREW_TASK: ref } : {}),
	};

	// Workers bill the Claude subscription; an API key in env would switch to per-token billing.
	for (const key of STRIPPED_ENV) {
		// Only tests opt back in to the API key.
		if (shouldKeepApiKey && key === 'ANTHROPIC_API_KEY') {
			continue;
		}

		// Removed, not set to undefined: a child given the key at all could pick it up.
		delete env[key];
	}

	return env;
};

class InputChannel implements AsyncIterable<SDKUserMessage> {
	private buffer: SDKUserMessage[] = [];
	private waiting: ((value: IteratorResult<SDKUserMessage>) => void) | null = null;
	private isClosed = false;

	push(text: string, uuid: SDKUserMessage['uuid'] & string): void {
		// Its own id: the turn that answers it names it, so a task knows which sends are answered.
		const message: SDKUserMessage = {
			type: 'user',
			message: { role: 'user', content: text },
			parent_tool_use_id: null,
			uuid,
		};

		if (this.waiting) {
			const resolve = this.waiting;

			this.waiting = null;
			resolve({ value: message, done: false });

			return;
		}

		this.buffer.push(message);
	}

	close(): void {
		this.isClosed = true;
		this.waiting?.({ value: undefined, done: true });
		this.waiting = null;
	}

	[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
		return {
			next: () => {
				const next = this.buffer.shift();

				if (next) {
					return Promise.resolve({ value: next, done: false });
				}

				if (this.isClosed) {
					return Promise.resolve({ value: undefined, done: true });
				}

				return new Promise((resolve) => {
					this.waiting = resolve;
				});
			},
		};
	}
}

export interface QueryLaunch {
	cwd: string;
	dirs: string[];
	env: Record<string, string | undefined>;
	orientation: string;
	model?: string;
	claudeBin?: string;
	// The tools for reaching other sessions: a fresh server per query. Forks get them too, so the session
	// and its forks share one cached prefix; their hooks decide every call (none for an aside, reading
	// for an ask).
	peerServer?: () => McpSdkServerConfigWithInstance;
}

export const buildQueryOptions = ({
	cwd,
	dirs,
	env,
	orientation,
	model,
	claudeBin,
	peerServer,
}: QueryLaunch) => {
	// Shared by the session and its side-answer fork: the same prefix is what lets the fork hit the prompt cache.
	return {
		cwd,
		additionalDirectories: dirs,
		env,
		settingSources: ['user', 'project', 'local'] as ('user' | 'project' | 'local')[],
		systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, append: orientation },
		...(model ? { model } : {}),
		...(claudeBin ? { pathToClaudeCodeExecutable: claudeBin } : {}),
		...(peerServer ? { mcpServers: { [PEER_SERVER_NAME]: peerServer() } } : {}),
	};
};

interface WorkerBriefing {
	context: string;
	// A resumed session from before the current context gets it once, in front of its next message.
	pending: boolean;
	// Runs when that turn has ended, so a turn that never ran is not counted.
	onBriefed: () => void;
}

type InitMessage = RawMessage & {
	session_id?: string;
	model?: string;
	claude_code_version?: string;
};

export interface WorkerOptions {
	ref: string;
	cwd: string;
	dirs: string[];
	orientation: string;
	resumeId: string | null;
	// With no conversation of its own to resume: another session's to start from, copied (a task
	// started from its main session's). That one is never changed.
	forkFrom?: string;
	env: Record<string, string | undefined>;
	permissions: PermissionBridge;
	emit: (observation: Observation) => void;
	onSessionId: (sessionId: string) => void;
	// The Claude Code that runs, as its first message names it.
	onClaudeVersion?: (version: string) => void;
	briefing?: WorkerBriefing;
	onResumeFailed: () => void;
	// Every message as Claude Code sent it, for crew's changelog.
	onMessage?: (message: RawMessage) => void;
	runQuery?: typeof sdkQuery;
	model?: string;
	maxBudgetUsd?: number;
	// The session's mode at start (Auto when unset); setMode changes it for every later query too.
	permissionMode?: SdkMode;
	// Claude Code refuses Skip as root outside a sandbox: there the flag is never set. Tests set it.
	isRootOutsideSandbox?: boolean;
	claudeBin?: string;
	// Where tool screenshots are kept for the page; unset shows no images.
	mediaDir?: string;
	// The setup session (isPinned) shows no images from its folder (the home folder).
	isPinned: boolean;
	peerServer?: () => McpSdkServerConfigWithInstance;
	// A task's session: its worktree hooks and the install refusal (sessions/task-run.ts). The Crew
	// session: the prompt before anything destructive (sessions/crew-guard.ts). Never
	// part of the launch a fork copies: a fork has its own, narrower ones.
	hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
}

// Claude Code's own rule: Skip (and the flag that allows it) is refused as root unless IS_SANDBOX
// says the machine is a deliberate sandbox.
export const isRootOutsideSandbox = (
	uid: number | undefined = process.getuid?.(),
	isSandbox: string | undefined = process.env.IS_SANDBOX,
): boolean => uid === 0 && !isSandbox;

// Claude's own words when a resumed session id is not in its store (the CLI's stderr, carried in the
// SDK's exit error).
export const isMissingConversation = (message: string): boolean =>
	message.includes('No conversation found');

// A long plugin list stays a menu, not a state blob every tab replays.
const MAX_COMMANDS = 300;

// Rows can share a name: /name runs Claude Code's own when one has it, else the first. The menu
// shows that one alone.
const keepRunnable = (commands: SlashCommand[]): SlashCommand[] =>
	commands.filter((command, index) => {
		const twin = commands.findIndex((other) => other.name === command.name);
		const builtin = commands.findIndex((other) => other.name === command.name && other.builtin);

		return builtin >= 0 ? index === builtin : index === twin;
	});

const toSessionCommand = ({ name, description, argumentHint }: SlashCommand): SessionCommand => ({
	name,
	description: description.slice(0, 200),
	argumentHint: argumentHint.slice(0, 80),
});

// Claude Code lists a few dozen at most; the caps keep a strange answer out of the state and inside
// what a remote's snapshot accepts (remote/protocol.ts).
const MAX_MODELS = 50;
const MAX_MODEL_ID = 200;

const toSessionModel = ({
	value,
	resolvedModel,
	displayName,
	description,
}: ModelInfo): SessionModel => ({
	id: value,
	...(resolvedModel ? { resolved: resolvedModel } : {}),
	name: displayName.slice(0, 200),
	description: description.slice(0, 200),
});

const countOf = (count: number, singular: string): string =>
	`${count} ${count === 1 ? singular : `${singular}s`}`;

export class Worker {
	private input = new InputChannel();
	private activeQuery: Query | null = null;
	private abort = new AbortController();
	private sessionId: string | null = null;
	private isStopped = false;
	private isInitialized = false;
	private sentBeforeInit: { text: string; uuid: ReturnType<typeof randomUUID> }[] = [];
	private isBriefingPending: boolean;
	private isAwaitingBriefedTurn = false;
	private mode: SdkMode;
	private isCompacting = false;
	private canSkip: boolean;
	private forkFrom: string | null;

	constructor(private options: WorkerOptions) {
		this.forkFrom = options.forkFrom ?? null;
		this.isBriefingPending = options.briefing?.pending ?? false;
		this.canSkip = !(options.isRootOutsideSandbox ?? isRootOutsideSandbox());
		this.mode = options.permissionMode ?? 'auto';
	}

	get id(): string | null {
		return this.sessionId;
	}

	get launch(): QueryLaunch {
		const { cwd, dirs, env, orientation, model, claudeBin, peerServer } = this.options;

		return { cwd, dirs, env, orientation, model, claudeBin, ...(peerServer ? { peerServer } : {}) };
	}

	start(): void {
		if (this.mode === 'bypassPermissions' && !this.canSkip) {
			this.refuseSkip('auto');
			this.mode = 'auto';
		}

		void this.run(this.options.resumeId);
	}

	// The id its message has in the conversation.
	send(said: string, note?: string): string {
		// A /clear or /compact must reach the CLI as typed, or it is read as prose; the briefing waits.
		const isCommand = readGuardedCommand(said) !== null;
		// The note is the server context for Claude, read ahead of the developer's words.
		const message = note && !isCommand ? `${note}\n\n${said}` : said;
		const { briefing } = this.options;
		const shouldBrief = this.isBriefingPending && !isCommand;
		const text = shouldBrief && briefing ? buildBriefing(message, briefing.context) : message;

		if (shouldBrief) {
			this.isBriefingPending = false;
			this.isAwaitingBriefedTurn = true;
			log.info('briefing on the current the server context', { ref: this.options.ref });
		}

		const uuid = randomUUID();

		log.info('send', { ref: this.options.ref, chars: text.length });

		// Kept without the briefing: a replay after a failed resume goes to a fresh, briefed session.
		if (!this.isInitialized) {
			this.sentBeforeInit.push({ text: message, uuid });
		}

		this.input.push(text, uuid);
		this.options.emit({ type: 'turn_started', ref: this.options.ref });

		return uuid;
	}

	async interrupt(): Promise<void> {
		log.info('interrupt', { ref: this.options.ref });

		const receipt = await this.activeQuery
			?.interrupt()
			.catch((error: unknown) =>
				log.warn('interrupt failed', { ref: this.options.ref, error: String(error) }),
			);
		// Messages the CLI still held: this interrupt aborted nothing of theirs.
		const stillQueued = receipt && 'still_queued' in receipt ? receipt.still_queued : undefined;

		if (stillQueued?.length) {
			log.warn('interrupt left messages queued in the CLI', {
				ref: this.options.ref,
				count: stillQueued.length,
			});
		}
	}

	private refuseSkip(kept: SdkMode): void {
		log.warn('skip permissions refused', { ref: this.options.ref, reason: 'root', kept });
		this.options.emit({
			type: 'mode_refused',
			ref: this.options.ref,
			mode: 'bypassPermissions',
			kept,
			reason: 'root',
		});
	}

	async setMode(mode: SdkMode): Promise<void> {
		if (mode === 'bypassPermissions' && !this.canSkip) {
			this.refuseSkip(this.mode);

			return;
		}

		log.info('permission mode', { ref: this.options.ref, mode });
		// A query reopened later (a resume that failed, a restart) opens in it too.
		this.mode = mode;

		await this.activeQuery
			?.setPermissionMode(mode)
			.catch((error: unknown) =>
				log.warn('set mode failed', { ref: this.options.ref, error: String(error) }),
			);
	}

	// The box's /reload-plugins and /reload-skills. Plugins are held, unless forced, when applying
	// would change the tool list the conversation's cached context depends on.
	async reload(kind: 'plugins' | 'skills', force: boolean): Promise<void> {
		const { ref, emit } = this.options;
		const query = this.activeQuery;

		if (!query) {
			return;
		}

		log.info('reload', { ref, kind, force });

		try {
			if (kind === 'skills') {
				const { skills } = await query.reloadSkills();

				emit({
					type: 'session_notice',
					ref,
					text: `Skills reloaded: ${countOf(skills.length, 'skill')}.`,
				});
				await this.listCommands();

				return;
			}

			const reloaded = await query.reloadPlugins(force ? {} : { holdOnCacheImpact: true });

			if (reloaded.held) {
				emit({
					type: 'session_notice',
					ref,
					text: "Plugins not reloaded: it would change the session's tools and drop its cached context. Send /reload-plugins force to reload anyway.",
				});

				return;
			}

			this.emitCommands(reloaded.commands);
			emit({
				type: 'session_notice',
				ref,
				text: `Plugins reloaded: ${countOf(reloaded.plugins.length, 'plugin')}, ${countOf(reloaded.commands.length, 'command')}, ${countOf(reloaded.agents.length, 'agent')}${reloaded.error_count > 0 ? `, ${countOf(reloaded.error_count, 'error')}` : ''}.`,
			});
		} catch (error) {
			log.warn('reload failed', { ref, kind, error: String(error) });
			emit({ type: 'session_notice', ref, text: `Could not reload ${kind}: ${String(error)}` });
		}
	}

	// The box's /model: the next turn runs on it.
	async setModel(model: string): Promise<void> {
		const { ref, emit } = this.options;

		log.info('model', { ref, model });

		const query = this.activeQuery;

		if (!query) {
			return;
		}

		try {
			// The list's "default" row is Claude Code's own default, which the SDK names undefined.
			await query.setModel(model === 'default' ? undefined : model);
			emit({ type: 'session_notice', ref, text: `Model: ${model}.` });
			emit({ type: 'session_model', ref, model });
		} catch (error) {
			log.warn('set model failed', { ref, model, error: String(error) });
			emit({ type: 'session_notice', ref, text: `Could not switch to ${model}: ${String(error)}` });
		}
	}

	// What leaves the context a different size: a turn, a clear, a compaction that ran. "Not
	// compacting" also follows every ordinary request (status null), so only the end of one counts.
	private changesContext(observation: Observation): boolean {
		if (observation.type === 'compacting') {
			const hasEnded = this.isCompacting && !observation.isCompacting;

			this.isCompacting = observation.isCompacting;

			return hasEnded;
		}

		return observation.type === 'turn_ended' || observation.type === 'conversation_reset';
	}

	// How full the context is, for the box's meter. 'summary' answers from the last response's usage:
	// no token-count calls on every turn. withModel: a resumed session's first reading, before any
	// words — its init (and the model it names) comes only with them, so the chip would stay empty.
	private async readContext({ withModel = false } = {}): Promise<void> {
		const { ref, emit } = this.options;

		try {
			const usage = await this.activeQuery?.getContextUsage({ detail: 'summary' });

			if (!usage) {
				return;
			}

			if (withModel && usage.model) {
				emit({ type: 'session_model', ref, model: usage.model });
			}

			// Read before init, a conversation the CLI has not loaded reads as empty: no reading beats a wrong one.
			if (withModel && usage.totalTokens === 0) {
				return;
			}

			const compactAt = usage.isAutoCompactEnabled ? usage.autoCompactThreshold : undefined;

			log.debug('context', { ref, used: usage.totalTokens, max: usage.rawMaxTokens, compactAt });
			emit({
				type: 'context_usage',
				ref,
				used: usage.totalTokens,
				max: usage.rawMaxTokens,
				...(compactAt === undefined ? {} : { compactAt }),
			});
		} catch (error) {
			log.warn('context not read', { ref, error: String(error) });
		}
	}

	private async listCommands(): Promise<void> {
		try {
			this.emitCommands((await this.activeQuery?.supportedCommands()) ?? []);
		} catch (error) {
			log.warn('commands not listed', { ref: this.options.ref, error: String(error) });
		}
	}

	// The model chip's menu: what Claude Code's /model offers this account and folder.
	private async listModels(): Promise<void> {
		const { ref, emit } = this.options;

		try {
			const models = (await this.activeQuery?.supportedModels()) ?? [];

			log.debug('models', { ref, count: models.length });
			emit({
				type: 'models_listed',
				ref,
				models: models
					.filter(
						(row) =>
							row.value.length <= MAX_MODEL_ID && (row.resolvedModel ?? '').length <= MAX_MODEL_ID,
					)
					.slice(0, MAX_MODELS)
					.map(toSessionModel),
			});
		} catch (error) {
			log.warn('models not listed', { ref, error: String(error) });
		}
	}

	private emitCommands(commands: SlashCommand[]): void {
		this.options.emit({
			type: 'commands_listed',
			ref: this.options.ref,
			commands: keepRunnable(commands).slice(0, MAX_COMMANDS).map(toSessionCommand),
		});
	}

	stop(): void {
		if (this.isStopped) {
			return;
		}

		this.isStopped = true;
		log.info('stop', { ref: this.options.ref });
		this.input.close();
		this.abort.abort();
	}

	private followConversation(raw: InitMessage): void {
		// /clear starts a new conversation in the same process. Its id is not new_conversation_id:
		// the CLI's next init names the transcript that resumes, so that is the one followed.
		if (raw.type !== 'system' || raw.subtype !== 'init' || !raw.session_id) {
			return;
		}

		// Every init names the model: the session's start, and a /clear's new conversation.
		if (raw.model) {
			this.options.emit({ type: 'session_model', ref: this.options.ref, model: raw.model });
		}

		if (raw.session_id !== this.sessionId) {
			log.info('conversation changed', {
				ref: this.options.ref,
				from: this.sessionId,
				to: raw.session_id,
			});
			this.sessionId = raw.session_id;
			this.options.onSessionId(raw.session_id);
		}
	}

	private async run(resumeId: string | null): Promise<void> {
		const { ref, cwd, dirs, isPinned, mediaDir, permissions, emit } = this.options;
		const mapContext = createMapContext(
			ref,
			mediaDir
				? createMediaHooks({
						session: { cwd, dirs, isPinned },
						mediaDir,
						log: (message, fields) => log.info(message, { ref, ...fields }),
					})
				: undefined,
		);
		const runQuery = this.options.runQuery ?? sdkQuery;
		const forkFrom = resumeId ? null : this.forkFrom;

		log.info('starting', { ref, cwd, resume: Boolean(resumeId), fork: Boolean(forkFrom) });

		try {
			this.activeQuery = runQuery({
				prompt: this.input,
				options: {
					...buildQueryOptions(this.launch),
					abortController: this.abort,
					permissionMode: this.mode,
					// Lets the session be switched into Skip while it runs; where Claude Code would refuse
					// to start with it (root), Skip is refused instead.
					...(this.canSkip ? { allowDangerouslySkipPermissions: true } : {}),
					canUseTool: permissions.canUseTool(ref, cwd) as never,
					includePartialMessages: true,
					// Reaching other sessions never asks the developer: the main decides each call.
					...(this.options.peerServer ? { allowedTools: PEER_ALLOWED_TOOLS } : {}),
					// A sub-agent's own text and results: its transcript on the page.
					forwardSubagentText: true,
					...(resumeId ? { resume: resumeId } : {}),
					// A copy of the other conversation under a new id: its own transcript is untouched.
					...(forkFrom ? { resume: forkFrom, forkSession: true } : {}),
					...(this.options.maxBudgetUsd ? { maxBudgetUsd: this.options.maxBudgetUsd } : {}),
					...(this.options.hooks ? { hooks: this.options.hooks } : {}),
				},
			});

			emit({ type: 'session_started', ref });
			// Asked of the CLI at once: its init message comes only with the first words, and the menu
			// is wanted before them.
			void this.listCommands();
			void this.listModels();

			// After a restart the meter and the model chip are wanted before the first words, too.
			if (resumeId) {
				void this.readContext({ withModel: true });
			}

			for await (const message of this.activeQuery) {
				const raw = message as unknown as InitMessage;

				if (
					!this.isInitialized &&
					raw.type === 'system' &&
					raw.subtype === 'init' &&
					raw.session_id
				) {
					this.isInitialized = true;

					if (raw.claude_code_version) {
						this.options.onClaudeVersion?.(raw.claude_code_version);
					}

					this.sentBeforeInit = [];
					this.sessionId = raw.session_id;
					this.options.onSessionId(raw.session_id);
					log.info('session id', { ref, sessionId: raw.session_id });
					// A resumed session is as full as it was: the meter shows it before the first turn.
					void this.readContext();
				}

				// Skills found as it works, or a plugin added: the "/" menu follows.
				if (message.type === 'system' && message.subtype === 'commands_changed') {
					this.emitCommands(message.commands);
				}

				this.followConversation(raw);

				if (raw.type === 'system' && raw.subtype === 'permission_denied') {
					// Why auto mode refused, never the command or the rejection text.
					const { toolName, isTransient, reasonType, reasonCode } = readDenial(
						raw,
						mapContext.toolSummaries,
					);
					log.info('permission denied', { ref, toolName, isTransient, reasonType, reasonCode });
				}

				this.options.onMessage?.(raw);

				for (const observation of mapMessage(raw, mapContext, cwd)) {
					if (observation.type === 'turn_ended' && this.isAwaitingBriefedTurn) {
						this.isAwaitingBriefedTurn = false;
						this.options.briefing?.onBriefed();
					}

					emit(observation);

					if (this.changesContext(observation)) {
						void this.readContext();
					}
				}
			}

			log.info('exited', { ref });

			emit({ type: 'worker_exited', ref, error: null });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);

			if (this.isStopped) {
				emit({ type: 'worker_exited', ref, error: null });

				return;
			}

			// Only Claude saying the conversation is gone starts a fresh one. A kill or crash while it
			// reopens (a restart, memory pressure) keeps the id, so the next start resumes the same
			// conversation and its history.
			if ((resumeId || forkFrom) && !this.isInitialized && isMissingConversation(message)) {
				log.warn(
					resumeId
						? 'resume failed, starting a fresh session'
						: 'fork source gone, starting a fresh session',
					{ ref, error: message },
				);

				if (resumeId) {
					this.options.onResumeFailed();
				}

				this.forkFrom = null;

				// The fresh session's prompt carries the context; no briefing on top.
				this.isBriefingPending = false;
				this.isAwaitingBriefedTurn = false;
				this.input = new InputChannel();
				this.abort = new AbortController();

				// Messages written to the dead session never reached Claude; replay them.
				for (const { text, uuid } of this.sentBeforeInit) {
					this.input.push(text, uuid);
				}

				return this.run(null);
			}

			log.error('worker crashed', { ref, error: message });

			emit({ type: 'worker_exited', ref, error: message });
		} finally {
			permissions.settleRef(ref, 'The session ended.');
		}
	}
}
