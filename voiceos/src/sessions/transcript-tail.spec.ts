import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import type { Observation } from '../shared/protocol.js';
import { loadTranscript, restoreHistory } from './history.js';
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
		const path = write([
			...COMPACTED.slice(0, 2),
			said(2, `${'é'.repeat(300)}`),
			...COMPACTED.slice(2),
		]);
		const whole = await read(path);

		expect(whole).toHaveLength(5);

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
});
