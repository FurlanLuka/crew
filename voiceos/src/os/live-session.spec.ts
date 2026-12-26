import { describe, expect, it } from 'bun:test';
import type { ServerMessage } from '../shared/os-protocol.js';
import { createLiveSession } from './live-session.js';
import { action, fakeJev, fakeOmnio, manifestOf, quietHaiku, tick, until } from './test-support.js';

const admins = action({ id: 'admins', label: 'Show me the admins', tool: 'users-table' });

const setup = async () => {
	const omnio = fakeOmnio();
	const sent: ServerMessage[] = [];
	const live = createLiveSession('s1', {
		jev: fakeJev('root.admins'),
		haiku: quietHaiku,
		readSonioxKey: () => 'key',
		canTalk: () => true,
		transport: omnio.transport,
	});

	live.attach((message) => sent.push(message));
	const started = live.relay.start();

	await until(() => omnio.sockets.length > 0);
	omnio.latest().open();
	await started;
	await live.session.perform({
		type: 'hello',
		manifest: manifestOf({ 'users-table': 'view' }, [admins]),
	});

	return { ...live, omnio, sent };
};

describe('createLiveSession', () => {
	it('voice on and the screen changes → the new screen is told to Omnio', async () => {
		const { omnio } = await setup();

		expect(omnio.sent.some((m) => m.type === 'state' && m.name === 'workspace')).toBe(true);
	});

	it('disposed → voice ends, news is never said, a pending run fails, nothing more is told', async () => {
		const { session, relay, announcer, omnio, sent, dispose } = await setup();
		// The browser never answers this run: only dispose can end it.
		const opening = session.perform({
			type: 'execute',
			action: admins,
			paneId: null,
			resultId: null,
			args: {},
			turnId: 't1',
			source: 'typed',
		});

		await until(() => sent.some((m) => m.type === 'run_tool'));
		const toldBefore = omnio.sent.filter((m) => m.type === 'state').length;

		dispose('idle');
		announcer.announce({ id: 'a1', text: 'News', priority: 'normal' });
		const outcome = await opening;

		await tick(20);

		expect(relay.isOn).toBe(false);
		expect(omnio.latest().isClosed).toBe(true);
		expect(outcome).toMatchObject({ status: 'refused' });
		expect(omnio.sent.filter((m) => m.type === 'state')).toHaveLength(toldBefore);
		expect(sent.some((m) => m.type === 'announce')).toBe(false);
	});
});
