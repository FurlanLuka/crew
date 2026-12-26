import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import type { Observation } from '../shared/protocol.js';
import { loadTranscript, restoreHistory } from './history.js';
import * as tail from './transcript-tail.js';
import { findTranscript, readBeforeCompaction } from './transcript-tail.js';

configureLog({ quiet: true });

const SESSION = '3f2b8c1e-0000-4000-8000-000000000001';
const T0 = Date.parse('2026-12-20T10:00:00.000Z');

let home = '';
let previous: string | undefined;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'crew-transcript-'));
	previous = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = home;
});

afterEach(() => {
	if (previous === undefined) {
		delete process.env.CLAUDE_CONFIG_DIR;
	} else {
		process.env.CLAUDE_CONFIG_DIR = previous;
	}

	rmSync(home, { recursive: true, force: true });
});

const uuidOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Each line follows the one before it, as Claude Code writes them; a boundary starts a new chain.
const said = (n: number, text: string, extra: object = {}) => ({
	type: 'user',
	uuid: uuidOf(n),
	parentUuid: n > 1 ? uuidOf(n - 1) : null,
	sessionId: SESSION,
	isSidechain: false,
	timestamp: new Date(T0 + n * 1000).toISOString(),
	message: { role: 'user', content: text },
	...extra,
});

// Words sent while Claude worked: on the turn as an attachment, under the id they were sent with.
const queued = (n: number, prompt: unknown, extra: object = {}) => ({
	type: 'attachment',
	uuid: uuidOf(n),
	timestamp: new Date(T0 + n * 1000).toISOString(),
	attachment: { type: 'queued_command', prompt, source_uuid: uuidOf(900 + n), ...extra },
});

const boundary = (n: number) => ({
	type: 'system',
	subtype: 'compact_boundary',
	uuid: uuidOf(n),
	parentUuid: null,
	logicalParentUuid: uuidOf(n - 1),
	sessionId: SESSION,
	timestamp: new Date(T0 + n * 1000).toISOString(),
	content: 'Conversation compacted',
});

const SUMMARY =
	'<artifact-content-authored-by-others/>\nThis session is being continued from a previous conversation';

const write = (lines: (object | string)[], folder = '-w-scratch-abc'): string => {
	const dir = join(home, 'projects', folder);
	const path = join(dir, `${SESSION}.jsonl`);

	mkdirSync(dir, { recursive: true });
	writeFileSync(
		path,
		lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n'),
	);

	return path;
};

const textsOf = (messages: { message?: { content?: unknown } }[]) =>
	messages.map((each) => each.message?.content);

const read = (path: string, extra: Partial<Parameters<typeof readBeforeCompaction>[0]> = {}) =>
	readBeforeCompaction({ path, seen: new Set(), limit: 100, ...extra });

describe('readBeforeCompaction', () => {
	const COMPACTED = [
		said(1, 'first'),
		said(2, 'second'),
		boundary(3),
		said(4, 'third'),
		{ type: 'attachment', uuid: uuidOf(5) },
		said(6, 'fourth'),
		boundary(7),
		said(8, 'after'),
	];

	it('two compactions → everything before the last one, in order; what follows is not its own', async () =>
		expect(textsOf(await read(write(COMPACTED)))).toEqual(['first', 'second', 'third', 'fourth']));

	it('any chunk size, one smaller than a line included → the same messages', async () => {
		const path = write([...COMPACTED.slice(0, 1), said(2, 'é'.repeat(300)), ...COMPACTED.slice(2)]);
		const whole = await read(path);

		expect(whole).toHaveLength(4);

		for (const chunkBytes of [1, 7, 64, 500]) {
			expect(await read(path, { chunkBytes })).toEqual(whole);
		}
	});

	it('a limit → the newest ones', async () =>
		expect(textsOf(await read(write(COMPACTED), { limit: 2 }))).toEqual(['third', 'fourth']));

	it('a message the SDK gave already → left out', async () =>
		expect(textsOf(await read(write(COMPACTED), { seen: new Set([uuidOf(6)]) }))).toEqual([
			'first',
			'second',
			'third',
		]));

	it('words sent while Claude worked → a message too, once, by the id they were sent with', async () => {
		const path = write([
			said(1, 'first'),
			queued(2, 'and on mobile'),
			queued(2, 'and on mobile'),
			queued(3, 'a note of its own', { isMeta: true }),
			boundary(4),
		]);
		const found = await read(path);

		expect(textsOf(found)).toEqual(['first', 'and on mobile', 'a note of its own']);
		expect(found[1]).toMatchObject({ type: 'user', uuid: uuidOf(902) });
		expect(found[2]?.isMeta).toBe(true);
		expect(await read(path, { seen: new Set([uuidOf(902)]) })).toHaveLength(2);
	});

	it('never compacted → nothing', async () =>
		expect(await read(write([said(1, 'first'), said(2, 'second')]))).toEqual([]));

	it('a last line still being written → skipped', async () =>
		expect(await read(write([...COMPACTED, '{"type":"user","uu']))).toHaveLength(4));

	it('more than it may read → what was found by then, never half a line', async () => {
		const path = write(COMPACTED);
		const found = textsOf(await read(path, { maxBytes: 1000 }));

		expect(found.length).toBeLessThan(4);
		expect(found.at(-1)).toBe('fourth');
	});

	it('a prompt that answers an earlier line → what was rewound between them is gone', async () => {
		const path = write([
			said(1, 'first'),
			said(2, 'rewound'),
			said(3, 'rewound too'),
			said(4, 'instead', { parentUuid: uuidOf(1) }),
			boundary(5),
		]);

		expect(textsOf(await read(path))).toEqual(['first', 'instead']);
	});

	it('rewound to before the first prompt → only the prompt sent instead', async () => {
		const path = write([
			said(1, 'rewound'),
			said(2, 'rewound too'),
			said(3, 'instead', { parentUuid: null }),
			said(4, 'and more'),
			boundary(5),
		]);

		expect(textsOf(await read(path))).toEqual(['instead', 'and more']);
	});

	it('a prompt that answers a line not in the file → everything is kept', async () => {
		const path = write([
			said(1, 'first'),
			said(2, 'second'),
			said(3, 'third', { parentUuid: uuidOf(99) }),
			boundary(4),
		]);

		expect(textsOf(await read(path))).toEqual(['first', 'second', 'third']);
	});

	it("a forked task → the main session's copied conversation is not its own", async () => {
		const copied = { forkedFrom: { sessionId: 'main', messageUuid: 'x' } };

		expect(
			await read(
				write([said(1, 'to main', copied), said(2, 'more', copied), boundary(3), said(4, 'task')]),
			),
		).toEqual([]);
	});
});

describe('findTranscript', () => {
	it('found by its id in any folder; none → null', async () => {
		const path = write([said(1, 'hi')]);

		expect(await findTranscript(SESSION)).toBe(path);
		expect(await findTranscript('unknown')).toBeNull();
	});

	it('no Claude folder at all → null', async () =>
		expect(await findTranscript(SESSION, join(home, 'missing'))).toBeNull());
});

describe('a restart, over real transcript files', () => {
	const restore = async (): Promise<unknown[]> => {
		const seen: Observation[] = [];

		await restoreHistory({
			dispatch: (observation) => seen.push(observation),
			sessions: { 'store-front/main#2': { sessionId: SESSION } },
			// Its workstream's folder, which is not the one its session ran in.
			getCwd: () => '/w/store-front',
			getImageSource: () => undefined,
			loadMessages: loadTranscript,
		});

		return seen.flatMap((each) =>
			each.type === 'history_restored'
				? each.items.map((item) => ('text' in item ? item.text : item.kind))
				: [],
		);
	};

	it('a task that ran in its scratch copy → its conversation is back', async () => {
		write([said(1, 'fix the cart totals')]);

		expect(await restore()).toEqual(['fix the cart totals']);
	});

	it('a compacted session → what came before it too, and never the summary', async () => {
		write([
			said(1, 'first'),
			said(2, 'second'),
			boundary(3),
			said(4, SUMMARY, { parentUuid: uuidOf(3), isCompactSummary: true }),
			said(5, 'after'),
		]);

		expect(await restore()).toEqual(['first', 'second', 'after']);
	});

	it('two folders hold it → one of them, whole: never the start of one and the end of the other', async () => {
		for (const name of ['a', 'b']) {
			write(
				[
					said(1, `${name} before`),
					boundary(2),
					said(3, `${name} after`, { parentUuid: uuidOf(2) }),
				],
				`-w-${name}`,
			);
		}

		expect([
			['a before', 'a after'],
			['b before', 'b after'],
		]).toContainEqual((await restore()) as string[]);
	});

	it('words sent while Claude worked → back as the developer’s; notes and task reports are not', async () => {
		write([
			said(1, 'first'),
			queued(2, [{ type: 'text', text: 'and on mobile' }]),
			queued(3, 'a note of its own', { isMeta: true }),
			queued(4, '<task-notification>\n<task-id>a1</task-id>'),
			boundary(5),
			said(6, 'after', { parentUuid: uuidOf(5) }),
		]);

		expect(await restore()).toEqual(['first', 'and on mobile', 'after']);
	});

	it.each([
		['its flag alone', 'What was done so far', { isCompactSummary: true }],
		['its words alone', SUMMARY, {}],
	])('a summary known by %s → never shown', async (_name, text, extra) => {
		write([
			said(1, 'first'),
			boundary(2),
			said(3, text, { parentUuid: uuidOf(2), ...extra }),
			said(4, 'after'),
		]);

		expect(await restore()).toEqual(['first', 'after']);
	});

	it('what came before the compaction cannot be read → the rest still shows', async () => {
		const readable = spyOn(tail, 'readBeforeCompaction').mockRejectedValue(new Error('EIO'));

		write([said(1, 'first'), boundary(2), said(3, 'after', { parentUuid: uuidOf(2) })]);
		const texts = await restore();

		readable.mockRestore();
		expect(texts).toEqual(['after']);
	});
});
