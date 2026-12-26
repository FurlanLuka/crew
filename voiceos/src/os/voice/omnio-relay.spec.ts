import { describe, expect, it } from 'bun:test';
import type { ServerMessage } from '../../shared/os-protocol.js';
import { Announcer, RETRY_MS } from '../announcer.js';
import type { Clock } from '../clock.js';
import { MESSAGE_HOLD_MS } from '../message-hold.js';
import { Observer } from '../observer.js';
import type { HaikuClient } from '../providers/haiku.js';
import type { JevClient } from '../providers/jev.js';
import { ProviderKeyError } from '../providers/provider-key.js';
import type { ChoiceAnswer } from '../rules/decide.js';
import { centreOf } from '../rules/workspace-rules.js';
import { WorkspaceSession } from '../session/session.js';
import {
	action,
	deferred,
	fakeBrowser,
	fakeClock,
	fakeOmnio,
	manifestOf,
	mutation,
	tick,
	until,
	view,
} from '../test-support.js';
import { SPOKEN } from '../session/outcome.js';
import { SETTLE_MS } from './early-turn.js';
import { OmnioRelay } from './omnio-relay.js';
import {
	DELIVERED_WAIT_MS,
	HEARING_STALE_MS,
	PLAYBACK_TAIL_MS,
	REPLY_WAIT_MS,
} from './relay-quiet.js';

const REQUEST_MARK = 'Latest request (decide for this one): ';

const admins = action({ id: 'admins', label: 'Show me the admins', tool: 'users-table' });
const overview = action({
	id: 'overview',
	label: 'Give me an overview',
	tool: 'overview',
	placement: 'replace',
});
const disable = action({
	id: 'disable',
	label: 'Disable Kofi',
	tool: 'disable-user',
	placement: 'replace',
	confirm: 'Disable Kofi?',
});
const message = action({
	id: 'message',
	label: 'Message the team',
	tool: 'users-table',
	placement: 'replace',
	params: { text: { type: 'text', verbatim: true, dictate: true } },
});

type PickAnswer = (request: string) => ChoiceAnswer;

const choose = (choice: string, confidence = 0.95): ChoiceAnswer => ({
	choice,
	confidence,
	probabilities: { [choice]: confidence },
});

const pickAdmins: PickAnswer = () => choose('root.admins', 0.9);

const pickByWords: PickAnswer = (request) => {
	if (request.startsWith('Disable')) {
		return choose('root.disable');
	}

	return choose(request.toLowerCase().includes('overview') ? 'root.overview' : 'root.admins');
};

/** Opens the admins when asked; anything else said is no clear command (dictated words). */
const pickOnlyAdmins: PickAnswer = (request) =>
	choose('root.admins', request === 'show me the admins' ? 0.9 : 0.3);

const haiku: HaikuClient = { fill: async () => ({}), reply: async () => '' };

const relayOf = (
	jev: JevClient,
	clock: Clock,
	{
		holdMs,
		messageHoldMs = 0,
		readKey = () => 'key',
	}: { holdMs?: number; messageHoldMs?: number; readKey?: () => string | null } = {},
) => {
	const session = new WorkspaceSession({ id: 'abcdef0123456789', clock });
	const observer: Observer = new Observer({
		session,
		jev,
		haiku,
		confMin: 0.6,
		canTalk: () => true,
		compose: () => false,
		clock,
		messageHoldMs,
		onUnsent: (text, outcome) => relay.tellUnsent(text, outcome),
	});
	const omnio = fakeOmnio();
	const relay: OmnioRelay = new OmnioRelay({
		session,
		observer,
		readKey,
		canTalk: () => true,
		transport: omnio.transport,
		clock,
		...(holdMs === undefined ? {} : { holdMs }),
	});

	return { session, observer, omnio, relay };
};

const setup = async ({
	pick = pickAdmins,
	jevHold,
	holdMs,
}: {
	pick?: PickAnswer;
	jevHold?: Promise<void>;
	holdMs?: number;
} = {}) => {
	const clock = fakeClock();
	/** The requests Jev was asked to decide */
	const asked: string[] = [];
	const jev: JevClient = {
		ask: async (state) => {
			const request = state.split(REQUEST_MARK)[1] ?? '';

			asked.push(request);
			await jevHold;

			return { action: pick(request) };
		},
	};
	const made = relayOf(jev, clock, holdMs === undefined ? {} : { holdMs });
	const { session, omnio, relay } = made;
	const browser = fakeBrowser(session, {
		'users-table': () => view({ title: 'Admins', actions: [message], text: 'Kofi joined today.' }),
		'disable-user': () => mutation({ status: 'done', speech: 'Kofi is disabled.' }),
		overview: () => view({ title: 'Overview' }),
	});

	await session.perform({
		type: 'hello',
		manifest: manifestOf({ 'users-table': 'view', 'disable-user': 'mutation', overview: 'view' }, [
			admins,
			disable,
			overview,
		]),
	});
	await relay.start();

	return {
		...made,
		browser,
		clock,
		asked,
		/** Omnio is hearing these words, not final yet */
		hear: (nonfinal: string) => omnio.event({ type: 'user_hearing', final: '', nonfinal }),
		/** Omnio's final words, and all they start */
		said: async (text: string) => {
			omnio.event({ type: 'user_message', text });
			await tick();
		},
		/** The words settle, and the early turn does what it can */
		settle: async () => {
			clock.advance(SETTLE_MS);
			await tick();
		},
		sentOf: (type: string) => omnio.sent.filter((m) => m.type === type),
		/** What Omnio was told the person did */
		told: () =>
			omnio.sent
				.filter((m) => m.type === 'event' && m.source === 'user')
				.map((m) => JSON.parse(String(m.content)) as Record<string, unknown>),
		of: <T extends ServerMessage['type']>(type: T) =>
			browser.sent.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type),
	};
};

type Setup = Awaited<ReturnType<typeof setup>>;

const resultOf = ({ omnio }: Pick<Setup, 'omnio'>, callId: string) =>
	omnio.toolResults().find((r) => r.callId === callId)?.result;

const textOf = ({ session }: Setup) => session.view().capture?.text;

const play = ({ omnio }: Setup, messageIndex: number) =>
	omnio.event({ type: 'message_audio', message_index: messageIndex, audio: 'AAAA' });

describe('OmnioRelay: tool calls', () => {
	it('a call with JSON-string arguments and no message → its request runs once, one result', async () => {
		const { omnio, asked } = await setup();

		omnio.event({ type: 'tool_call', call_id: 'c1', arguments: '{"request":"show admins"}' });
		await tick();

		expect(asked).toEqual(['show admins']);
		expect(omnio.toolResults()).toEqual([
			{ callId: 'c1', result: expect.objectContaining({ done: true }) },
		]);
	});

	it('a call ahead of its words, still being heard → one run, whichever ends first', async () => {
		const { omnio, asked, hear, said } = await setup();
		hear('show me the admins');

		omnio.toolCall('c1', 'show me the admins');
		await said('Show me the admins.');
		await tick();
		hear('open the overview');
		omnio.toolCall('c2', 'open the overview');
		await tick();
		await said('Open the overview.');

		expect(asked).toEqual(['show me the admins', 'open the overview']);
		expect(omnio.toolResults().map((r) => r.callId)).toEqual(['c1', 'c2']);
	});

	it('a call ahead of its words, then the words settle → no early turn on top', async () => {
		const { omnio, asked, hear, settle } = await setup();
		hear('Show me the admins.');
		omnio.toolCall('c1', 'Show me the admins.');
		await tick();

		await settle();

		expect(asked).toEqual(['Show me the admins.']);
	});

	it('a second call as Omnio repeats the finished words → the same words said next still run', async () => {
		const { omnio, asked, hear, said } = await setup();
		await said('Show me the admins and the new ones.');
		hear('Show me the admins and the new ones.');
		omnio.toolCall('c1', 'show me the admins');
		await tick();
		omnio.toolCall('c2', 'the new ones');
		await tick();

		await said('The new ones.');

		expect(asked).toEqual([
			'Show me the admins and the new ones.',
			'the new ones',
			'The new ones.',
		]);
	});

	it.each([
		['a click', (s: Setup) => s.relay.clicked('Kofi', { done: true, speech: '' })],
		[
			'voice off and on',
			async (s: Setup) => {
				s.relay.stop('test');
				await s.relay.start();
			},
		],
	])('the same words again after %s, their call first → run once', async (_name, between) => {
		const s = await setup();
		await s.said('Show me the admins.');
		s.omnio.toolCall('c1', 'Show me the admins.');
		await tick();
		await between(s);
		await tick();

		s.hear('Show me the admins.');
		s.omnio.toolCall('c2', 'Show me the admins.');
		await tick();
		await s.said('Show me the admins.');

		expect(s.asked).toHaveLength(2);
	});

	it('a call ahead of its words that ends in a question → the words get their own try', async () => {
		const { omnio, asked, hear, said } = await setup({
			pick: () => ({
				choice: 'root.admins',
				confidence: 0.4,
				probabilities: { 'root.admins': 0.4, 'root.overview': 0.35 },
			}),
		});
		hear('the usual one');
		omnio.toolCall('c1', 'the usual one');
		await tick();

		await said('The usual one.');

		expect(asked).toEqual(['the usual one', 'The usual one.']);
	});

	it('Omnio’s newer event names → words run, speech plays and ends', async () => {
		const { omnio, asked, of } = await setup();

		omnio.event({ type: 'user_input', text: 'show me the admins' });
		await tick();
		omnio.event({ type: 'agent_output_audio', output_index: 3, audio: 'AAAA' });
		omnio.event({ type: 'agent_output_end', output_index: 3 });

		expect(asked).toEqual(['show me the admins']);
		expect(of('voice_audio').map((m) => m.messageIndex)).toEqual([3]);
		expect(of('voice_end').map((m) => m.messageIndex)).toEqual([3]);
	});

	it('a message then its call → one run; the result waits for the turn', async () => {
		const hold = deferred<void>();
		const { omnio, asked, said } = await setup({ jevHold: hold.promise });

		await said('show me the admins');
		omnio.toolCall('c1', 'admins');
		await tick();
		const before = omnio.toolResults().length;
		hold.resolve();
		await tick();

		expect(asked).toEqual(['show me the admins']);
		expect(before).toBe(0);
		expect(omnio.toolResults()).toHaveLength(1);
	});

	it('Omnio calls again while the turn runs → both get the real outcome', async () => {
		const hold = deferred<void>();
		const { omnio, asked, said } = await setup({ jevHold: hold.promise });

		await said('show me the admins');
		omnio.toolCall('c1', 'admins');
		omnio.toolCall('c2', 'admins');
		hold.resolve();
		await tick();

		expect(asked).toHaveLength(1);
		expect(omnio.toolResults().map((r) => [r.callId, r.result.done])).toEqual([
			['c1', true],
			['c2', true],
		]);
	});

	it('the turn outlasts the hold → "still running", so Omnio is never left waiting', async () => {
		const hold = deferred<void>();
		const { omnio, said, clock } = await setup({ jevHold: hold.promise, holdMs: 30 });

		await said('show me the admins');
		omnio.toolCall('c1', 'admins');
		clock.advance(30);
		await tick();
		hold.resolve();

		expect(resultOf({ omnio }, 'c1')).toMatchObject({ done: false, reason: 'STILL_RUNNING' });
	});

	it('a question about the screen → the panes’ text goes with its result; an action’s has none', async () => {
		const s = await setup({
			pick: (request) =>
				choose(request === 'what does it say' ? 'answer_from_screen' : 'root.admins'),
		});

		await s.said('show me the admins');
		s.omnio.toolCall('c1', 'show me the admins');
		await tick();
		await s.said('what does it say');
		s.omnio.toolCall('c2', 'what does it say');
		await tick();

		expect(resultOf(s, 'c1')).not.toHaveProperty('pane_text');
		expect(resultOf(s, 'c2')?.pane_text).toEqual([{ pane: 'Admins', text: 'Kofi joined today.' }]);
		expect(JSON.stringify(resultOf(s, 'c2')?.screen)).not.toContain('Kofi joined');
	});

	it('a turn that fails → Omnio is answered, a retry gets the same answer, the line is not left busy', async () => {
		const { omnio, asked, said, relay, clock } = await setup({
			pick: () => {
				throw new Error('Jev is down');
			},
		});

		await said('show me the admins');
		omnio.toolCall('c1', 'show me the admins');
		await tick();
		omnio.toolCall('c2', 'show me the admins');
		await tick();
		clock.advance(REPLY_WAIT_MS);

		expect(asked).toHaveLength(1);
		expect(omnio.toolResults().map((r) => r.result.reason)).toEqual(['TURN_FAILED', 'TURN_FAILED']);
		expect(relay.isBusy).toBe(false);
	});
});

describe('OmnioRelay: the line', () => {
	const jev: JevClient = { ask: async () => ({}) };

	it('created with the Soniox key, and named by a piece of the session id only', async () => {
		const { omnio, relay, session } = relayOf(jev, fakeClock());

		await relay.start();

		expect(omnio.creates[0]?.apiKey).toBe('key');
		expect(JSON.stringify(omnio.creates[0]?.body)).not.toContain(session.id);
	});

	it('no Soniox key → refused by name, and nothing is created', async () => {
		const { omnio, relay } = relayOf(jev, fakeClock(), { readKey: () => null });

		await expect(relay.start()).rejects.toEqual(new ProviderKeyError('Soniox', 'missing'));
		expect(omnio.creates).toEqual([]);
		expect(relay.isOn).toBe(false);
	});

	it('on twice at once → one interaction', async () => {
		const { omnio, relay } = relayOf(jev, fakeClock());

		await Promise.all([relay.start(), relay.start()]);

		expect(omnio.creates).toHaveLength(1);
	});

	it('on, off, on while connecting → one live interaction; the abandoned one is ended', async () => {
		const { omnio, relay } = relayOf(jev, fakeClock());
		const hold = deferred<void>();

		omnio.holdCreates(hold.promise);
		const first = relay.start();
		relay.stop('off');
		const second = relay.start();
		hold.resolve();
		await Promise.all([first, second]);

		expect(omnio.sockets.map((s) => s.isClosed)).toEqual([true, false]);
		expect(relay.isOn).toBe(true);
	});

	it('off while connecting → the interaction that still opens is ended, and voice stays off', async () => {
		const { omnio, relay } = relayOf(jev, fakeClock());
		const hold = deferred<void>();

		omnio.holdCreates(hold.promise);
		const start = relay.start();
		relay.stop('off');
		hold.resolve();
		await start;
		await relay.whenEnded();

		expect(omnio.sockets.map((s) => s.isClosed)).toEqual([true]);
		expect(relay.isOn).toBe(false);
	});

	it('Omnio drops the line → voice off, quiet, and a late answer goes nowhere', async () => {
		const hold = deferred<void>();
		const s = await setup({ jevHold: hold.promise });
		s.hear('show me');
		await s.said('show me the admins');
		s.omnio.toolCall('c1', 'show me the admins');

		s.omnio.latest().drop();
		const before = s.omnio.sent.length;
		hold.resolve();
		await tick();

		expect(centreOf(s.session.state)).toHaveLength(1);
		expect([s.relay.isOn, s.relay.isBusy]).toEqual([false, false]);
		expect(s.of('voice_status').at(-1)?.status).toBe('off');
		expect(s.omnio.sent).toHaveLength(before);
	});

	it('the line fails → the browser reads a sentence, never the error itself', async () => {
		const { omnio, of } = await setup();

		omnio.latest().fail('socket reset by 10.0.0.1');
		// A socket that failed closes next: the reason stays
		omnio.latest().drop();

		expect(of('voice_status').at(-1)).toMatchObject({
			status: 'error',
			message: 'Voice had a connection problem.',
		});
	});

	it('a frame that is not JSON → ignored, the line keeps working', async () => {
		const { omnio, asked } = await setup();

		omnio.latest().message('{"type": broken');
		omnio.toolCall('c1', 'admins');
		await tick();

		expect(asked).toEqual(['admins']);
	});

	it('sound from the browser → goes to Omnio as it came', async () => {
		const { omnio, relay } = await setup();

		relay.audio(new Uint8Array([1, 2, 3]));

		expect(omnio.audio).toEqual([new Uint8Array([1, 2, 3])]);
	});

	it('a playback report → names the output the way Omnio reads it', async () => {
		const { relay, sentOf } = await setup();

		relay.position({ messageIndex: 4, playedS: 1.75, done: false });

		expect(sentOf('position')).toEqual([
			{ type: 'position', output_index: 4, played_s: 1.75, done: false },
		]);
	});

	it('news and clicks → sent with a source Omnio takes', async () => {
		const { relay, sentOf } = await setup();

		relay.clicked('Show me the admins', { done: true, speech: '' });
		relay.announce('The checkout task is done');

		expect(sentOf('event').map((m) => m.source)).toEqual(['user', 'system']);
	});

	it('clicks right after news → untold, so it is not said again; a refused one is', async () => {
		const { relay, sentOf } = await setup();

		relay.sayLine('Task 9 is open.');
		relay.clicked('Tasks', { done: true, speech: 'Tasks.' });
		relay.clicked('Start it', { done: true, speech: 'Started.' });
		expect(sentOf('event')).toHaveLength(1);

		relay.clicked('Start it', { done: false, speech: 'It is running already.' });
		expect(sentOf('event')).toHaveLength(2);
	});

	it.each<[string, (s: Setup) => unknown]>([
		['something typed', (s) => s.relay.userText('Show me the admins')],
		[
			'voice off and on',
			async (s) => {
				s.relay.stop('test');
				await s.relay.start();
			},
		],
	])('news, then %s → clicks are told again', async (_name, between) => {
		const s = await setup();

		s.relay.sayLine('Task 9 is open.');
		await between(s);
		const before = s.sentOf('event').length;
		s.relay.clicked('Overview', { done: true, speech: 'Here it is.' });

		expect(s.sentOf('event')).toHaveLength(before + 1);
	});

	it('a click back → not told: the screen shows it', async () => {
		const { relay, sentOf } = await setup();

		relay.clicked('Go back', { done: true, speech: 'Back to the admins.', isSeen: true });

		expect(sentOf('event')).toEqual([]);
	});

	it('news, then the person speaks → clicks are told again', async () => {
		const { relay, said, sentOf } = await setup();

		relay.sayLine('Task 9 is open.');
		await said('Show me the admins.');
		const before = sentOf('event').length;
		relay.clicked('Overview', { done: true, speech: 'Here it is.' });

		expect(sentOf('event')).toHaveLength(before + 1);
	});
});

describe('OmnioRelay: the screen Omnio is told', () => {
	const openAdmins = ({ session }: Setup) =>
		session.perform({
			type: 'execute',
			action: admins,
			paneId: null,
			resultId: null,
			args: {},
			turnId: 't',
			source: 'click',
		});

	it('nothing changed → sent once; changed → sent again', async () => {
		const s = await setup();

		s.relay.publishState();
		s.relay.publishState();
		const unchanged = s.sentOf('state').length;
		await openAdmins(s);
		s.relay.publishState();

		expect(unchanged).toBe(1);
		expect(s.sentOf('state')).toHaveLength(2);
	});

	it('the line opens → told the screen as it is now, not as it was at the start', async () => {
		const s = await setup();
		await openAdmins(s);

		s.omnio.latest().open();

		expect(s.sentOf('state')).toHaveLength(1);
		expect(s.sentOf('state')[0]?.content).toContain('Admins');
	});

	it('a new line → told the screen afresh', async () => {
		const { relay, sentOf } = await setup();
		relay.publishState();

		relay.stop('turned off');
		await relay.start();
		relay.publishState();

		expect(sentOf('state')).toHaveLength(2);
	});
});

describe('OmnioRelay: news', () => {
	const withAnnouncer = async (options: Parameters<typeof setup>[0] = {}) => {
		const s = await setup(options);
		const announcer = new Announcer({
			session: s.session,
			voice: s.relay,
			isTurning: () => s.observer.isTurning,
			clock: s.clock,
		});

		return {
			...s,
			announce: async (id: string, text: string) => {
				announcer.announce({ id, text, priority: 'normal' });
				await tick();
			},
			retry: async () => {
				s.clock.advance(RETRY_MS);
				await tick();
			},
			news: () => s.omnio.sent.filter((m) => m.source === 'system').map((m) => m.content),
		};
	};

	it('idle → said at once', async () => {
		const { announce, news } = await withAnnouncer();

		await announce('a1', 'The checkout task is done');

		expect(news()).toEqual(['Announce: The checkout task is done']);
	});

	it('the person is mid-sentence → held', async () => {
		const { announce, news, hear, retry } = await withAnnouncer();
		hear('show me the');

		await announce('a1', 'The checkout task is done');
		await retry();

		expect(news()).toEqual([]);
	});

	it('mid-turn → waits for the result, the reply and its playback', async () => {
		const hold = deferred<void>();
		const { announce, news, retry, said, omnio, relay } = await withAnnouncer({
			jevHold: hold.promise,
		});
		await said('show me the admins');
		omnio.toolCall('c1', 'show me the admins');
		await announce('a1', 'The checkout task is done');
		await retry();
		const midTurn = news().length;

		hold.resolve();
		await tick();
		await retry();
		const awaitingReply = news().length;
		omnio.event({ type: 'message_audio', message_index: 3, audio: '' });
		omnio.event({ type: 'message_end', message_index: 3 });
		await retry();
		const stillPlaying = news().length;
		relay.position({ messageIndex: 3, playedS: 1.2, done: true });
		await retry();

		expect([midTurn, awaitingReply, stillPlaying]).toEqual([0, 0, 0]);
		expect(news()).toHaveLength(1);
	});

	it('Omnio never replied → said once the reply window passed', async () => {
		const { announce, news, retry, said, omnio, clock } = await withAnnouncer();
		await said('show me the admins');
		omnio.toolCall('c1', 'show me the admins');
		await tick();
		await announce('a1', 'The checkout task is done');
		await retry();
		const inWindow = news().length;

		clock.advance(REPLY_WAIT_MS);
		await tick();
		await retry();

		expect(inWindow).toBe(0);
		expect(news()).toHaveLength(1);
	});

	it('two waiting → the second waits until the first was said', async () => {
		const { announce, news, retry, omnio, relay } = await withAnnouncer();
		await announce('a1', 'First');
		await announce('a2', 'Second');
		await retry();
		const first = news().length;

		omnio.event({ type: 'message_audio', message_index: 4, audio: '' });
		omnio.event({ type: 'message_end', message_index: 4 });
		relay.position({ messageIndex: 4, playedS: 0.8, done: true });
		await retry();

		expect(first).toBe(1);
		expect(news()).toEqual(['Announce: First', 'Announce: Second']);
	});
});

/** The table is open and active: it offers a dictated action, and no dictation is open yet. */
const tableOpen = async () => {
	const s = await setup({ pick: pickOnlyAdmins });

	await s.said('show me the admins');

	return s;
};

/** Its dictated action was clicked: the next words are text. */
const dictating = async () => {
	const s = await tableOpen();
	const [pane] = centreOf(s.session.state);

	await s.session.perform({
		type: 'click',
		paneId: pane?.id ?? '',
		resultId: pane?.resultId ?? '',
		actionId: 'message',
		turnId: 't',
	});
	// Its opening was answered long ago
	s.clock.advance(PLAYBACK_TAIL_MS);

	return s;
};

describe('OmnioRelay: dictation', () => {
	it('a call ran ahead of "input, …" → the words still open the field', async () => {
		const s = await setup();
		await s.said('show me the admins');
		s.omnio.toolCall('c0', 'show me the admins');
		await tick();
		s.hear('input, show me the new ones');
		s.omnio.toolCall('c1', 'input, show me the new ones');
		await tick();

		await s.said('Input, show me the new ones.');

		expect(textOf(s)).toBe('show me the new ones.');
	});

	const drop = async ({ session, relay }: Awaited<ReturnType<typeof dictating>>) => {
		const cancelled = session.perform({ type: 'dictation', op: 'cancel', turnId: 't2' });

		relay.dropHearing(cancelled);
		await cancelled;
	};

	const cancelMidWord = async () => {
		const s = await dictating();
		s.hear('show me');
		await drop(s);
		s.relay.clicked('Cancel', { done: true, speech: '' });

		return { ...s, before: s.asked.length };
	};

	it('dropped by a click mid-sentence → the rest of it is no request, by its words or by a call', async () => {
		const { said, hear, omnio, asked, before } = await cancelMidWord();
		omnio.toolCall('c1', 'show me the admins');
		await said('show me the admins');
		omnio.toolCall('c2', 'show me the admins');
		await tick();

		hear('show me the admins');
		omnio.toolCall('c3', 'show me the admins');
		await tick();

		expect(asked).toHaveLength(before);
		expect(omnio.toolResults().map((each) => each.callId)).toEqual(
			expect.arrayContaining(['c1', 'c2', 'c3']),
		);

		await said('give me an overview');
		expect(asked).toHaveLength(before + 1);
	});

	it('dropped, then typed → the typed request is answered', async () => {
		const { said, relay, omnio, asked, before } = await cancelMidWord();
		await said('show me the admins');

		relay.userText('give me an overview');
		omnio.toolCall('c1', 'give me an overview');
		await tick();

		expect(asked).toHaveLength(before + 1);
	});

	it('dropped, then typed before they land → still answered, and heard', async () => {
		const { said, relay, omnio, asked, before } = await cancelMidWord();

		relay.userText('give me an overview');
		await said('show me the admins');
		omnio.toolCall('c1', 'give me an overview');
		await tick();

		expect(asked).toHaveLength(before + 1);
	});

	it('landing while the cancel waits its turn → dropped all the same', async () => {
		const s = await dictating();
		s.hear('show me');
		const before = s.asked.length;
		const dropped = drop(s);
		const said = s.said('show me the admins');
		await Promise.all([dropped, said]);

		expect(s.asked).toHaveLength(before);
		expect(s.session.isDictating).toBe(false);
	});

	it('the dropped words said again as a request → run, and Omnio is told', async () => {
		const { said, hear, omnio, asked, before } = await cancelMidWord();
		await said('show me the admins');
		hear('show me the admins');
		omnio.toolCall('c1', 'show me the admins');
		await said('show me the admins');

		expect(asked).toHaveLength(before + 1);
		const told = omnio.sent.filter((m) => m.type === 'event').map((m) => String(m.content));
		expect(told.at(-1)).toContain('show me the admins');
	});

	it('dropped just as they settled → no early guess runs on them', async () => {
		const s = await dictating();
		s.hear('Show me the admins.');
		await drop(s);
		const before = s.asked.length;

		s.clock.advance(SETTLE_MS);
		await tick();

		expect(s.asked).toHaveLength(before);
	});

	it('voice off right after, then on again → nothing is dropped', async () => {
		const { relay, omnio, said, asked, before } = await cancelMidWord();
		relay.stop('turned off');
		const started = relay.start();
		await until(() => omnio.sockets.length > 1);
		omnio.latest().open();
		await started;

		await said('give me an overview');

		expect(asked).toHaveLength(before + 1);
	});

	it('dropped, and those words never land → the next ones are heard', async () => {
		const { said, hear, clock, asked, before } = await cancelMidWord();

		clock.advance(HEARING_STALE_MS);
		hear('give me an');
		await said('give me an overview');

		expect(asked).toHaveLength(before + 1);
	});

	it('a call ran ahead of dictated words → they are still taken', async () => {
		const s = await dictating();
		s.omnio.toolCall('c0', 'show me the admins');
		await tick();
		s.hear('The build is green.');
		s.omnio.toolCall('c1', 'The build is green.');
		await tick();

		await s.said('The build is green.');

		expect(textOf(s)).toBe('The build is green.');
	});

	it('words said → text in the field, no model reads them, and the call is told to stay silent', async () => {
		const s = await dictating();
		const before = s.asked.length;

		await s.said('The build is green.');
		s.omnio.toolCall('c9', 'tell them the build is green');
		await tick();

		expect(textOf(s)).toBe('The build is green.');
		expect(s.asked).toHaveLength(before);
		expect(resultOf(s, 'c9')).toMatchObject({ done: false, speech: '', reason: 'DICTATING' });
	});

	it('what Omnio says back to dictated words → neither played nor captioned', async () => {
		const s = await dictating();

		await s.said('The build is green.');
		play(s, 4);
		s.omnio.event({ type: 'message_text_end', message_index: 4, text: 'Got it!' });
		s.omnio.event({ type: 'message_end', message_index: 4 });

		expect(s.of('voice_audio')).toEqual([]);
		expect(s.of('turn').some((m) => m.reply === 'Got it!')).toBe(false);
	});

	it.each([
		['"send" → the action runs', 'Send.', true],
		['"cancel" → the text goes', 'Cancel.', undefined],
	])('%s, and its answer is heard again', async (_name, word, isDone) => {
		const s = await dictating();
		await s.said('The build is green.');

		await s.said(word);
		s.omnio.toolCall('c10', word);
		await tick();
		play(s, 5);

		expect(s.session.isDictating).toBe(false);
		expect(resultOf(s, 'c10')).toBeDefined();
		expect(s.of('voice_audio')).toHaveLength(1);

		if (isDone) {
			expect(resultOf(s, 'c10')?.done).toBe(true);
		}
	});

	it('a command answered while it goes on → heard, and the next words mute again', async () => {
		const s = await dictating();

		// Nothing dictated yet: "send" is answered, and the dictation goes on
		await s.said('Send.');
		const isStillDictating = s.session.isDictating;
		play(s, 10);
		const heard = s.of('voice_audio').length;
		await s.said('The build is green.');
		await s.said('Undo that.');
		play(s, 11);

		expect(isStillDictating).toBe(true);
		expect(heard).toBe(1);
		expect(textOf(s)).toBe('');
		expect(s.of('voice_audio')).toHaveLength(1);
	});

	it('"cancel" is heard even when a retried call is answered from a dictated piece', async () => {
		const s = await dictating();
		await s.said('The build is green.');
		s.omnio.toolCall('c1', 'the build is green');
		await tick();

		s.omnio.toolCall('c2', 'the build is green');
		await s.said('Cancel.');
		play(s, 9);

		expect(resultOf(s, 'c2')?.reason).toBe('DICTATING');
		expect(s.of('voice_audio')).toHaveLength(1);
	});

	it.each([
		['message_end', 'voice_end'],
		['message_cancel', 'voice_cancel'],
	] as const)(
		'muted mid-message → that message’s %s still passes, a newer one’s does not',
		async (frame, seen) => {
			const s = await dictating();
			play(s, 3);
			await s.said('The build is green.');

			s.omnio.event({ type: frame, message_index: 3 });
			s.omnio.event({ type: frame, message_index: 4 });
			s.clock.advance(PLAYBACK_TAIL_MS);

			expect(s.of(seen).map((m) => m.messageIndex)).toEqual([3]);
			expect(s.relay.isBusy).toBe(false);
		},
	);

	it('news after a dictation that ended elsewhere → heard', async () => {
		const s = await dictating();
		await s.said('The build is green.');
		await s.session.perform({
			type: 'close',
			paneId: centreOf(s.session.state)[0]?.id ?? '',
			turnId: null,
		});

		s.relay.announce('The export is ready');
		play(s, 7);

		expect(s.of('voice_audio')).toHaveLength(1);
	});

	it('the start word → opens the field with the words after it, nothing said back', async () => {
		const s = await tableOpen();

		await s.said('Input, the build is green.');
		play(s, 4);

		expect(textOf(s)).toBe('the build is green.');
		expect(s.of('voice_audio')).toEqual([]);
	});

	it('words without the start word → open nothing', async () => {
		const s = await tableOpen();

		await s.said('The build is green.');

		expect(s.session.isDictating).toBe(false);
	});

	/** One utterance heard word by word, the last word after a pause of its own. */
	const hearWords = async (s: Setup, words: string[], pauseMs: number) => {
		for (const [at] of words.entries()) {
			s.clock.advance(at === words.length - 1 ? pauseMs : 200);
			s.hear(words.slice(0, at + 1).join(' '));
		}

		await s.said(words.join(' '));
	};

	it('a send word said last after a real pause → sends', async () => {
		const s = await dictating();

		await hearWords(s, ['the', 'build', 'is', 'green.', 'Send'], 1200);

		expect(s.session.isDictating).toBe(false);
	});

	it('a send word said last in one breath → text', async () => {
		const s = await dictating();

		await hearWords(s, ['draft', 'a', 'reply,', 'and', 'send.'], 250);

		expect(textOf(s)).toBe('draft a reply, and send.');
	});

	it('words taken as text → not captioned again as heard', async () => {
		const s = await dictating();
		await s.said('The build is green.');
		const before = s.of('turn').length;

		// Omnio repeats what it finished hearing, then starts on the next sentence with nothing yet
		s.omnio.event({ type: 'user_hearing', final: 'The build is green.', nonfinal: '' });
		s.hear('');

		expect(
			s
				.of('turn')
				.slice(before)
				.every((m) => m.heard === ''),
		).toBe(true);
	});
});

describe('OmnioRelay: "stop listening"', () => {
	const paused = async () => {
		const s = await setup();

		await s.said('Stop listening.');
		s.omnio.toolCall('c1', 'stop listening');
		await tick();

		return s;
	};

	it('said → told once that it stopped, and nobody is asked', async () => {
		const s = await paused();

		expect(s.session.view().isPaused).toBe(true);
		expect(resultOf(s, 'c1')).toMatchObject({ done: true, speech: SPOKEN.notListening });
		expect(s.asked).toEqual([]);
	});

	it('what is said after → not shown, not decided, not answered, whichever of words and call lands first', async () => {
		const s = await paused();
		const shown = s.of('turn').length;

		s.hear('show me the admins');
		await s.settle();
		s.omnio.toolCall('c2', 'show me the admins');
		await s.said('show me the admins');
		s.omnio.toolCall('c3', 'show me the admins');
		await tick();
		s.omnio.event({ type: 'message_audio', message_index: 5, audio: 'AAAA' });

		expect(s.asked).toEqual([]);
		expect(s.browser.calls).toEqual([]);
		expect(s.of('turn')).toHaveLength(shown);
		expect(s.of('voice_audio')).toEqual([]);
		expect(resultOf(s, 'c2')).toMatchObject({ done: false, speech: '' });
		expect(resultOf(s, 'c3')).toMatchObject({ done: false, speech: '' });
	});

	it('words right behind it, in the same breath of the line → already for nobody', async () => {
		const s = await setup();

		s.omnio.event({ type: 'user_message', text: 'stop listening' });
		s.omnio.event({ type: 'user_message', text: 'show me the admins' });
		await tick();

		expect(s.asked).toEqual([]);
	});

	it('"listen" → answered, and requests run again', async () => {
		const s = await paused();

		await s.said('show me the admins');
		await s.said('Listen.');
		s.omnio.toolCall('c2', 'listen');
		await tick();

		expect(s.session.view().isPaused).toBeUndefined();
		expect(resultOf(s, 'c2')).toMatchObject({ done: true, speech: SPOKEN.listening });

		await s.said('show me the admins');
		expect(s.asked).toEqual(['show me the admins']);
	});

	it('a call ahead of "listen" → the words are what counts, and it is still told', async () => {
		const s = await paused();

		s.hear('listen');
		s.omnio.toolCall('c2', 'listen');
		expect(s.session.isPaused).toBe(true);
		await s.said('listen');

		expect(s.session.isPaused).toBe(false);
		expect(JSON.stringify(s.told())).toContain(SPOKEN.listening);
	});

	it('typed words meanwhile → still a request; voice off and on → listening', async () => {
		const s = await paused();

		await s.observer.say({ text: 'show me the admins', source: 'typed' });
		expect(s.asked).toEqual(['show me the admins']);

		s.relay.stop('turned off');
		await s.relay.start();
		expect(s.session.isPaused).toBe(false);
	});
});

describe('OmnioRelay: captions', () => {
	it('a reply → carries what Jev picked and how sure it was', async () => {
		const s = await setup();
		await s.said('show me the admins');

		s.omnio.event({ type: 'message_text_end', message_index: 1, text: 'Here they are.' });

		expect(s.of('turn').at(-1)).toMatchObject({
			reply: 'Here they are.',
			heard: 'show me the admins',
			call: expect.stringMatching(/^root\.admins 0\.90/),
		});
	});
});

describe('OmnioRelay: early turns', () => {
	const SAID = 'Show me the admins.';
	const FULL = 'Show me the admins. The new ones.';

	it('settled words that end a sentence → a view opens, and Omnio is told after the screen', async () => {
		const { hear, settle, clock, asked, told, omnio } = await setup();

		hear(SAID);
		clock.advance(SETTLE_MS - 1);
		await tick();
		const before = asked.length;
		await settle();

		expect(before).toBe(0);
		expect(asked).toEqual([SAID]);
		expect(told()).toEqual([{ event: 'workspace_done', request: SAID, speech: 'Here.' }]);
		expect(omnio.sent.findLastIndex((m) => m.type === 'state')).toBeLessThan(
			omnio.sent.findIndex((m) => m.type === 'event'),
		);
	});

	it('the words change → the wait starts again', async () => {
		const { hear, clock, asked, settle } = await setup();

		hear('Show me the.');
		clock.advance(200);
		hear(SAID);
		clock.advance(SETTLE_MS - 1);
		await tick();
		const before = asked.length;
		await settle();

		expect(before).toBe(0);
		expect(asked).toEqual([SAID]);
	});

	it('the finished words heard again after news → nothing runs again, by itself or by a late call', async () => {
		const { relay, omnio, browser, hear, said, settle } = await setup();

		await said('Show me the admins.');
		omnio.toolCall('c1', 'show me the admins');
		await tick();
		hear('Show me the admins.');
		relay.announce('store-front is done');
		hear('Show me the admins.');
		omnio.toolCall('c2', 'show me the admins');
		await tick();
		hear('Show me the admins.');
		await settle();

		expect(browser.calls.filter(({ tool }) => tool === 'users-table')).toHaveLength(1);
		expect(resultOf({ omnio }, 'c2')).toMatchObject({ done: true });
	});

	it('a guess replaced and told by event → the next call ahead is not answered with it', async () => {
		const { omnio, hear, said, settle } = await setup({ pick: pickByWords });
		hear('Show me the admins.');
		await settle();
		await said('Show me the admins and then the overview.');

		hear('Disable Kofi');
		omnio.toolCall('c1', 'Disable Kofi');
		await tick();

		expect(resultOf({ omnio }, 'c1')).toMatchObject({ needs_confirmation: true });
	});

	it('the same final words → no second turn, and the call gets the early outcome', async () => {
		const { hear, settle, said, asked, omnio } = await setup();

		hear(SAID);
		await settle();
		await said('show me the admins');
		omnio.toolCall('c1', 'show me the admins');
		await tick();

		expect(asked).toHaveLength(1);
		expect(resultOf({ omnio }, 'c1')?.done).toBe(true);
	});

	it('final words while it runs → they wait for it, and no event is sent as well', async () => {
		const hold = deferred<void>();
		const { hear, settle, said, asked, told, omnio } = await setup({ jevHold: hold.promise });

		hear(SAID);
		await settle();
		await said(SAID);
		omnio.toolCall('c1', SAID);
		await tick();
		const before = omnio.toolResults().length;
		hold.resolve();
		await tick();

		expect(before).toBe(0);
		expect(asked).toHaveLength(1);
		expect(resultOf({ omnio }, 'c1')?.done).toBe(true);
		expect(told()).toEqual([]);
	});

	it('other final words while it runs → the full request runs, the early one says nothing', async () => {
		const hold = deferred<void>();
		const { hear, settle, said, asked, told, omnio } = await setup({ jevHold: hold.promise });

		hear(SAID);
		await settle();
		await said('Show me the admins in sales.');
		omnio.toolCall('c1', 'Show me the admins in sales.');
		hold.resolve();
		await tick();

		expect(asked).toEqual([SAID, 'Show me the admins in sales.']);
		expect(omnio.toolResults()).toHaveLength(1);
		expect(told()).toEqual([]);
	});

	it('words that move on while it runs → Omnio is not told', async () => {
		const hold = deferred<void>();
		const { hear, settle, told } = await setup({ jevHold: hold.promise });

		hear(SAID);
		await settle();
		hear('Show me the admins. The ones from last week');
		hold.resolve();
		await tick();

		expect(told()).toEqual([]);
	});

	it.each<[string, (s: Setup) => Promise<void> | void]>([
		['no sentence end', (s) => s.hear('show me the admins')],
		[
			'voice stopped before they settled',
			(s) => {
				s.hear(SAID);
				s.relay.stop('turned off');
			},
		],
	])('%s → never early', async (_name, act) => {
		const s = await setup();

		await act(s);
		await s.settle();

		expect(s.asked).toEqual([]);
	});

	it('a start word → never early', async () => {
		const { hear, settle, said, asked } = await setup();
		await said('show me the admins');

		hear('Input, the build is green.');
		await settle();

		expect(asked).toHaveLength(1);
	});

	it('the finished words heard again → never early; the next utterance is', async () => {
		const { hear, settle, said, asked } = await setup();
		await said(SAID);

		hear(SAID);
		await settle();
		const afterRepeat = asked.length;
		hear('Who is the second one?');
		await settle();

		expect(afterRepeat).toBe(1);
		expect(asked).toHaveLength(2);
	});

	it('a wait begun before the final words → never runs on them', async () => {
		const { hear, settle, said, asked } = await setup();

		hear(SAID);
		await said('show me the admins');
		await settle();

		expect(asked).toHaveLength(1);
	});

	it('one per utterance', async () => {
		const { hear, settle, asked } = await setup();

		hear(SAID);
		await settle();
		hear('Show me the admins. Now!');
		await settle();

		expect(asked).toHaveLength(1);
	});

	it('while it runs → the line is busy, so news waits for its reply', async () => {
		const hold = deferred<void>();
		const { hear, settle, relay } = await setup({ jevHold: hold.promise });

		hear(SAID);
		await settle();

		expect(relay.isBusy).toBe(true);
		hold.resolve();
	});

	it('a change to data → decided early, shown only once the final words match; its yes never early', async () => {
		const { hear, settle, said, asked, told, session, omnio } = await setup({ pick: pickByWords });

		hear('Disable Kofi.');
		await settle();
		const pendingEarly = session.state.pending;
		await said('Disable Kofi.');
		omnio.toolCall('c1', 'Disable Kofi.');
		await tick();
		hear('Yes.');
		await settle();

		expect(pendingEarly).toBeNull();
		expect(told()).toEqual([]);
		expect(asked).toHaveLength(1);
		expect(resultOf({ omnio }, 'c1')?.needs_confirmation).toBe(true);
		expect(session.state.pending).not.toBeNull();
	});

	it('a kept decision, other final words → it goes, the full request runs', async () => {
		const { hear, settle, said, asked, session, observer } = await setup({ pick: pickByWords });

		hear('Disable Kofi.');
		await settle();
		await said(SAID);

		expect(asked).toEqual(['Disable Kofi.', SAID]);
		expect(session.state.pending).toBeNull();
		expect(observer.hasKept('t1')).toBe(false);
	});

	it('a kept decision, but the screen moved → decided again', async () => {
		const { hear, settle, said, asked, observer } = await setup({ pick: pickByWords });

		hear('Disable Kofi.');
		await settle();
		await observer.say({ text: 'give me an overview', source: 'typed' });
		await said('Disable Kofi.');

		expect(asked).toHaveLength(3);
	});

	it('a guess Omnio was told about, replaced, no call → Omnio hears the full outcome, one undo for both', async () => {
		const { hear, settle, said, told, session } = await setup();

		hear(SAID);
		await settle();
		await said(FULL);
		await session.perform({ type: 'undo', turnId: null });

		expect(told().map((t) => t.request)).toEqual([SAID, FULL]);
		expect(session.hasHistory).toBe(false);
	});

	it('a guess replaced by another view → folded, so one undo goes back past both', async () => {
		const { hear, settle, said, session } = await setup({ pick: pickByWords });

		hear(SAID);
		await settle();
		await said('Give me an overview.');
		await session.perform({ type: 'undo', turnId: null });

		expect(session.hasHistory).toBe(false);
	});

	it('a call for the full request → carries its outcome, no follow-up as well', async () => {
		const { hear, settle, omnio, told } = await setup();

		hear(SAID);
		await settle();
		omnio.event({ type: 'user_message', text: FULL });
		omnio.toolCall('c1', FULL);
		await tick();

		expect(resultOf({ omnio }, 'c1')).toBeDefined();
		expect(told()).toHaveLength(1);
	});

	it('the same words said again later → a new request', async () => {
		const { hear, settle, said, asked, omnio } = await setup();
		hear(SAID);
		await settle();
		await said(SAID);
		omnio.toolCall('c1', SAID);
		await tick();

		await said(SAID);

		expect(asked).toHaveLength(2);
	});

	it('a click while a call waits for it → the line is freed', async () => {
		const hold = deferred<void>();
		const { hear, settle, said, relay, clock } = await setup({ jevHold: hold.promise });
		hear(SAID);
		await settle();
		await said(SAID);

		relay.clicked('Overview', { done: true, speech: 'Here it is.' });
		hold.resolve();
		await tick();
		clock.advance(PLAYBACK_TAIL_MS);

		expect(relay.isBusy).toBe(false);
	});

	it('the line drops mid-utterance → nothing is left for the next one', async () => {
		const { hear, settle, asked, relay, omnio } = await setup();
		hear(SAID);
		await settle();

		omnio.latest().drop();
		await relay.start();
		hear('Who is the second one?');
		await settle();

		expect(asked).toHaveLength(2);
	});

	it('a call ahead of the final words → runs on its own, nothing left waiting', async () => {
		const { hear, settle, omnio, relay, clock } = await setup();
		hear(SAID);
		await settle();

		omnio.toolCall('c1', SAID);
		await tick();
		clock.advance(PLAYBACK_TAIL_MS);

		expect(resultOf({ omnio }, 'c1')?.done).toBe(true);
		expect(relay.isBusy).toBe(false);
	});
});

const talk = action({
	id: 'send',
	label: 'Send a message',
	tool: 'send-words',
	placement: 'replace',
	params: { text: { type: 'text', verbatim: true, direct: true } },
});

const closeNow = (n: number) =>
	action({
		id: `close_now:${n}`,
		label: `Close task ${n}`,
		tool: 'close-now',
		args: { n },
		exact: { words: [`close task ${n}`], isOnly: true },
	});

describe('OmnioRelay: words for the session on screen', () => {
	/** "overview" is a request; everything else is for the session. */
	const talking = async ({
		jevHold,
		isTaken = true,
		overviewHold,
		takesWords = true,
		messageHoldMs = 0,
	}: {
		jevHold?: Promise<void> | undefined;
		isTaken?: boolean;
		overviewHold?: Promise<void>;
		takesWords?: boolean;
		messageHoldMs?: number;
	} = {}) => {
		const clock = fakeClock();
		const asked: string[] = [];
		// Jev is held only once the session is on screen
		const hold = { jev: undefined as Promise<void> | undefined };
		const made = relayOf(
			{
				ask: async (state) => {
					const request = state.split(REQUEST_MARK)[1] ?? '';

					asked.push(request);
					await hold.jev;

					return {
						action: choose(
							request.includes('overview')
								? 'root.overview'
								: request === 'open it'
									? 'root.session'
									: request.includes('go back')
										? 'builtin.back'
										: 'unsupported',
						),
					};
				},
			},
			clock,
			{ messageHoldMs },
		);
		const { session, omnio, relay } = made;
		const browser = fakeBrowser(session, {
			session: () =>
				view({
					title: 'store-front',
					actions: [...(takesWords ? [talk] : []), closeNow(4), closeNow(5)],
					observed: ['It said: done'],
				}),
			'close-now': ({ n }) => mutation({ status: 'done', speech: `Closed task #${n}.` }),
			'send-words': () =>
				mutation(
					isTaken
						? { status: 'done', speech: 'Sent.' }
						: { status: 'conflict', speech: 'It waits on an answer.' },
				),
			overview: async () => {
				await overviewHold;

				return view({ title: 'Overview' });
			},
		});

		await session.perform({
			type: 'hello',
			manifest: manifestOf(
				{ session: 'view', 'send-words': 'mutation', 'close-now': 'mutation', overview: 'view' },
				[action({ id: 'session', label: 'Open store-front', tool: 'session' }), overview],
			),
		});
		await relay.start();

		const said = async (text: string) => {
			omnio.event({ type: 'user_message', text });
			await tick();
		};

		await said('open it');
		omnio.toolCall('c0', 'open it');
		await tick();
		hold.jev = jevHold;

		return {
			...made,
			clock,
			asked,
			said,
			hear: (nonfinal: string) => omnio.event({ type: 'user_hearing', final: '', nonfinal }),
			settle: async () => {
				clock.advance(SETTLE_MS);
				await tick();
			},
			sent: () => browser.calls.filter((c) => c.tool === 'send-words').map((c) => c.args.text),
			opened: () => browser.calls.filter((c) => c.tool === 'overview').length,
			closed: () => browser.calls.filter((c) => c.tool === 'close-now').length,
			unsent: () => browser.sent.filter((m) => m.type === 'unsent'),
			audio: () => browser.sent.filter((m) => m.type === 'voice_audio').length,
			events: () => omnio.sent.filter((m) => m.type === 'event').map((m) => String(m.content)),
			calls: () => browser.calls.map((c) => c.tool),
			captions: () => browser.sent.flatMap((m) => (m.type === 'turn' ? [m] : [])),
			play: (index: number) =>
				omnio.event({ type: 'message_audio', message_index: index, audio: 'AAAA' }),
		};
	};

	describe('held until the person stops talking', () => {
		const held = async (options: { isTaken?: boolean } = {}) => {
			const made = await talking({ ...options, messageHoldMs: MESSAGE_HOLD_MS });
			const { clock, hear, said, omnio } = made;

			// "Open it" was a while ago
			clock.advance(10_000);

			return {
				...made,
				/** A stretch of speech Omnio cuts while the person goes on, by calling the tool */
				cut: async (text: string) => {
					clock.advance(300);
					hear(text);
					clock.advance(200);
					await said(text);
					omnio.toolCall(`c-${text}`, text);
					await tick();
				},
				pass: async (ms: number) => {
					clock.advance(ms);
					await tick();
				},
			};
		};

		it('one speech cut in four → one message, once they stop, its parts asked about once', async () => {
			const { cut, pass, sent, asked, omnio } = await held();
			const before = asked.length;

			await cut('So when I talk');
			await cut('and go on talking,');
			await cut('it shows the overview');
			await cut('ten times.');
			expect(sent()).toEqual([]);
			await pass(MESSAGE_HOLD_MS - 300);
			expect(sent()).toEqual([]);
			await pass(300);

			expect(sent()).toEqual([
				'So when I talk and go on talking, it shows the overview ten times.',
			]);
			expect(asked).toHaveLength(before + 1);
			expect(resultOf({ omnio }, 'c-ten times.')).toMatchObject({ reason: 'DELIVERED' });
		});

		it('a pause shorter than the hold, then more → one message', async () => {
			const { cut, pass, sent } = await held();

			await cut('Fix the cart totals.');
			await pass(1200);
			await cut('And run the tests.');
			await pass(MESSAGE_HOLD_MS);

			expect(sent()).toEqual(['Fix the cart totals. And run the tests.']);
		});

		it('still talking for longer than the hold, nothing final yet → nothing goes', async () => {
			const { cut, hear, pass, sent } = await held();

			await cut('Fix the cart');

			for (const words of ['totals', 'totals and', 'totals and then', 'totals and then run']) {
				await pass(900);
				hear(words);
			}

			expect(sent()).toEqual([]);
			await cut('totals and then run them');
			await pass(MESSAGE_HOLD_MS);
			expect(sent()).toEqual(['Fix the cart totals and then run them']);
		});

		it('two messages with a longer silence between → two', async () => {
			const { cut, pass, sent } = await held();

			await cut('Fix the cart.');
			await pass(MESSAGE_HOLD_MS);
			await cut('Run the tests.');
			await pass(MESSAGE_HOLD_MS);

			expect(sent()).toEqual(['Fix the cart.', 'Run the tests.']);
		});

		it('a request after a pause → the message goes first, then the request runs at once', async () => {
			const { cut, pass, calls } = await held();

			await cut('Fix the cart.');
			await pass(1200);
			await cut('Show the overview');
			await tick(5);

			expect(calls().filter((tool) => tool !== 'session')).toEqual(['send-words', 'overview']);
		});

		it('voice turned off → what was said goes at once', async () => {
			const { cut, relay, sent } = await held();

			await cut('Fix the cart.');
			relay.stop('turned off');
			await tick();

			expect(sent()).toEqual(['Fix the cart.']);
		});

		it('the session takes no words after all → kept in the box whole, and Omnio is told', async () => {
			const { cut, pass, unsent, events } = await held({ isTaken: false });

			await cut('Fix the cart');
			await cut('totals.');
			await pass(MESSAGE_HOLD_MS);
			await tick(5);

			expect(unsent()).toMatchObject([{ text: 'Fix the cart totals.' }]);
			expect(events().at(-1)).toContain('Your words are in the box');
		});

		it('while they wait → the caption shows all of it, and news waits', async () => {
			const { cut, hear, pass, captions, observer } = await held();

			await cut('Fix the cart');
			expect(captions().at(-1)).toMatchObject({ phase: 'thinking', heard: 'Fix the cart' });
			expect(observer.isTurning).toBe(true);
			await pass(300);
			hear('totals');
			expect(captions().at(-1)).toMatchObject({ phase: 'listening', heard: 'Fix the cart totals' });
			await pass(MESSAGE_HOLD_MS);

			expect(captions().at(-1)).toMatchObject({ phase: 'idle', heard: '' });
			expect(observer.isTurning).toBe(false);
		});
	});

	it('said, then called for → sent once, the call told it was delivered, and nothing is heard back', async () => {
		const { omnio, said, sent, audio, play } = await talking();

		await said('Fix the cart totals.');
		omnio.toolCall('c1', 'fix the cart totals');
		await tick();
		play(7);

		expect(sent()).toEqual(['Fix the cart totals.']);
		expect(resultOf({ omnio }, 'c1')).toMatchObject({
			done: true,
			speech: '',
			reason: 'DELIVERED',
		});
		expect(audio()).toBe(0);
	});

	it('"can I go back?" → it goes back, and whatever Omnio makes of it is not heard; the next answer is', async () => {
		const { omnio, said, session, audio, play, captions } = await talking();

		await said('Give me the overview.');
		omnio.toolCall('c1', 'Give me the overview.');
		await tick();
		await said('Can I go back?');
		play(7);
		omnio.toolCall('c2', 'go back');
		await tick();
		play(8);

		expect(session.state.groups[0]?.panes[0]?.result.title).toBe('store-front');
		expect(resultOf({ omnio }, 'c2')).toMatchObject({ done: true, speech: '', reason: 'SHOWN' });
		expect(audio()).toBe(0);
		expect(captions().at(-1)).toMatchObject({ phase: 'idle', heard: '' });

		await said('Give me the overview.');
		play(9);
		expect(audio()).toBe(1);
	});

	it.each([
		['the same words', 'can I go back', true],
		['its own wording', 'go back', true],
		['the same words, still deciding when they land', 'can I go back', false],
	])(
		'going back called for ahead of the words, in %s → once, and not heard',
		async (_name, request, isDecided) => {
			const { omnio, hear, said, session, audio, play } = await talking();
			const main = () => session.state.groups[0]?.panes[0]?.result.title;

			await said('Give me the overview.');
			omnio.toolCall('c1', 'Give me the overview.');
			await tick();
			hear('Can I go');
			omnio.toolCall('c2', request);

			if (isDecided) {
				await tick();
				expect(main()).toBe('Overview');
			}

			await said('Can I go back?');
			await tick(5);
			play(7);

			expect(main()).toBe('store-front');
			expect(audio()).toBe(0);
		},
	);

	it('gone back with no call for it, then a call ahead of newer words → not answered with it', async () => {
		const { omnio, hear, said } = await talking();
		await said('Give me the overview.');
		omnio.toolCall('c1', 'Give me the overview.');
		await tick();
		await said('Can I go back?');

		hear('Give me the');
		omnio.toolCall('c2', 'Give me the overview');
		await tick();

		expect(resultOf({ omnio }, 'c2')?.reason).not.toBe('SHOWN');
	});

	it.each([
		['the same words', 'Fix the cart totals.'],
		['its own wording', 'Ask the session to repair totals'],
	])(
		'called for ahead of the words, in %s → the person’s own words, once',
		async (_name, request) => {
			const { omnio, hear, said, sent } = await talking();
			hear('Fix the cart');

			omnio.toolCall('c1', request);
			await tick();
			expect(sent()).toEqual([]);
			await said('Fix the cart totals.');
			omnio.toolCall('c2', request);
			await tick();

			expect(sent()).toEqual(['Fix the cart totals.']);
		},
	);

	it('exact words, heard early and called for as well → done once, on the final words, and never sent', async () => {
		const { omnio, hear, settle, said, sent, closed } = await talking();
		hear('Close task 4.');
		await settle();
		omnio.toolCall('c1', 'close task 4');
		await tick();
		expect(closed()).toBe(0);

		await said('Close task 4.');
		omnio.toolCall('c2', 'close task 4');
		await tick(5);

		expect(closed()).toBe(1);
		expect(sent()).toEqual([]);
	});

	it('exact words where nothing takes messages, called for ahead of them → done once, and said once', async () => {
		const { omnio, asked, hear, said, closed, events } = await talking({ takesWords: false });
		const before = asked.length;
		hear('Close task');
		omnio.toolCall('c1', 'close task 4');
		await tick();
		expect(closed()).toBe(0);
		expect(resultOf({ omnio }, 'c1')).toMatchObject({ done: false, reason: 'SUPERSEDED' });

		await said('Close task 4.');

		expect(closed()).toBe(1);
		expect(asked).toHaveLength(before);
		expect(events().filter((each) => each.includes('Closed task #4.'))).toHaveLength(1);
	});

	it.each([true, false])(
		'two in a row, each called for ahead (a pane takes words: %p) → each done and said once',
		async (takesWords) => {
			const { omnio, hear, said, closed, events } = await talking({ takesWords });

			for (const [n, callId] of [
				['4', 'c1'],
				['5', 'c2'],
			] as const) {
				hear('Close task');
				omnio.toolCall(callId, `close task ${n}`);
				await tick();
				expect(resultOf({ omnio }, callId)).toMatchObject({ done: false, reason: 'SUPERSEDED' });
				await said(`Close task ${n}.`);
				await tick(5);
			}

			expect(closed()).toBe(2);
			expect(events().filter((each) => each.includes('Closed task #4.'))).toHaveLength(1);
			expect(events().filter((each) => each.includes('Closed task #5.'))).toHaveLength(1);
		},
	);

	it.each([
		['Close', 'Close task 4.'],
		['Okay', 'Okay, close task 4.'],
	])(
		'the same words again after news, from "%s" on → done and said again',
		async (first, again) => {
			const { omnio, relay, hear, said, closed, events } = await talking({ takesWords: false });

			await said('Close task 4.');
			omnio.toolCall('c1', 'close task 4');
			await tick();
			relay.announce('store-front is done');
			// A person starts with the first words; heard whole at once, it is Omnio repeating them
			hear(first);
			hear(again);
			omnio.toolCall('c2', 'close task 4');
			await tick();
			expect(resultOf({ omnio }, 'c2')).toMatchObject({ done: false, reason: 'SUPERSEDED' });
			await said(again);
			await tick(5);

			expect(closed()).toBe(2);
			expect(events().filter((each) => each.includes('Closed task #4.'))).toHaveLength(1);
		},
	);

	it('the same, the final words landing before the call is answered → still once', async () => {
		const { omnio, hear, said, closed, events } = await talking({ takesWords: false });
		hear('Close task');
		omnio.toolCall('c1', 'close task 4');
		await said('Close task 4.');
		await tick(5);

		expect(closed()).toBe(1);
		expect(events().filter((each) => each.includes('Closed task #4.'))).toHaveLength(1);
	});

	it('exact words in a call with none still coming → Jev decides, so it is never lost in silence', async () => {
		const { omnio, asked, closed } = await talking({ takesWords: false });

		omnio.toolCall('c1', 'close task 4');
		await tick();

		expect(asked.at(-1)).toBe('close task 4');
		expect(closed()).toBe(0);
		expect(resultOf({ omnio }, 'c1')).not.toMatchObject({ reason: 'SUPERSEDED' });
	});

	it('settled words → kept until they are final, then sent once', async () => {
		const { hear, settle, said, sent, asked } = await talking();
		hear('Fix the cart totals.');
		await settle();
		expect(sent()).toEqual([]);

		await said('Fix the cart totals.');

		expect(sent()).toEqual(['Fix the cart totals.']);
		expect(asked.filter((each) => each.includes('cart'))).toHaveLength(1);
	});

	it('newer words while the first still wait for their early turn → both sent, in order', async () => {
		const gate = deferred<void>();
		const { hear, settle, said, sent } = await talking({ jevHold: gate.promise });
		hear('Fix the cart totals.');
		await settle();
		await said('Fix the cart totals.');
		await said('And run the tests.');

		gate.resolve();
		await tick(5);

		expect(sent()).toEqual(['Fix the cart totals.', 'And run the tests.']);
	});

	it.each<[string, (s: Awaited<ReturnType<typeof talking>>) => unknown]>([
		[
			'a click that left the session on screen',
			(s) => s.relay.clicked('x', { done: true, speech: '' }),
		],
		['voice turned off', (s) => s.relay.stop('test')],
	])('words still waiting for their early turn, then %s → sent once', async (_name, happens) => {
		const gate = deferred<void>();
		const s = await talking({ jevHold: gate.promise });
		s.hear('Fix the cart totals.');
		await s.settle();
		await s.said('Fix the cart totals.');

		happens(s);
		gate.resolve();
		await tick(5);

		expect(s.sent()).toEqual(['Fix the cart totals.']);
	});

	it('an early turn already opening a card when voice goes off → opened once', async () => {
		const gate = deferred<void>();
		const { hear, settle, said, relay, opened } = await talking({ overviewHold: gate.promise });
		hear('Give me the overview.');
		await settle();
		await said('Give me the overview.');

		relay.stop('test');
		gate.resolve();
		await tick(5);

		expect(opened()).toBe(1);
	});

	it('the same, and the click opened another card → not sent there: the words come back', async () => {
		const gate = deferred<void>();
		const { hear, settle, said, session, relay, sent, unsent, events } = await talking({
			jevHold: gate.promise,
		});
		hear('Fix the cart totals.');
		await settle();
		await said('Fix the cart totals.');

		await session.perform({
			type: 'execute',
			action: overview,
			paneId: null,
			resultId: null,
			args: {},
			turnId: null,
			source: 'click',
		});
		relay.clicked('Overview', { done: true, speech: '' });
		gate.resolve();
		await tick(5);

		expect(sent()).toEqual([]);
		expect(unsent()).toMatchObject([{ text: 'Fix the cart totals.' }]);
		expect(events().some((each) => each.includes('kept in the box'))).toBe(true);
	});

	it('the first of two delivered once the second is heard → the second’s answer is not muted', async () => {
		const gate = deferred<void>();
		const { said, sent, audio, play } = await talking({ jevHold: gate.promise });
		await said('Fix the cart totals.');
		await said('give me the overview');

		gate.resolve();
		await tick(5);
		play(9);

		expect(sent()).toEqual(['Fix the cart totals.']);
		expect(audio()).toBe(1);
	});

	it('after a delivery → new words lift the silence, and news is heard', async () => {
		const { relay, said, hear, audio, play } = await talking();
		await said('Fix the cart totals.');
		play(7);
		expect(audio()).toBe(0);

		hear('give me');
		play(8);
		expect(audio()).toBe(1);

		await said('And run the tests.');
		relay.announce('store-front says it is fixed');
		play(9);
		expect(audio()).toBe(2);
	});

	it('words delivered → its answer waits only a moment, not a whole reply', async () => {
		const { relay, clock, said, omnio } = await talking();
		omnio.toolCall('c1', 'fix the cart totals');
		await said('Fix the cart totals.');

		expect(relay.isBusy).toBe(true);
		clock.advance(DELIVERED_WAIT_MS);
		expect(relay.isBusy).toBe(false);
	});

	it('the session answers a delivery → its line is sent whole, and heard', async () => {
		const { relay, said, events, audio, play } = await talking();
		await said('Fix the cart totals.');

		relay.sayLine('Fixed the totals. Should I push it?');
		play(7);

		expect(events().at(-1)).toBe('The session says: Fixed the totals. Should I push it?');
		expect(audio()).toBe(1);
	});

	it('refused after a call ahead of it was told nothing → Omnio hears why', async () => {
		const { omnio, hear, said, events } = await talking({ isTaken: false });
		hear('Fix the cart');
		omnio.toolCall('c1', 'repair the totals');
		await tick();

		await said('Fix the cart totals.');

		expect(events().filter((each) => each.includes('It waits on an answer.'))).toHaveLength(1);
	});

	it('the screen for Omnio → carries what went on in the session', async () => {
		const { omnio } = await talking();
		const states = omnio.sent.filter((m) => m.type === 'state');

		expect(String(states.at(-1)?.content)).toContain('It said: done');
		expect(JSON.stringify(resultOf({ omnio }, 'c0'))).toContain('It said: done');
		expect(String(omnio.creates[0]?.body.instructions)).toContain('DELIVERED');
		expect(String(omnio.creates[0]?.body.instructions)).toContain('The session says:');
	});
});
