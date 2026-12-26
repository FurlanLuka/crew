import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { SubagentItemContent } from '../shared/protocol.js';
import type { RawMessage } from './events.js';
import {
	buildSessionAskPrompt,
	classifySessionAsk,
	createForkSteps,
	createForkToolHook,
	decideForkTool,
	runSessionAskFork,
	SECRET_EXCLUDING_GLOB,
} from './session-ask-fork.js';
import { memoryDirFor, withMemoryDir } from './peer-paths.js';
import { SEARCH_TOOL } from './peer-search.js';
import type { QueryLaunch } from './worker.js';

const roots = { cwd: '/w/checkout', dirs: [] };
const text = (value: string): RawMessage => ({
	type: 'assistant',
	message: { content: [{ type: 'text', text: value }] },
});
const toolUse = (name: string, input: Record<string, unknown>): RawMessage => ({
	type: 'assistant',
	message: { content: [{ type: 'tool_use', id: 't', name, input }] },
});
const success: RawMessage = { type: 'result', subtype: 'success', result: '' };

describe('decideForkTool', () => {
	it('Read inside its folders → allowed', () =>
		expect(decideForkTool('Read', { file_path: '/w/checkout/src/retry.ts' }, roots)).toEqual({
			kind: 'allow',
		}));

	it('Read of a secret, or outside its folders → denied', () => {
		expect(decideForkTool('Read', { file_path: '/w/checkout/.env.local' }, roots).kind).toBe(
			'deny',
		);
		expect(decideForkTool('Read', { file_path: '/w/store-front/a.ts' }, roots).kind).toBe('deny');
		expect(decideForkTool('Read', {}, roots).kind).toBe('deny');
	});

	it('anything that runs or changes, and every other MCP tool → denied with how to ask for work', () => {
		for (const name of ['Bash', 'Edit', 'Write', 'Task', 'WebFetch', 'mcp__voiceos__ask_session']) {
			expect(decideForkTool(name, {}, roots)).toEqual({
				kind: 'deny',
				reason:
					'Only reading runs here: Read for a file, search_files to search or list. If answering needs more, reply NEEDS_WORK: and what would have to run.',
			});
		}
	});

	it("search_files, the server's own search → allowed inside its folders, denied outside or on a secret", () => {
		expect(decideForkTool(SEARCH_TOOL, { pattern: 'retry' }, roots)).toEqual({ kind: 'allow' });
		expect(decideForkTool(SEARCH_TOOL, { pattern: 'x', path: '/w/checkout/src' }, roots)).toEqual({
			kind: 'allow',
		});
		expect(decideForkTool(SEARCH_TOOL, { pattern: 'x', path: '/w/store-front' }, roots).kind).toBe(
			'deny',
		);
		expect(
			decideForkTool(SEARCH_TOOL, { pattern: 'x', path: '/w/checkout/.aws' }, roots).kind,
		).toBe('deny');
	});

	it('its own memory folder is readable; the transcripts beside it are not', () => {
		const withMemory = withMemoryDir(roots);
		const memory = memoryDirFor('/w/checkout');

		expect(decideForkTool('Read', { file_path: join(memory, 'notes.md') }, withMemory).kind).toBe(
			'allow',
		);
		expect(
			decideForkTool('Read', { file_path: join(memory, '..', 'abc.jsonl') }, withMemory).kind,
		).toBe('deny');
	});

	it('Grep over everything → allowed with secret files left out', () =>
		expect(decideForkTool('Grep', { pattern: 'STRIPE' }, roots)).toEqual({
			kind: 'allow',
			updatedInput: {
				pattern: 'STRIPE',
				glob: SECRET_EXCLUDING_GLOB,
			},
		}));

	it('Grep aimed at a secret file, by path or glob → denied', () => {
		expect(decideForkTool('Grep', { pattern: 'x', path: '/w/checkout/.env' }, roots).kind).toBe(
			'deny',
		);
		expect(decideForkTool('Grep', { pattern: 'x', glob: '.env*' }, roots).kind).toBe('deny');
	});

	it('a glob of its own → denied with how to narrow instead: even *.json reaches client_secret.json', () => {
		for (const glob of ['.*', '**', '*.local', '*.ts', '*.json', 'src/**/*.ts']) {
			expect(decideForkTool('Grep', { pattern: 'x', glob }, roots)).toEqual({
				kind: 'deny',
				reason:
					'Grep here takes no glob: narrow the search with path (secret files are always left out).',
			});
		}
	});

	it('narrowed by path → allowed, still leaving the secret files out', () =>
		expect(decideForkTool('Grep', { pattern: 'x', path: '/w/checkout/src' }, roots)).toEqual({
			kind: 'allow',
			updatedInput: { pattern: 'x', path: '/w/checkout/src', glob: SECRET_EXCLUDING_GLOB },
		}));

	it('the exclusion covers every kind of file isSecretPath calls a secret', () => {
		for (const name of [
			'.env.local',
			'api.pem',
			'id_dsa',
			'.npmrc',
			'.netrc',
			'.pgpass',
			'x.pfx',
			'x.kdbx',
		]) {
			const listed = SECRET_EXCLUDING_GLOB.slice(2, -1).split(',');

			expect(listed.some((glob) => new Bun.Glob(glob).match(name))).toBe(true);
		}
	});

	it('Glob listing secrets → denied; any other pattern → allowed', () => {
		expect(decideForkTool('Glob', { pattern: '**/.env' }, roots).kind).toBe('deny');
		expect(decideForkTool('Glob', { pattern: 'src/**/*.ts' }, roots)).toEqual({ kind: 'allow' });
	});

	it('the hook answers in the SDK shape', async () => {
		const hook = createForkToolHook(roots);
		const signal = new AbortController().signal;

		expect(
			await hook(
				{ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} } as never,
				't',
				{ signal },
			),
		).toMatchObject({
			hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
		});
	});
});

describe('classifySessionAsk', () => {
	it('read a file, then answered → the answer and what it read', () =>
		expect(
			classifySessionAsk([
				toolUse('Read', { file_path: '/w/checkout/src/retry.ts' }),
				text('Five tries, from 200 ms to 3.2 s.'),
				success,
			]),
		).toEqual({
			status: 'answered',
			answer: 'Five tries, from 200 ms to 3.2 s.',
			files: [],
			read: ['/w/checkout/src/retry.ts'],
		}));

	it('a secret it reached for (refused) → not listed as read', () =>
		expect(
			classifySessionAsk([
				toolUse('Read', { file_path: '/w/checkout/.env' }),
				toolUse('Read', { file_path: '/w/checkout/retry.ts' }),
				text('Five.'),
				success,
			]).read,
		).toEqual(['/w/checkout/retry.ts']));

	it('a FILES list → the answer without it, the paths handed over once each', () =>
		expect(
			classifySessionAsk([
				text('The schema is in db.\nFILES:\n- db/schema.sql\n- db/schema.sql\ndb/seed.sql'),
				success,
			]),
		).toMatchObject({ answer: 'The schema is in db.', files: ['db/schema.sql', 'db/seed.sql'] }));

	it('NEEDS_WORK anywhere → what would have to run', () =>
		expect(
			classifySessionAsk([
				text(
					'I cannot check that from here. NEEDS_WORK: run bun test payments against staging\nthanks',
				),
				success,
			]),
		).toEqual({
			status: 'needs_work',
			answer: 'run bun test payments against staging',
			files: [],
			read: [],
		}));

	it('a checkpoint the copy finished first → left out', () =>
		expect(
			classifySessionAsk([text('<spoken>Tests run.</spoken>'), text('It is five.'), success])
				.answer,
		).toBe('It is five.'));

	it('the answer and its FILES list in separate messages → both kept', () =>
		expect(
			classifySessionAsk([text('The schema changed.'), text('FILES:\n- db/schema.sql'), success]),
		).toMatchObject({
			status: 'answered',
			answer: 'The schema changed.',
			files: ['db/schema.sql'],
		}));

	it('no text, an error, or out of turns → failed with why', () => {
		expect(classifySessionAsk([success]).answer).toBe('no answer');
		expect(
			classifySessionAsk([{ type: 'result', subtype: 'error_during_execution', is_error: true }]),
		).toMatchObject({ status: 'failed', answer: 'error_during_execution' });
		expect(
			classifySessionAsk([{ type: 'result', subtype: 'error_max_turns', is_error: true }]).answer,
		).toBe('ran out of turns');
	});
});

describe('the prompt', () => {
	it('says who asks, what the copy may do, the secret rule and the reply shape', () =>
		expect(buildSessionAskPrompt('store-front/main', 'Which retry limit?', '/w/checkout')).toBe(
			[
				'Another session, store-front/main, asks you this while you work on something else. It is not a new task and not the developer. The question is about your own work and your own files unless it says otherwise.',
				'Answer from this conversation first. If you need to look something up, use Read for a file and search_files to search or list your own folders (the folder you work in is /w/checkout; your memory folder is readable too); Bash and every other tool are refused here, and nothing you do here changes your work.',
				'Never repeat a secret value (a key, token or password): name the variable or the file instead.',
				'Reply with the answer only, written for another Claude: plain and complete, a few sentences or a short list. If answering would need running something (tests, a command, a server, a database), reply NEEDS_WORK: and one line saying exactly what would have to run. To hand over files, end with a line FILES: and then one path per line, inside your folders.',
				'',
				'Which retry limit?',
			].join('\n'),
		));
});

describe('runSessionAskFork', () => {
	const launch: QueryLaunch = { cwd: '/w/checkout', dirs: [], env: {}, orientation: '' };

	it('no conversation yet → failed without forking', async () => {
		let forked = false;
		const runQuery = (() => {
			forked = true;
		}) as never;

		expect(
			await runSessionAskFork({ launch, sessionId: null, fromLabel: 'a', question: 'q', runQuery }),
		).toEqual({ status: 'failed', answer: 'it has no conversation yet', files: [], read: [] });
		expect(forked).toBe(false);
	});

	it('forks the session read-only and answers; never saved, a few turns at most', async () => {
		const calls: { options: Record<string, unknown> }[] = [];
		const runQuery = ((call: { options: Record<string, unknown> }) => {
			calls.push(call);

			return (async function* () {
				yield text('Five.');
				yield success;
			})();
		}) as never;

		expect(
			await runSessionAskFork({ launch, sessionId: 's1', fromLabel: 'a', question: 'q', runQuery }),
		).toMatchObject({ status: 'answered', answer: 'Five.' });
		expect(calls[0]?.options).toMatchObject({
			resume: 's1',
			forkSession: true,
			persistSession: false,
			maxTurns: 8,
			cwd: '/w/checkout',
		});
	});

	it("the copy's hook, as the SDK calls it: a broad search loses the secret files, an ask is refused", async () => {
		const calls: {
			options: { hooks: { PreToolUse: { hooks: ((...args: unknown[]) => Promise<unknown>)[] }[] } };
		}[] = [];
		const runQuery = ((call: (typeof calls)[number]) => {
			calls.push(call);

			return (async function* () {
				yield success;
			})();
		}) as never;
		const signal = new AbortController().signal;

		await runSessionAskFork({ launch, sessionId: 's1', fromLabel: 'a', question: 'q', runQuery });

		const hook = calls[0]?.options.hooks.PreToolUse[0]?.hooks[0];
		const call = (tool_name: string, tool_input: Record<string, unknown>) =>
			hook?.({ hook_event_name: 'PreToolUse', tool_name, tool_input }, 't', { signal });

		expect(await call('Grep', { pattern: 'KEY' })).toEqual({
			hookSpecificOutput: {
				hookEventName: 'PreToolUse',
				permissionDecision: 'allow',
				updatedInput: { pattern: 'KEY', glob: SECRET_EXCLUDING_GLOB },
			},
		});
		expect(await call('mcp__voiceos__ask_session', {})).toMatchObject({
			hookSpecificOutput: { permissionDecision: 'deny' },
		});
		// Its own memory folder reads; the transcripts beside it and other worktrees do not.
		const memory = memoryDirFor('/w/checkout');
		const decisionOf = async (tool: string, input: Record<string, unknown>) =>
			((await call(tool, input)) as { hookSpecificOutput: { permissionDecision: string } })
				.hookSpecificOutput.permissionDecision;

		expect(await decisionOf('Read', { file_path: join(memory, 'notes.md') })).toBe('allow');
		expect(await decisionOf('Read', { file_path: join(memory, '..', 'abc.jsonl') })).toBe('deny');
		expect(await decisionOf(SEARCH_TOOL, { pattern: 'x', path: '/w/store-front' })).toBe('deny');
		expect(await decisionOf(SEARCH_TOOL, { pattern: 'x', path: memory })).toBe('allow');
	});

	it('a copy that never answers → failed when its time is up', async () => {
		const runQuery = (({ options }: { options: { abortController: AbortController } }) =>
			(async function* () {
				await new Promise((resolve) =>
					options.abortController.signal.addEventListener('abort', resolve),
				);
				throw new Error('aborted');
			})()) as never;

		expect(
			await runSessionAskFork({
				launch,
				sessionId: 's1',
				fromLabel: 'a',
				question: 'q',
				runQuery,
				timeoutMs: 20,
			}),
		).toEqual({ status: 'failed', answer: 'it took too long', files: [], read: [] });
	});
});

describe('createForkSteps', () => {
	const assistant = (...content: Record<string, unknown>[]): RawMessage =>
		({ type: 'assistant', message: { content } }) as RawMessage;
	const results = (...content: Record<string, unknown>[]): RawMessage =>
		({ type: 'user', message: { content } }) as RawMessage;

	const stepsOf = (messages: RawMessage[]): SubagentItemContent[] => {
		const items: SubagentItemContent[] = [];
		const see = createForkSteps('/w/checkout', (item) => items.push(item));

		for (const message of messages) {
			see(message);
		}

		return items;
	};

	it('text before a call is a step; the text it ends on is the reply, never a step', () => {
		expect(
			stepsOf([
				assistant(
					{ type: 'text', text: 'Let me look.' },
					{
						type: 'tool_use',
						id: 't1',
						name: 'Read',
						input: { file_path: '/w/checkout/src/retry.ts' },
					},
				),
				results({ type: 'tool_result', tool_use_id: 't1', content: 'MAX = 5' }),
				assistant({ type: 'text', text: 'Five.' }),
			]),
		).toEqual([
			{ kind: 'text', text: 'Let me look.' },
			{ kind: 'tool', name: 'Read', summary: expect.stringContaining('retry.ts') },
		]);
	});

	it('a result shows only when it failed: what a file held never leaves the machine', () => {
		const steps = stepsOf([
			assistant({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }),
			results({ type: 'tool_result', tool_use_id: 't1', content: 'refused', is_error: true }),
			assistant({
				type: 'tool_use',
				id: 't2',
				name: 'Read',
				input: { file_path: '/w/checkout/a.ts' },
			}),
			results({ type: 'tool_result', tool_use_id: 't2', content: 'const secretish = 1' }),
		]);

		expect(steps.map((step) => step.kind)).toEqual(['tool', 'tool_result', 'tool']);
		expect(JSON.stringify(steps)).not.toContain('secretish');
	});

	it('a call on a secret path, and its refusal naming it, are left out; so is a search inside one', () =>
		expect(
			stepsOf([
				assistant({
					type: 'tool_use',
					id: 't1',
					name: 'Read',
					input: { file_path: '/w/checkout/.env' },
				}),
				results({
					type: 'tool_result',
					tool_use_id: 't1',
					content: '/w/checkout/.env is a secret: it is never read here.',
					is_error: true,
				}),
				assistant({
					type: 'tool_use',
					id: 't2',
					name: 'Grep',
					input: { pattern: 'KEY', path: '/w/checkout/.env.production' },
				}),
			]),
		).toEqual([]));

	it('a glob or a search filter that names a secret → left out too, as the hook refuses them', () =>
		expect(
			stepsOf([
				assistant({ type: 'tool_use', id: 't1', name: 'Glob', input: { pattern: '**/.env*' } }),
				assistant({
					type: 'tool_use',
					id: 't2',
					name: 'Grep',
					input: { pattern: 'KEY', glob: '*.pem' },
				}),
			]),
		).toEqual([]));

	it('a call on a secret path is left out; a sub-agent of the copy is not its step', () => {
		expect(
			stepsOf([
				assistant({
					type: 'tool_use',
					id: 't1',
					name: 'Read',
					input: { file_path: '/w/checkout/.env' },
				}),
				{
					type: 'assistant',
					parent_tool_use_id: 'x',
					message: {
						content: [{ type: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'a' } }],
					},
				} as RawMessage,
			]),
		).toEqual([]);
	});

	it("the session's own spoken tag is left out of a step", () =>
		expect(
			stepsOf([
				assistant(
					{ type: 'text', text: '<spoken>Checking.</spoken>\nChecking the file.' },
					{ type: 'tool_use', id: 't1', name: 'Glob', input: { pattern: 'src/*.ts' } },
				),
			])[0],
		).toEqual({ kind: 'text', text: 'Checking the file.' }));
});

describe('runSessionAskFork steps', () => {
	const launch: QueryLaunch = { cwd: '/w/checkout', dirs: [], env: {}, orientation: '' };

	it('each step reported as it happens, before the answer', async () => {
		const items: SubagentItemContent[] = [];
		const runQuery = (() =>
			(async function* () {
				yield {
					type: 'assistant',
					message: {
						content: [
							{ type: 'text', text: 'Looking.' },
							{ type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'MAX' } },
						],
					},
				};
				yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Five.' }] } };
				yield { type: 'result', subtype: 'success' };
			})()) as never;
		const outcome = await runSessionAskFork({
			launch,
			sessionId: 's1',
			fromLabel: 'a',
			question: 'q',
			onItem: (item) => items.push(item),
			runQuery,
		});

		expect(items.map((item) => item.kind)).toEqual(['text', 'tool']);
		expect(outcome).toMatchObject({ status: 'answered' });
	});

	it('a step that cannot be shown never costs the answer', async () => {
		const runQuery = (() =>
			(async function* () {
				yield {
					type: 'assistant',
					message: {
						content: [
							{ type: 'text', text: 'Looking.' },
							{ type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'MAX' } },
						],
					},
				};
				yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Five.' }] } };
				yield { type: 'result', subtype: 'success' };
			})()) as never;

		expect(
			await runSessionAskFork({
				launch,
				sessionId: 's1',
				fromLabel: 'a',
				question: 'q',
				onItem: () => {
					throw new Error('page gone');
				},
				runQuery,
			}),
		).toMatchObject({ status: 'answered' });
	});
});
