import { describe, expect, it } from 'bun:test';
import type { CrewRunner, CrewRunResult } from '../crew/adapter.js';
import type { RawMessage } from '../sessions/events.js';
import { ChangelogRecorder } from './recorder.js';

const REF = 'store-front/main';
const ON_ALERTS = JSON.stringify({
	current: { n: 1, title: 'Phone alerts', state: 'open' },
	earlier: [],
	related: [],
});
const OK: CrewRunResult = { code: 0, stdout: ON_ALERTS, stderr: '' };

const init = (id: string): RawMessage =>
	({ type: 'system', subtype: 'init', session_id: id }) as RawMessage;
const reply = (text: string): RawMessage => ({
	type: 'assistant',
	uuid: 'a1',
	message: { content: [{ type: 'text', text }] },
});

interface Sent {
	args: string[];
	batch: string;
	events: { type: string; text?: string; conversation?: string }[];
}

const createRecorder = (answers: CrewRunResult[] = [], itemsWaitMs = 1, retryMs = 1) => {
	const sent: Sent[] = [];

	const run: CrewRunner = async (args, options) => {
		if (args[1] !== '_record') {
			return OK;
		}

		sent.push({ args, ...JSON.parse(options?.stdin ?? '{}') });

		return answers.shift() ?? OK;
	};

	return { sent, recorder: new ChangelogRecorder({ run, itemsWaitMs, retryMs: [retryMs] }) };
};

const typesOf = (sent: Sent[]) => sent.map((batch) => batch.events.map((event) => event.type));

describe('ChangelogRecorder', () => {
	it('words wait for the conversation to have a name, then go with it', async () => {
		const { sent, recorder } = createRecorder();

		recorder.told(REF, { id: 'm1', text: 'Alert me' });
		await Bun.sleep(5);
		expect(sent).toEqual([]);

		recorder.read(REF, init('c1'));
		await recorder.flush();
		expect(sent).toMatchObject([
			{
				args: ['changelog', '_record', REF],
				events: [{ type: 'you', message: 'm1', text: 'Alert me', conversation: 'c1' }],
			},
		]);
	});

	it('words after /clear wait for the new conversation', async () => {
		const { sent, recorder } = createRecorder();

		recorder.read(REF, init('c1'));
		recorder.read(REF, { type: 'conversation_reset' });
		recorder.told(REF, { id: 'm2', text: 'Next' });
		recorder.read(REF, init('c2'));
		await recorder.flush();

		expect(sent.flatMap((batch) => batch.events)).toMatchObject([
			{ type: 'cleared' },
			{ type: 'you', conversation: 'c2' },
		]);
	});

	it('one batch at a time, in order: what comes meanwhile is the next', async () => {
		const { sent, recorder } = createRecorder();

		recorder.read(REF, init('c1'));
		recorder.told(REF, { id: 'm1', text: 'Alert me' });
		recorder.read(REF, reply('<spoken>On it.</spoken>\n<work is="new" title="Phone alerts"/>'));
		recorder.read(REF, { type: 'result' });
		await recorder.flush();
		await recorder.flush();

		expect(typesOf(sent)).toEqual([['you'], ['mark', 'item', 'turn_ended']]);
	});

	it('items alone wait a moment and go together', async () => {
		const { sent, recorder } = createRecorder([], 20);

		recorder.read(REF, init('c1'));
		recorder.read(REF, reply('Reading.'));
		recorder.read(REF, reply('Still reading.'));
		await Bun.sleep(5);
		expect(sent).toEqual([]);
		await Bun.sleep(40);
		expect(typesOf(sent)).toEqual([['item', 'item']]);
	});

	it('crew refuses → the very same batch again, then what came since', async () => {
		const { sent, recorder } = createRecorder([{ code: 1, stdout: '', stderr: 'busy' }]);

		recorder.read(REF, init('c1'));
		recorder.told(REF, { id: 'm1', text: 'One' });
		recorder.told(REF, { id: 'm2', text: 'Two' });
		await Bun.sleep(30);

		expect(sent[1]).toEqual(sent[0] as Sent);
		expect(sent.map((batch) => batch.events[0]?.text)).toEqual(['One', 'One', 'Two']);
	});

	it('stopped while crew refused → everything held still goes, in order', async () => {
		const { sent, recorder } = createRecorder([{ code: 1, stdout: '', stderr: 'busy' }], 1, 10_000);

		recorder.read(REF, init('c1'));
		recorder.told(REF, { id: 'm1', text: 'One' });
		await Bun.sleep(5);
		recorder.told(REF, { id: 'm2', text: 'Two' });
		await recorder.flush();

		expect(sent.map((batch) => batch.events[0]?.text)).toEqual(['One', 'One', 'Two']);
	});

	it('a brief asked for before a record, answered after it → asked again, never put over it', async () => {
		const titles = ['Old', 'New'];
		const waiting: (() => void)[] = [];

		const run: CrewRunner = async (args) => {
			if (args[1] === '_record') {
				return OK;
			}

			const title = titles.shift() ?? '';

			if (title === 'Old') {
				await new Promise<void>((resolve) => waiting.push(resolve));
			}

			return { ...OK, stdout: JSON.stringify({ current: { n: 1, title, state: 'open' } }) };
		};

		const recorder = new ChangelogRecorder({ run, itemsWaitMs: 1 });
		const asked = recorder.refresh(REF);

		recorder.read(REF, init('c1'));
		recorder.told(REF, { id: 'm1', text: 'One' });
		await recorder.flush();
		waiting[0]?.();
		await asked;
		expect(recorder.reminderFor(REF)).not.toContain('Old');
		await Bun.sleep(5);
		expect(recorder.reminderFor(REF)).toContain('New');
	});

	it('a session that ended while its brief was on the way → not brought back to ask again', async () => {
		const waiting: (() => void)[] = [];
		let briefs = 0;

		const run: CrewRunner = async (args) => {
			if (args[1] !== '_record') {
				briefs++;
				await new Promise<void>((resolve) => waiting.push(resolve));
			}

			return OK;
		};

		const recorder = new ChangelogRecorder({ run, itemsWaitMs: 1 });
		const asked = recorder.refresh(REF);

		recorder.read(REF, init('c1'));
		recorder.told(REF, { id: 'm1', text: 'One' });
		recorder.exited(REF);
		await recorder.flush();
		waiting[0]?.();
		await asked;
		await Bun.sleep(5);
		expect(briefs).toBe(1);
	});

	it('two briefs under way, the older answered last → the newer stands', async () => {
		const waiting: ((title: string) => void)[] = [];

		const run: CrewRunner = async () => {
			const title = await new Promise<string>((resolve) => waiting.push(resolve));

			return { ...OK, stdout: JSON.stringify({ current: { n: 1, title, state: 'open' } }) };
		};

		const recorder = new ChangelogRecorder({ run, itemsWaitMs: 1 });
		const older = recorder.refresh(REF);
		const newer = recorder.refresh(REF);

		waiting[1]?.('New');
		await newer;
		waiting[0]?.('Old');
		await older;
		expect(recorder.reminderFor(REF)).toContain('New');
	});

	it('a session started again → its brief outlives the end of the one before', async () => {
		const { recorder } = createRecorder();

		recorder.read(REF, init('c1'));
		recorder.exited(REF);
		await recorder.refresh(REF);
		await recorder.flush();

		expect(recorder.reminderFor(REF)).toContain('Phone alerts');
	});

	it('no such workstream → nothing kept, nothing tried again', async () => {
		const { sent, recorder } = createRecorder([{ code: 3, stdout: '', stderr: 'gone' }]);

		recorder.read(REF, init('c1'));
		recorder.told(REF, { id: 'm1', text: 'One' });
		recorder.told(REF, { id: 'm2', text: 'Two' });
		await Bun.sleep(20);

		expect(sent).toHaveLength(1);
	});

	it('what crew answers is the reminder for the next words', async () => {
		const { recorder } = createRecorder();

		expect(recorder.reminderFor(REF)).toBe('');
		recorder.read(REF, init('c1'));
		recorder.told(REF, { id: 'm1', text: 'One' });
		await recorder.flush();
		expect(recorder.reminderFor(REF)).toContain('E1 "Phone alerts"');
	});

	it('a session that ended is told once, with words whose conversation never got a name', async () => {
		const { sent, recorder } = createRecorder();

		recorder.told(REF, { id: 'm1', text: 'One' });
		recorder.exited(REF);
		recorder.exited(REF);
		await recorder.flush();

		expect(typesOf(sent)).toEqual([['you', 'stopped']]);
	});

	it('Setup and plain chats are not recorded', async () => {
		const { sent, recorder } = createRecorder();

		for (const ref of ['setup', 'chat/a1']) {
			recorder.read(ref, init('c1'));
			recorder.told(ref, { id: 'm1', text: 'One' });
			recorder.exited(ref);
		}

		await recorder.flush();
		expect(sent).toEqual([]);
	});
});
