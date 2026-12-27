import { describe, expect, it } from 'bun:test';
import {
	CLOSE_CODE,
	type ClientMessage,
	MIN_SUPPORTED_PROTOCOL,
	PROTOCOL_VERSION,
} from '../shared/os-protocol.js';
import {
	brokenResultRequestId,
	dispatch,
	FIELD_WAIT_MS,
	isSupportedProtocol,
	VOICE_FAILED_MESSAGE,
} from './client-dispatch.js';
import { createLiveSession } from './live-session.js';
import { centreOf } from './rules/workspace-rules.js';
import { SPOKEN } from './session/outcome.js';
import {
	action,
	fakeBrowser,
	fakeClock,
	fakeJev,
	fakeOmnio,
	manifestOf,
	mutation,
	quietHaiku,
	tick,
	until,
	view,
} from './test-support.js';

const admins = action({ id: 'admins', label: 'Show me the admins', tool: 'users-table' });
const message = action({
	id: 'message',
	label: 'Message the team',
	tool: 'post-message',
	placement: 'replace',
	params: { text: { type: 'text', verbatim: true, dictate: true } },
});
const rename = action({
	id: 'rename',
	label: 'Rename Kofi',
	tool: 'users-table',
	placement: 'replace',
	params: { name: { type: 'text' } },
	suggest: true,
});

const setup = ({ sonioxKey = 'key' as string | null, canTalk = true } = {}) => {
	const clock = fakeClock();
	const omnio = fakeOmnio();
	const jev = fakeJev('root.admins');
	const live = createLiveSession('s1', {
		jev,
		haiku: quietHaiku,
		readSonioxKey: () => sonioxKey,
		canTalk: () => canTalk,
		...(canTalk ? {} : { clock }),
		transport: omnio.transport,
	});
	const browser = fakeBrowser(live.session, {
		'users-table': () => view({ title: 'Admins', actions: [message, rename] }),
		'post-message': () => mutation({ status: 'done', speech: 'Sent.' }),
	});
	const closes: number[] = [];
	let looks = 0;
	const screens: boolean[] = [];
	const send = (sent: ClientMessage) =>
		dispatch(
			{
				live,
				close: (code) => closes.push(code),
				onSeen: () => {
					looks += 1;
				},
				onScreen: (isOn) => screens.push(isOn),
			},
			sent,
		);
	const hello = () =>
		send({
			type: 'hello',
			protocolVersion: PROTOCOL_VERSION,
			manifest: manifestOf({ 'users-table': 'view', 'post-message': 'mutation' }, [admins]),
		});

	const voiceOn = async () => {
		const started = send({ type: 'voice', on: true });

		await until(() => omnio.sockets.length > 0);
		omnio.latest().open();
		await started;
	};

	const showAdmins = async () => {
		await send({ type: 'say', text: 'show me the admins', source: 'typed' });
		const [pane] = centreOf(live.session.state);

		if (!pane) {
			throw new Error('nothing opened');
		}

		return pane;
	};

	return {
		live,
		omnio,
		jev,
		browser,
		closes,
		looks: () => looks,
		screens,
		send,
		hello,
		voiceOn,
		showAdmins,
		clock,
	};
};

describe('isSupportedProtocol', () => {
	it.each<[string, number, boolean]>([
		['the current version → accepted', PROTOCOL_VERSION, true],
		['the oldest supported → accepted', MIN_SUPPORTED_PROTOCOL, true],
		['older than that → refused', MIN_SUPPORTED_PROTOCOL - 1, false],
		['newer than the server → refused', PROTOCOL_VERSION + 1, false],
	])('%s', (_name, version, supported) => {
		expect(isSupportedProtocol(version)).toBe(supported);
	});
});

describe('brokenResultRequestId', () => {
	it.each<[string, unknown, string | null]>([
		['a tool_result with an id → that id', { type: 'tool_result', requestId: 'q1' }, 'q1'],
		['a tool_result with a numeric id → none', { type: 'tool_result', requestId: 1 }, null],
		['another message type → none', { type: 'say', requestId: 'q1' }, null],
		['not JSON (null) → none', null, null],
		['a string → none', 'tool_result', null],
	])('%s', (_name, frame, id) => {
		expect(brokenResultRequestId(frame)).toBe(id);
	});
});

describe('dispatch', () => {
	it('a hello from an old page → told why, and its socket closed for a reload', async () => {
		const { send, browser, closes } = setup();

		await send({
			type: 'hello',
			protocolVersion: PROTOCOL_VERSION + 1,
			manifest: manifestOf({}, []),
		});

		expect(browser.sent).toMatchObject([{ type: 'error', code: 'PROTOCOL_MISMATCH' }]);
		expect(closes).toEqual([CLOSE_CODE.OUTDATED]);
	});

	it('typed words, voice off → decided here', async () => {
		const { hello, showAdmins, omnio } = setup();
		await hello();

		expect((await showAdmins()).result.title).toBe('Admins');
		expect(omnio.sent).toEqual([]);
	});

	it('typed words, voice on → Omnio hears them and nothing is decided twice', async () => {
		const { hello, voiceOn, send, omnio, jev } = setup();
		await hello();
		await voiceOn();

		await send({ type: 'say', text: 'show me the admins', source: 'typed' });

		expect(omnio.sent.find((m) => m.type === 'user_text')).toMatchObject({
			text: 'show me the admins',
		});
		expect(jev.asked).toEqual([]);
	});

	it('a click, voice on → runs, shows as a turn, and Omnio hears what happened', async () => {
		const { hello, voiceOn, showAdmins, send, omnio, browser } = setup();
		await hello();
		await showAdmins();
		await voiceOn();
		const before = omnio.sent.length;

		await send({ type: 'undo' });

		expect(browser.sent.findLast((m) => m.type === 'turn')).toMatchObject({
			phase: 'speaking',
			heard: 'Undo',
			via: 'click',
		});
		expect(omnio.sent.slice(before).some((m) => m.type !== 'state')).toBe(true);
	});

	it('voice with no Soniox key → an error naming the key, never a dead mic', async () => {
		const { hello, send, browser } = setup({ sonioxKey: null });
		await hello();

		await send({ type: 'voice', on: true });

		expect(browser.sent.at(-1)).toEqual({
			type: 'voice_status',
			status: 'error',
			message: SPOKEN.keyProblem({ provider: 'Soniox', problem: 'missing' }),
			isKeyProblem: true,
		});
	});

	it('voice that fails to open → plain words, the reason only in the log', async () => {
		const { hello, send, browser, omnio } = setup();
		await hello();
		omnio.holdCreates(Promise.reject(new Error('HTTP 500 from upstream')));

		await send({ type: 'voice', on: true });

		expect(browser.sent.at(-1)).toMatchObject({ status: 'error', message: VOICE_FAILED_MESSAGE });
	});

	const statuses = (sent: { type: string; status?: string }[]) =>
		sent.flatMap((m) => (m.type === 'voice_status' ? [m.status] : []));

	it('a page back while the line is still open → told it is on, by its hello and by asking again', async () => {
		const { hello, voiceOn, send, browser, omnio } = setup();
		await hello();
		await voiceOn();
		const before = browser.sent.length;

		await hello();
		await send({ type: 'voice', on: true });

		expect(statuses(browser.sent.slice(before))).toEqual(['on', 'on']);
		expect(omnio.sockets).toHaveLength(1);
	});

	it('a page back while the line is still opening → "connecting", never "on" before it is', async () => {
		const { hello, send, browser, omnio } = setup();
		await hello();
		const started = send({ type: 'voice', on: true });
		await until(() => omnio.sockets.length > 0);
		await hello();
		const early = statuses(browser.sent);

		omnio.latest().open();
		await started;

		expect(early).toEqual(['connecting', 'connecting']);
		expect(statuses(browser.sent).at(-1)).toBe('on');
	});

	it('a hello with voice off → nothing said about voice', async () => {
		const { hello, browser } = setup();

		await hello();

		expect(statuses(browser.sent)).toEqual([]);
	});

	it('voice off → the line hangs up', async () => {
		const { hello, voiceOn, send, omnio, live } = setup();
		await hello();
		await voiceOn();

		await send({ type: 'voice', on: false });

		expect(live.relay.isOn).toBe(false);
		expect(omnio.latest().isClosed).toBe(true);
	});

	const dictating = async (made: ReturnType<typeof setup>) => {
		await made.hello();
		const pane = await made.showAdmins();

		await made.send({
			type: 'run_action',
			paneId: pane.id,
			resultId: pane.resultId,
			actionId: 'message',
		});
	};

	it('typed words while dictating, voice on → text for the field, not for Omnio', async () => {
		const made = setup();
		await dictating(made);
		await made.voiceOn();

		await made.send({ type: 'say', text: 'The build is green.', source: 'typed' });

		expect(made.live.session.view().capture?.text).toBe('The build is green.');
		expect(made.omnio.sent.some((m) => m.type === 'user_text')).toBe(false);
	});

	it('a dictation edited, then sent → its action runs with the edited text', async () => {
		const made = setup();
		await dictating(made);

		await made.send({ type: 'dictation', op: 'set', text: 'The build is red.' });
		await made.send({ type: 'dictation', op: 'send' });

		expect(made.browser.calls).toContainEqual({
			tool: 'post-message',
			args: { text: 'The build is red.' },
		});
		expect(made.live.session.view().capture ?? null).toBeNull();
	});

	it('a dictation cancelled → nothing runs, the field closes', async () => {
		const made = setup();
		await dictating(made);
		const calls = made.browser.calls.length;

		await made.send({ type: 'dictation', op: 'cancel' });

		expect(made.browser.calls).toHaveLength(calls);
		expect(made.live.session.isDictating).toBe(false);
	});

	it('a chip nobody offers now → refused as stale, nothing asked', async () => {
		const { hello, send, browser, jev } = setup();
		await hello();

		await send({ type: 'run_suggestion', key: 'p1.gone', stamp: 'x' });

		expect(browser.sent.at(-1)).toMatchObject({ type: 'turn', reply: SPOKEN.staleClick });
		expect(jev.asked).toEqual([]);
	});

	it('the tab looked at → said on, nothing on screen changes', async () => {
		const { hello, send, looks, browser } = setup();
		await hello();
		const before = browser.sent.length;

		await send({ type: 'seen' });

		expect(looks()).toBe(1);
		expect(browser.sent).toHaveLength(before);
	});
});

describe('the page on its device’s screen', () => {
	it('said on, both ways; news still goes where the person looked last', async () => {
		const { hello, send, looks, screens } = setup();
		await hello();

		await send({ type: 'on_screen', on: true });
		await send({ type: 'on_screen', on: false });

		expect(screens).toEqual([true, false]);
		expect(looks()).toBe(0);
	});
});

describe('voice the mic turned on, every key set', () => {
	const open = async () => {
		const tab = setup();

		await tab.hello();
		const pane = await tab.showAdmins();

		const micOn = async () => {
			const started = tab.send({ type: 'voice', on: true, isForDictation: true });

			await tick(5);
			expect(tab.omnio.sockets).toEqual([]);
			await tab.send({
				type: 'run_action',
				paneId: pane.id,
				resultId: pane.resultId,
				actionId: 'message',
			});
			await until(() => tab.omnio.sockets.length > 0);
			tab.omnio.latest().open();
			await started;
		};

		return { ...tab, micOn };
	};

	it('words heard once the message is gone → asked of nobody, never sent', async () => {
		const tab = await open();

		await tab.micOn();
		const asked = tab.jev.asked.length;

		tab.omnio.event({ type: 'user_message', text: 'the build is green' });
		await until(() => tab.live.session.view().capture?.text.includes('green') ?? false);
		await tab.send({ type: 'dictation', op: 'send' });
		await tab.live.observer.say({ text: 'and now lunch', source: 'transcript' });

		expect(tab.live.relay.isOn).toBe(false);
		expect(tab.jev.asked).toHaveLength(asked);
		expect(tab.browser.calls.filter((call) => call.tool === 'post-message')).toHaveLength(1);
	});

	it('typed words meanwhile, and voice turned on to talk after → requests again', async () => {
		const tab = await open();

		await tab.micOn();
		await tab.send({ type: 'dictation', op: 'cancel' });
		const asked = tab.jev.asked.length;

		await tab.send({ type: 'say', text: 'show me the admins', source: 'typed' });
		expect(tab.jev.asked).toHaveLength(asked + 1);

		await tab.voiceOn();
		expect(tab.live.relay.canTalk).toBe(true);
	});
});

describe('only words written down (a voice key is missing)', () => {
	const statuses = ({ browser }: ReturnType<typeof setup>) =>
		browser.sent.flatMap((m) => (m.type === 'voice_status' ? [m.status] : []));

	// The admins opened by a click: words cannot.
	const open = async () => {
		const tab = setup({ canTalk: false });

		await tab.hello();
		await tab.send({
			type: 'run_suggestion',
			...(({ key, stamp }) => ({ key, stamp }))(tab.live.session.view().suggestions[0]!),
		});
		const [pane] = centreOf(tab.live.session.state);

		const clickMic = () =>
			tab.send({
				type: 'run_action',
				paneId: pane?.id ?? '',
				resultId: pane?.resultId ?? '',
				actionId: 'message',
			});

		return { ...tab, clickMic };
	};

	it('typed words → refused with what is needed; no provider is asked', async () => {
		const tab = await open();

		await tab.send({ type: 'say', text: 'show me the admins', source: 'typed' });

		expect(tab.browser.sent.findLast((m) => m.type === 'turn')).toMatchObject({
			reply: SPOKEN.needsKeys,
			call: '',
		});
		expect(tab.jev.asked).toEqual([]);
	});

	it('voice asked for with nothing to write into → refused, no line opened', async () => {
		const tab = await open();

		const asked = tab.send({ type: 'voice', on: true });

		await tick(5);
		tab.clock.advance(FIELD_WAIT_MS);
		await asked;

		expect(tab.omnio.creates).toEqual([]);
		expect(tab.browser.sent.at(-1)).toEqual({
			type: 'voice_status',
			status: 'error',
			message: SPOKEN.voiceNotStarted,
			isKeyProblem: true,
		});
	});

	it('voice asked for just before the mic’s field opens → it waits for the field, then listens', async () => {
		const tab = await open();
		const asked = tab.voiceOn();

		await tick(5);
		expect(tab.omnio.creates).toEqual([]);
		await tab.clickMic();
		await asked;

		expect(tab.live.relay.isOn).toBe(true);
		expect(statuses(tab)).not.toContain('error');
	});

	it('the mic clicked and voice asked for at once → the words land in the field, unanswered', async () => {
		const tab = await open();
		const clicked = tab.clickMic();

		await Promise.all([clicked, tab.voiceOn()]);
		tab.omnio.event({ type: 'user_message', text: 'the build is green' });
		await until(() => tab.live.session.view().capture?.text.includes('green') ?? false);
		tab.omnio.event({ type: 'message_audio', message_index: 0, audio: 'AAAA' });

		expect(tab.browser.sent.some((m) => m.type === 'voice_audio')).toBe(false);
		expect(tab.jev.asked).toEqual([]);
	});

	it('the message sent by voice → the line hangs up on its own, and what follows asks nobody', async () => {
		const tab = await open();

		await Promise.all([tab.clickMic(), tab.voiceOn()]);
		tab.omnio.event({ type: 'user_message', text: 'the build is green' });
		await until(() => tab.live.session.view().capture?.text.includes('green') ?? false);
		await tab.send({ type: 'dictation', op: 'send' });

		expect(tab.live.relay.isOn).toBe(false);
		expect(tab.omnio.latest().isClosed).toBe(true);
		expect(statuses(tab).at(-1)).toBe('off');
		tab.omnio.event({ type: 'user_message', text: 'show me the admins' });
		await tick(5);
		expect(tab.jev.asked).toEqual([]);
	});

	it('“send” said, more words right behind it on the same line → they ask nobody', async () => {
		const tab = await open();

		await Promise.all([tab.clickMic(), tab.voiceOn()]);
		tab.omnio.event({ type: 'user_message', text: 'the build is green' });
		await until(() => tab.live.session.view().capture?.text.includes('green') ?? false);
		tab.omnio.event({ type: 'user_message', text: 'Send.' });
		tab.omnio.event({ type: 'user_message', text: 'show me the admins' });
		await until(() => !tab.live.relay.isOn);
		await tick(5);

		expect(tab.live.session.view().capture).toBeNull();
		expect(tab.jev.asked).toEqual([]);
	});

	it('the line is told nothing of what is on screen', async () => {
		const tab = await open();

		await Promise.all([tab.clickMic(), tab.voiceOn()]);

		expect(JSON.stringify(tab.omnio.creates)).not.toContain('Admins');
		expect(tab.omnio.sent.filter((m) => m.type === 'state')).toEqual([]);
	});

	it('cancelled while the line is still opening → it never stays on', async () => {
		const tab = await open();
		const { promise, resolve } = Promise.withResolvers<void>();

		tab.omnio.holdCreates(promise);
		const started = Promise.all([tab.clickMic(), tab.send({ type: 'voice', on: true })]);

		await until(() => tab.omnio.creates.length > 0);
		await tab.send({ type: 'dictation', op: 'cancel' });
		resolve();
		await started;
		await tab.live.relay.whenEnded();

		expect(tab.live.relay.isOn).toBe(false);
		expect(tab.omnio.sockets.every((socket) => socket.isClosed)).toBe(true);
	});

	it('with voice on for a dictation, a click elsewhere → Omnio is told nothing', async () => {
		const tab = await open();

		await Promise.all([tab.clickMic(), tab.voiceOn()]);
		// Clicked while the field is still open, so the line is too.
		tab.live.relay.clicked('Show me the admins', { done: true, speech: 'Here.' });

		expect(tab.live.relay.isOn).toBe(true);
		expect(tab.omnio.sent.filter((m) => m.type === 'event')).toEqual([]);
	});
});
