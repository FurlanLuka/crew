// The changelog through the session manager: what crew is told of a running session, what the session
// is told of the changelog, and what the page never sees.
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeQuery } from '../../test/support/fake-query.js';
import type { CrewRunner } from '../crew/adapter.js';
import { SessionManager } from '../sessions/manager.js';
import type { Observation } from '../shared/protocol.js';
import { HAND_NOTE } from '../state/tasks.js';
import type { ChangelogEvent } from './events.js';
import { ChangelogRecorder } from './recorder.js';

const REF = 'store-front/main';
const BRIEF = JSON.stringify({
	current: { n: 4, title: 'Phone alerts', state: 'open' },
	earlier: [],
	related: [],
});
const REPLY = '<spoken>Alerts ring.</spoken>\n<work is="same"/>\n\nTried on a phone.';

// resumes: a conversation of before, which Claude no longer has.
const startSession = async ({ resumes = false }: { resumes?: boolean } = {}) => {
	const told: ChangelogEvent[] = [];
	const seen: Observation[] = [];
	const { promise: resumeFails, resolve: failResume } = Promise.withResolvers<void>();
	const fake = createFakeQuery({
		isInitLate: true,
		failResume: resumes,
		resumeFails,
		work: () => [
			{ type: 'stream_event', event: { type: 'content_block_start' } },
			...REPLY.split(/(?=[ >])/).map((text) => ({
				type: 'stream_event',
				event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
			})),
			{ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: REPLY }] } },
		],
	});

	const run: CrewRunner = async (args, options) => {
		if (args[1] === '_record') {
			told.push(...(JSON.parse(options?.stdin ?? '{}') as { events: ChangelogEvent[] }).events);
		}

		return { code: 0, stdout: BRIEF, stderr: '' };
	};

	const changelog = new ChangelogRecorder({ run, itemsWaitMs: 1 });
	const registryFile = join(mkdtempSync(join(tmpdir(), 'crew-changelog-')), 'sessions.json');

	if (resumes) {
		writeFileSync(registryFile, JSON.stringify({ [REF]: { sessionId: 's-old', updatedAt: '' } }));
	}

	const manager = new SessionManager({
		readSession: () => ({ cwd: '/w', dirs: [], isPinned: false, status: 'idle' }),
		emit: (observation) => seen.push(observation),
		registryFile,
		home: '/h',
		hasFolder: () => true,
		fetchOrientation: async () => '',
		runQuery: fake.runQuery,
		changelog,
	});

	await manager.handle({ type: 'worker_start', ref: REF, mode: 'auto' });

	return {
		told,
		seen,
		fake,
		failResume,
		send: async (text: string, more: { note?: string; isInfo?: true } = {}) => {
			await manager.handle({ type: 'worker_send', ref: REF, text, ...more });
			await Bun.sleep(15);
		},
		stop: async () => {
			await manager.handle({ type: 'worker_stop', ref: REF });
			await changelog.flush();
		},
	};
};

const typesOf = (events: ChangelogEvent[]) => events.map((event) => event.type);

describe('a session under the changelog', () => {
	it('crew gets the words, the mark, the reply and the end, in one conversation', async () => {
		const session = await startSession();

		await session.send('Alert me on the phone');
		await session.stop();

		const words = session.told[0];
		const id = words?.type === 'you' ? words.message : '';

		expect(session.told).toMatchObject([
			{ type: 'you', text: 'Alert me on the phone', conversation: 's-1' },
			{ type: 'mark', is: 'same' },
			{
				type: 'item',
				kind: 'said',
				text: 'Alerts ring.\n\nTried on a phone.',
				conversation: 's-1',
			},
			// The words' own id: what ties them to the turn that answered them
			{ type: 'turn_ended', answered: [id] },
			{ type: 'stopped' },
		]);
	});

	it('its conversation gone, the words said again to a new one → still tied to their turn', async () => {
		const session = await startSession({ resumes: true });

		await session.send('Alert me on the phone');
		expect(session.fake.sent).toEqual([]);
		session.failResume();
		await Bun.sleep(15);
		expect(session.fake.sent).toHaveLength(1);
		await session.stop();

		const words = session.told.filter((event) => event.type === 'you');
		const ended = session.told.find((event) => event.type === 'turn_ended');

		expect(words).toHaveLength(1);
		expect(words[0]).toMatchObject({ conversation: 's-1' });
		expect(ended).toMatchObject({ answered: [words[0]?.message] });
	});

	it('the page never sees a mark, streamed or whole', async () => {
		const session = await startSession();

		await session.send('Alert me');
		await session.stop();

		expect(JSON.stringify(session.seen)).toContain('Tried on a phone.');
		expect(JSON.stringify(session.seen)).not.toContain('<work');
	});

	it('the first words already carry the reminder; the words recorded do not', async () => {
		const session = await startSession();

		await session.send('Alert me');
		await session.stop();

		expect(session.fake.sent[0]).toStartWith('(crew\'s changelog: you are on E4 "Phone alerts".');
		expect(session.fake.sent[0]).toEndWith('\n\nAlert me');
	});

	it.each(['/clear', '/compact', '/review the change'])('%s → sent as typed', async (command) => {
		const session = await startSession();

		await session.send(command);
		await session.stop();

		expect(session.fake.sent).toEqual([command]);
		// Work asked for by a command is work; clearing the conversation is not
		expect(typesOf(session.told).includes('you')).toBe(command.startsWith('/review'));
	});

	it("the server's own words are neither recorded nor given a reminder", async () => {
		const session = await startSession();

		await session.send('The user allows this once', { isInfo: true });
		await session.stop();

		expect(session.fake.sent).toEqual(['The user allows this once']);
		expect(typesOf(session.told)).not.toContain('you');
	});

	it("a task's hand-over → the main session goes on with that task's work", async () => {
		const session = await startSession();

		await session.send('Task store-front/main#3 hands its work over: alerts', {
			note: HAND_NOTE,
			isInfo: true,
		});
		await session.stop();

		expect(session.told[0]).toMatchObject({ type: 'handed', task: 3 });
		expect(typesOf(session.told)).not.toContain('you');
	});
});
