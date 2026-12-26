// The tools the server gives every session to reach another one: ask_session, request_secret and
// open_task, and to a task's session its own: set_status, ask_main and hand_over. A call the main
// decides (an ask, a secret, a new task) is reported to its reducer and waits here for the answer,
// shaped like PermissionBridge: one pending promise per call, settled once. set_status and hand_over
// run crew on this machine at once: they change only the task's own record.
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import {
	createSdkMcpServer,
	type McpSdkServerConfigWithInstance,
	tool,
} from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { createLogger } from '../log.js';
import { isSetupRef } from '../shared/machine-ref.js';
import {
	type Attachment,
	MAX_ATTACHMENTS,
	type Observation,
	type PeerRequestKind,
} from '../shared/protocol.js';
import { resolveAttachment, storeAttachment } from './attachments.js';
import { checkSharedPath, type SessionRoots, withMemoryDir } from './peer-paths.js';
import { SEARCH_TOOL, searchFiles } from './peer-search.js';
import type { CrewRunner } from '../crew/adapter.js';
import { readCrewReason } from '../crew/reason.js';
import { toCrewArgv } from '../crew/commands.js';
import { TASK_STATUSES } from '../shared/tasks.js';

const log = createLogger('session-asks');

export const PEER_SERVER_NAME = 'voiceos';
// The calls that show as their own card (the exchange with another session or workstream).
export const PEER_TOOL_NAMES = ['ask_session', 'request_secret', 'open_task', 'ask_main'] as const;
// A task's own tools: ordinary tool rows.
export const TASK_TOOL_NAMES = ['set_status', 'hand_over'] as const;
export const PEER_ALLOWED_TOOLS = [
	...[...PEER_TOOL_NAMES, ...TASK_TOOL_NAMES].map((name) => `mcp__${PEER_SERVER_NAME}__${name}`),
	SEARCH_TOOL,
];

// The exchange shows as its own card in every chat: the raw tool row would say it twice. A search
// is an ordinary tool row.
export const isPeerToolName = (name: string): boolean =>
	PEER_TOOL_NAMES.some((tool) => name === `mcp__${PEER_SERVER_NAME}__${tool}`);

// Below the server's own timeout, so the call always ends with a sentence rather than an MCP error.
export const PEER_CALL_DEADLINE_MS = 190_000;
const PEER_SERVER_TIMEOUT_MS = 200_000;

// Constant on purpose: the tool list is part of the prompt's cached prefix, shared with every fork.
const PEER_INSTRUCTIONS =
	'Tools for reaching the developer\'s other Claude Code sessions in crew, on this machine or another. ask_session: a read-only copy of a workstream\'s main session answers from what it knows and its own files; it never interrupts it. request_secret: a secret is copied file to file only after the developer allows it; never put secret values in asks. open_task: work for a workstream (yours when none is named) is a task there; it waits until the developer starts it, and its result comes back to you. Name a session or workstream as the developer does ("checkout", "store front main"); an unclear name returns the ones to pick from. Use these only when the work needs another session. search_files searches your own folders, read-only. In a task session: set_status keeps your status block current, ask_main asks your workstream\'s main session, hand_over gives it your finished work, only when the developer asks.';

// What a task's own tools need: the task as this machine knows it, and crew here.
export interface TaskToolContext {
	ref: string;
	runCrew: CrewRunner;
}

export interface PeerToolResult {
	text: string;
	files: Attachment[];
}

interface PendingCall {
	ref: string;
	resolve: (text: string) => void;
	timer: ReturnType<typeof setTimeout>;
}

export interface SessionAskBridgeOptions {
	emit: (observation: Observation) => void;
	attachmentsDir?: string;
	mediaDir?: string;
	deadlineMs?: number;
}

export interface StoreSessionFilesParams {
	paths: string[];
	roots: SessionRoots;
	attachmentsDir?: string;
	mediaDir?: string;
}

// Files one session hands another: inside its folders, never a secret, stored by content in the
// attachments store (they cross machines as attachments do). What could not go is said, path by path.
export const storeSessionFiles = ({
	paths,
	roots,
	attachmentsDir,
	mediaDir,
}: StoreSessionFilesParams): { files: Attachment[]; refused: string[] } => {
	const files: Attachment[] = [];
	const refused: string[] = paths
		.slice(MAX_ATTACHMENTS)
		.map((path) => `${path}: at most ${MAX_ATTACHMENTS} files at once`);

	for (const path of paths.slice(0, MAX_ATTACHMENTS)) {
		const checked = checkSharedPath(path, roots);

		if (!checked.ok) {
			refused.push(checked.reason);
			continue;
		}

		if (!attachmentsDir || !mediaDir) {
			refused.push(`${path}: files cannot be handed over here`);
			continue;
		}

		try {
			if (!statSync(checked.path).isFile()) {
				refused.push(`${path}: not a file`);
				continue;
			}

			const stored = storeAttachment({
				bytes: readFileSync(checked.path),
				name: basename(checked.path),
				// No type to go on: an image is told by its name.
				mediaType: '',
				dir: attachmentsDir,
				mediaDir,
			});

			if (stored.ok) {
				files.push(stored.attachment);
			} else {
				refused.push(`${path}: ${stored.reason}`);
			}
		} catch {
			refused.push(`${path}: cannot be read`);
		}
	}

	return { files, refused };
};

const toResult = (text: string) => ({ content: [{ type: 'text' as const, text }] });

type Requested = Extract<Observation, { type: 'session_ask_requested' }>;

export class SessionAskBridge {
	private pending = new Map<string, PendingCall>();

	constructor(private options: SessionAskBridgeOptions) {}

	// A fresh server each query: one MCP server connects to one transport, and a session and its
	// fork run at the same time.
	serverFor(
		ref: string,
		roots: SessionRoots,
		task?: TaskToolContext,
	): McpSdkServerConfigWithInstance {
		const request = (
			kind: PeerRequestKind,
			session: string,
			text: string,
			extra: Pick<Requested, 'toMain' | 'body'> = {},
		) => this.request({ ref, roots, kind, session, text, paths: [], ...extra });

		return createSdkMcpServer({
			name: PEER_SERVER_NAME,
			instructions: PEER_INSTRUCTIONS,
			alwaysLoad: true,
			timeout: PEER_SERVER_TIMEOUT_MS,
			tools: [
				tool(
					'ask_session',
					"Ask another of the developer's sessions a question and wait for its answer (up to 3 minutes). A read-only copy of it answers from what it knows and its own files, and may hand back files; the session itself is never interrupted. If answering needs something run, the developer is asked to allow it and the answer comes later as a message.",
					{
						session: z
							.string()
							.describe('The session, as the developer names it ("checkout", "store front main")'),
						question: z
							.string()
							.describe('What you need to know, with enough context to answer on its own'),
					},
					async ({ session, question }) => toResult(await request('ask', session, question)),
				),
				tool(
					'request_secret',
					'Ask for a copy of a secret another session has: an env variable name (STRIPE_KEY) or a file in its folders (.env, certs/api.pem). The developer must allow it; then you get a message with the path of a private temp file holding it. Copy or source that file; never print or read its contents into the conversation.',
					{
						session: z.string().describe('The session that has the secret'),
						what: z.string().describe('The env variable name or the file path in its folders'),
					},
					async ({ session, what }) => toResult(await request('secret', session, what)),
				),
				tool(
					'open_task',
					"Open a task for a workstream: yours when none is named, or another the developer names. It waits there, Not started, until the developer starts it; when it closes, its result comes back to you as a done task. Use it for work that belongs to that workstream, never to hand the developer's request away.",
					{
						title: z.string().describe('What the task is, in a few words'),
						body: z
							.string()
							.optional()
							.describe('Everything the task needs to start without asking you'),
						workstream: z
							.string()
							.optional()
							.describe('The workstream, as the developer names it; left out: your own'),
					},
					async ({ title, body, workstream }) =>
						toResult(await request('task', workstream ?? '', title, body ? { body } : {})),
				),
				...(task ? this.taskTools(ref, task, request) : []),
				// The Crew session's folder is the home folder, and this tool never asks.
				...(isSetupRef(ref)
					? []
					: [
							tool(
								'search_files',
								'Search your own folders: the lines matching a regex (with file and line), or the files whose names match a wildcard. Secret files, .git, node_modules and binaries are left out. Read-only.',
								{
									pattern: z
										.string()
										.optional()
										.describe(
											'A regex over each line; case-insensitive unless it has a capital. A repeated group or a backreference is matched as plain text, and lines over 2000 characters are skipped',
										),
									name: z
										.string()
										.optional()
										.describe('A filename wildcard ("*.jsonl"); alone, it lists the files'),
									path: z
										.string()
										.optional()
										.describe(
											'Where to start, inside your folders; the folder you work in when left out',
										),
								},
								async ({ pattern, name, path }) => {
									const params = {
										...(pattern ? { pattern } : {}),
										...(name ? { name } : {}),
										...(path ? { path } : {}),
									};

									return {
										content: [
											{
												type: 'text' as const,
												text: await searchFiles(params, withMemoryDir(roots)),
											},
										],
									};
								},
							),
						]),
			],
		});
	}

	// Only a task's session has these: its status block, its main session, and the hand-over.
	private taskTools(
		ref: string,
		task: TaskToolContext,
		request: (
			kind: PeerRequestKind,
			session: string,
			text: string,
			extra?: Pick<Requested, 'toMain' | 'body'>,
		) => Promise<string>,
	) {
		return [
			tool(
				'set_status',
				'Keep your status block current: where the task stands (working, waiting on something outside, needs_you when only the developer can unblock it, done), one sentence, and label/value lines (a PR, a branch, a check). Call it whenever any of these changes.',
				{
					status: z.enum(TASK_STATUSES).optional(),
					summary: z.string().optional().describe('One sentence: where it stands'),
					facts: z
						.array(z.object({ label: z.string(), value: z.string() }))
						.optional()
						.describe('Lines of the status block; an empty value removes that line'),
				},
				async ({ status, summary, facts }) => {
					const result = await task.runCrew(
						toCrewArgv({
							type: 'task_set',
							ref: task.ref,
							...(status ? { status } : {}),
							...(summary !== undefined ? { summary } : {}),
							...(facts?.length
								? { facts: facts.filter((fact) => fact.label.trim() && !fact.label.includes('=')) }
								: {}),
						}),
					);

					log.info('task status', { ref, ok: result.code === 0 });

					return toResult(
						result.code === 0
							? 'Saved.'
							: `Not saved: ${readCrewReason(result.stderr, result.code)}`,
					);
				},
			),
			tool(
				'ask_main',
				"Ask your workstream's main session a question and wait for its answer (up to 3 minutes): a read-only copy answers from what it knows and its checkout; the main session is never interrupted.",
				{
					question: z
						.string()
						.describe('What you need to know, with enough context to answer on its own'),
				},
				async ({ question }) => toResult(await request('ask', '', question, { toMain: true })),
			),
			tool(
				'hand_over',
				"Hand your finished work to your workstream's main session, only when the developer asks you to: your status block and your branch go to it as information, queued like any message. Set your status first. It never starts anything there; the developer decides what to merge.",
				{},
				async () => {
					const result = await task.runCrew(['task', 'hand', task.ref]);

					if (result.code !== 0) {
						return toResult(`Not handed over: ${readCrewReason(result.stderr, result.code)}`);
					}

					this.options.emit({ type: 'task_handed', ref, text: result.stdout });
					log.info('task handed over', { ref, chars: result.stdout.length });

					return toResult('Handed over: the main session has your status block and branch.');
				},
			),
		];
	}

	private async request({
		ref,
		roots,
		kind,
		session,
		text,
		paths,
		toMain,
		body,
	}: {
		ref: string;
		roots: SessionRoots;
		kind: PeerRequestKind;
		session: string;
		text: string;
		paths: string[];
		toMain?: true;
		body?: string;
	}): Promise<string> {
		const { attachmentsDir, mediaDir } = this.options;
		const stored = storeSessionFiles({
			paths,
			roots,
			...(attachmentsDir ? { attachmentsDir } : {}),
			...(mediaDir ? { mediaDir } : {}),
		});

		if (stored.refused.length > 0) {
			log.info('request refused here', { ref, kind, refused: stored.refused.length });

			return `Not sent: ${stored.refused.join('; ')}.`;
		}

		const id = randomUUID();

		log.info('requested', {
			ref,
			id,
			kind,
			to: session,
			chars: text.length,
			files: stored.files.length,
		});

		return new Promise<string>((resolve) => {
			const timer = setTimeout(() => {
				if (this.pending.delete(id)) {
					log.warn('deadline', { ref, id });
					resolve(
						`No answer from ${session || 'crew'} within 3 minutes. Go on without it, or tell the developer.`,
					);
				}
			}, this.options.deadlineMs ?? PEER_CALL_DEADLINE_MS);

			this.pending.set(id, { ref, resolve, timer });
			this.options.emit({
				type: 'session_ask_requested',
				ref,
				id,
				kind,
				session,
				text,
				files: stored.files,
				...(toMain ? { toMain } : {}),
				...(body ? { body } : {}),
			});
		});
	}

	answer(id: string, { text, files }: PeerToolResult): boolean {
		const call = this.pending.get(id);

		if (!call) {
			log.debug('answer for no waiting call', { id });

			return false;
		}

		this.pending.delete(id);
		clearTimeout(call.timer);
		call.resolve(this.withFilePaths(text, files));
		log.info('answered', { ref: call.ref, id, chars: text.length, files: files.length });

		return true;
	}

	// The session stopped: its calls end now, with a sentence nobody reads.
	settleRef(ref: string, message: string): number {
		let settled = 0;

		for (const [id, call] of this.pending) {
			if (call.ref === ref) {
				this.pending.delete(id);
				clearTimeout(call.timer);
				call.resolve(message);
				settled++;
			}
		}

		return settled;
	}

	countPending(): number {
		return this.pending.size;
	}

	private withFilePaths(text: string, files: Attachment[]): string {
		const dir = this.options.attachmentsDir;
		const paths = dir
			? files.flatMap((file) => {
					const path = resolveAttachment(dir, file.id);

					return path ? [path] : [];
				})
			: [];

		return paths.length
			? `${text}\n\nFiles (on this machine, read them with Read):\n${paths.map((path) => `- ${path}`).join('\n')}`
			: text;
	}
}
