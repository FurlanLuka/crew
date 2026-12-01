import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Observation } from '../shared/protocol.js';
import { memoryDirFor } from './peer-paths.js';
import { isPeerToolName, PEER_ALLOWED_TOOLS, SessionAskBridge } from './session-ask-tools.js';

const made: string[] = [];

afterEach(() => {
	for (const dir of made.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

interface CrewCall {
	args: string[];
}

const setup = (deadlineMs?: number, crewStdout = '') => {
	const home = mkdtempSync(join(tmpdir(), 'peer-tools-'));
	const cwd = join(home, 'checkout');
	const emitted: Observation[] = [];

	made.push(home);
	mkdirSync(cwd);
	writeFileSync(join(cwd, 'schema.sql'), 'create table orders();');
	writeFileSync(join(cwd, '.env'), 'SECRET=1');

	const bridge = new SessionAskBridge({
		emit: (observation) => emitted.push(observation),
		attachmentsDir: join(home, 'attachments'),
		mediaDir: join(home, 'media'),
		...(deadlineMs ? { deadlineMs } : {}),
	});

	const crewCalls: CrewCall[] = [];

	const runCrew = async (args: string[]) => {
		crewCalls.push({ args });

		return { code: 0, stdout: crewStdout, stderr: '' };
	};

	// The real in-process server, called the way Claude Code calls it. isTask: a task's session,
	// store-front/main#3, with its own tools.
	const connect = async (isTask = false) => {
		const ref = isTask ? 'store-front/main#3' : 'store-front/main';
		const server = bridge.serverFor(ref, { cwd, dirs: [] }, isTask ? { ref, runCrew } : undefined);
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'test', version: '1' });

		await server.instance.connect(serverSide);
		await client.connect(clientSide);

		return client;
	};

	return { home, bridge, emitted, connect, crewCalls };
};

const textOf = (result: unknown): string =>
	((result as { content: { text: string }[] }).content[0]?.text ?? '') as string;

describe('the session tools', () => {
	it('every session: ask, secret, open_task, search; a task also its own three; all allowed without asking', async () => {
		const { connect } = setup();
		const names = async (isTask: boolean) =>
			(await (await connect(isTask)).listTools()).tools.map((tool) => `mcp__voiceos__${tool.name}`);

		expect(await names(false)).toEqual([
			'mcp__voiceos__ask_session',
			'mcp__voiceos__request_secret',
			'mcp__voiceos__open_task',
			'mcp__voiceos__search_files',
		]);
		expect((await names(true)).sort()).toEqual([...PEER_ALLOWED_TOOLS].sort());
	});

	it('open_task → reported to the main with its title, body and workstream', async () => {
		const { bridge, emitted, connect } = setup();
		const client = await connect();
		const call = client.callTool({
			name: 'open_task',
			arguments: { title: 'Check the logs', body: 'Since the deploy.', workstream: 'checkout' },
		});

		await Bun.sleep(5);
		const [requested] = emitted;

		expect(requested).toMatchObject({
			type: 'session_ask_requested',
			kind: 'task',
			session: 'checkout',
			text: 'Check the logs',
			body: 'Since the deploy.',
		});
		bridge.answer(requested?.type === 'session_ask_requested' ? requested.id : '', {
			text: 'Opened task checkout-api/main#4.',
			files: [],
		});
		expect(textOf(await call)).toBe('Opened task checkout-api/main#4.');
	});

	it('ask_main → an ask of its own main session', async () => {
		const { bridge, emitted, connect } = setup();
		const client = await connect(true);
		const call = client.callTool({ name: 'ask_main', arguments: { question: 'Which port?' } });

		await Bun.sleep(5);
		expect(emitted[0]).toMatchObject({
			kind: 'ask',
			session: '',
			toMain: true,
			ref: 'store-front/main#3',
		});
		bridge.answer(emitted[0]?.type === 'session_ask_requested' ? emitted[0].id : '', {
			text: '4100.',
			files: [],
		});
		expect(textOf(await call)).toBe('4100.');
	});

	it('set_status → crew task set here, nothing reported to the main', async () => {
		const { emitted, connect, crewCalls } = setup();
		const client = await connect(true);
		const result = await client.callTool({
			name: 'set_status',
			arguments: { status: 'waiting', summary: 'CI runs', facts: [{ label: 'PR', value: '#412' }] },
		});

		expect(textOf(result)).toBe('Saved.');
		expect(crewCalls[0]?.args).toEqual([
			'task',
			'set',
			'store-front/main#3',
			'--status=waiting',
			'--summary=CI runs',
			'--fact=PR=#412',
		]);
		expect(emitted).toEqual([]);
	});

	it("hand_over → crew task hand's text goes to the main as task_handed", async () => {
		const { emitted, connect, crewCalls } = setup(
			undefined,
			'Task store-front/main#3 hands its work over: x\n',
		);
		const client = await connect(true);
		const result = await client.callTool({ name: 'hand_over', arguments: {} });

		expect(crewCalls[0]?.args).toEqual(['task', 'hand', 'store-front/main#3']);
		expect(emitted).toEqual([
			{
				type: 'task_handed',
				ref: 'store-front/main#3',
				text: 'Task store-front/main#3 hands its work over: x\n',
			},
		]);
		expect(textOf(result)).toContain('Handed over');
	});

	it('search_files searches its own folders and never shows a secret', async () => {
		const client = await setup().connect();
		const result = await client.callTool({
			name: 'search_files',
			arguments: { pattern: 'orders' },
		});

		expect(textOf(result)).toBe('schema.sql:1: create table orders();');
		const listed = await client.callTool({ name: 'search_files', arguments: { name: '*' } });

		expect(textOf(listed)).toBe('schema.sql');
	});

	it("search_files reaches the session's memory folder, never the transcripts beside it", async () => {
		const { home, connect } = setup();
		const previous = process.env.CLAUDE_CONFIG_DIR;
		process.env.CLAUDE_CONFIG_DIR = join(home, '.claude');

		try {
			const memory = memoryDirFor(join(home, 'checkout'));
			mkdirSync(memory, { recursive: true });
			writeFileSync(join(memory, 'notes.md'), 'rows kept in phone_speak\n');
			writeFileSync(join(memory, '..', 'abc.jsonl'), 'rows pasted here\n');
			const client = await connect();
			const found = await client.callTool({
				name: 'search_files',
				arguments: { pattern: 'rows', path: memory },
			});
			const beside = await client.callTool({
				name: 'search_files',
				arguments: { pattern: 'rows', path: join(memory, '..') },
			});

			expect(textOf(found)).toMatch(/memory\/notes\.md:1: rows kept in phone_speak$/);
			expect(textOf(beside)).toBe(`${join(memory, '..')} is outside your folders.`);
		} finally {
			if (previous === undefined) {
				delete process.env.CLAUDE_CONFIG_DIR;
			} else {
				process.env.CLAUDE_CONFIG_DIR = previous;
			}
		}
	});

	it('a search is an ordinary tool row, not a peer card', () => {
		expect(isPeerToolName('mcp__voiceos__search_files')).toBe(false);
		expect(isPeerToolName('mcp__voiceos__ask_session')).toBe(true);
	});

	it('ask_session → reported to the main, and returns the answer it sends back', async () => {
		const { bridge, emitted, connect } = setup();
		const client = await connect();
		const call = client.callTool({
			name: 'ask_session',
			arguments: { session: 'checkout', question: 'Which retry limit?' },
		});

		await Bun.sleep(5);
		const [requested] = emitted;

		expect(requested).toMatchObject({
			type: 'session_ask_requested',
			ref: 'store-front/main',
			kind: 'ask',
			session: 'checkout',
			text: 'Which retry limit?',
			files: [],
		});
		expect(
			bridge.answer(requested?.type === 'session_ask_requested' ? requested.id : '', {
				text: 'Five tries.',
				files: [],
			}),
		).toBe(true);
		expect(textOf(await call)).toBe('Five tries.');
	});

	it('no answer in time → a sentence, and a later answer finds nothing waiting', async () => {
		const { bridge, emitted, connect } = setup(20);
		const client = await connect();
		const result = await client.callTool({
			name: 'ask_session',
			arguments: { session: 'checkout', question: 'q' },
		});
		const id = emitted[0]?.type === 'session_ask_requested' ? emitted[0].id : '';

		expect(textOf(result)).toBe(
			'No answer from checkout within 3 minutes. Go on without it, or tell the developer.',
		);
		expect(bridge.answer(id, { text: 'late', files: [] })).toBe(false);
	});

	it('the session stops → its waiting calls end at once', async () => {
		const { bridge, connect } = setup();
		const client = await connect();
		const call = client.callTool({
			name: 'ask_session',
			arguments: { session: 'c', question: 'q' },
		});

		await Bun.sleep(5);
		expect(bridge.settleRef('store-front/main', 'The session ended.')).toBe(1);
		expect(textOf(await call)).toBe('The session ended.');
		expect(bridge.countPending()).toBe(0);
	});
});
