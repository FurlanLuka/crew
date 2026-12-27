// Whole recorded sessions (testdata/os/transcripts), replayed line by line: what the browser and the models
// said goes in, and every message the session sends must be the recorded one. Times are not compared.
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OS_TESTDATA } from '../../test/support/os-golden.js';
import { type Args, clientMessageSchema, type TurnSource } from '../shared/os-protocol.js';
import { dispatch } from './client-dispatch.js';
import { createLiveSession } from './live-session.js';
import type { JevAnswers } from './providers/jev.js';
import type { SessionCommand } from './session/command.js';
import { tick } from './test-support.js';

const DIR = join(OS_TESTDATA, 'transcripts');

type InLine =
	| { op: 'perform'; id: number; command: SessionCommand }
	| { op: 'say'; id: number; text: string; source: TurnSource }
	| { op: 'client'; message: unknown }
	| { op: 'jev_reply'; id: number; answers: JevAnswers }
	| { op: 'llm_reply'; id: number; value: unknown };

type Recorded = ({ dir: 'in' } & InLine) | ({ dir: 'out' } & Record<string, unknown>);

/** Without what changes from run to run, or crew no longer keeps (a turn's trace). */
const comparable = (line: unknown): string =>
	JSON.stringify(line, (key, value: unknown) => {
		if (key === 'dir' || key === 'trace') {
			return undefined;
		}

		if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
			return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
		}

		return typeof value === 'string' ? value.replace(/\d+ms/g, '<n>ms') : value;
	});

/** One live session on lines: its model calls go out as lines, and are answered by them. */
const openSession = () => {
	const out: string[] = [];
	const calls = new Map<number, (value: unknown) => void>();
	const write = (line: unknown) => void out.push(comparable(line));
	let lastCall = 0;

	const ask = <T>(line: Record<string, unknown>): Promise<T> => {
		const { promise, resolve } = Promise.withResolvers<unknown>();

		lastCall += 1;
		calls.set(lastCall, resolve);
		write({ ...line, id: lastCall });

		return promise as Promise<T>;
	};

	const live = createLiveSession('harness', {
		jev: { ask: (state, questions) => ask({ type: 'jev', state, questions }) },
		haiku: {
			fill: (params) => ask<Args>({ type: 'llm', method: 'fill', params }),
			reply: (params) => ask<string>({ type: 'llm', method: 'reply', params }),
		},
		readSonioxKey: () => null,
		canTalk: () => true,
	});

	live.attach((message) => write({ type: 'server', message }));

	const feed = (line: InLine): void => {
		switch (line.op) {
			case 'perform':
				void live.session
					.perform(line.command)
					.then((outcome) => write({ type: 'reply', id: line.id, outcome }));

				return;
			case 'say':
				void live.observer
					.say({ text: line.text, source: line.source })
					.then(({ readsPanes, call, ...outcome }) =>
						write({ type: 'reply', id: line.id, outcome }),
					);

				return;
			case 'client':
				void dispatch(
					{ live, close: () => undefined, onSeen: () => undefined, onScreen: () => undefined },
					clientMessageSchema.parse(line.message),
				);

				return;
			case 'jev_reply':
				calls.get(line.id)?.(line.answers);

				return;
			case 'llm_reply':
				calls.get(line.id)?.(line.value);
		}
	};

	return { feed, take: () => out.splice(0), live };
};

const readTranscript = (file: string): Recorded[] =>
	readFileSync(join(DIR, file), 'utf8')
		.split('\n')
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as Recorded);

/** The recorded lines cut into rounds: what goes in, then all that comes out before the next. */
const roundsOf = (lines: Recorded[]): { feeds: InLine[]; expected: string[] }[] => {
	const rounds: { feeds: InLine[]; expected: string[] }[] = [];

	for (const line of lines) {
		const last = rounds.at(-1);

		if (line.dir === 'out') {
			last?.expected.push(comparable(line));
		} else if (last && !last.expected.length) {
			last.feeds.push(line);
		} else {
			rounds.push({ feeds: [line], expected: [] });
		}
	}

	return rounds;
};

describe('recorded sessions', () => {
	const files = readdirSync(DIR).filter((file) => file.endsWith('.jsonl'));

	it('are all here', () => {
		expect(files).toHaveLength(26);
	});

	it.each(files)('%s', async (file) => {
		const { feed, take, live } = openSession();

		for (const { feeds, expected } of roundsOf(readTranscript(file))) {
			for (const line of feeds) {
				feed(line);
				await tick();
			}

			// What comes between two lines in may come in any order
			expect(take().sort()).toEqual(expected.sort());
		}

		live.dispose('done');
	});
});
