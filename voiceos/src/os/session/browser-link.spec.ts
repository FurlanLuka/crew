import { describe, expect, it } from 'bun:test';
import type { ServerMessage } from '../../shared/os-protocol.js';
import type { Clock } from '../clock.js';
import { BrowserLink } from './browser-link.js';
import { fakeClock, view } from '../test-support.js';

const linkWith = (timeoutMs = 50, clock?: Clock) => {
	const link = new BrowserLink({ timeoutMs, ...(clock ? { clock } : {}) });
	const sent: ServerMessage[] = [];
	link.connect((m) => sent.push(m));

	return {
		link,
		sent,
		requestId: () => (sent.at(-1) as Extract<ServerMessage, { type: 'run_tool' }>).requestId,
	};
};

const ask = (link: BrowserLink, deadline?: number) =>
	link.run({
		tool: 'users-table',
		args: { role: 'admin' },
		resultId: 'r1',
		turnId: 't1',
		...(deadline !== undefined ? { deadline } : {}),
	});

const reply = (requestId: string) =>
	({ type: 'tool_result', requestId, outcome: { ok: true, result: view() } }) as const;

describe('BrowserLink', () => {
	it('a reply → the result, matched by request id', async () => {
		const { link, sent, requestId } = linkWith();
		const pending = ask(link);

		const accepted = link.receive(reply(requestId()));

		expect(accepted).toBe(true);
		expect((await pending).ok).toBe(true);
		expect(sent[0]).toMatchObject({
			type: 'run_tool',
			tool: 'users-table',
			resultId: 'r1',
			turnId: 't1',
		});
	});

	it('no reply in time → TIMEOUT; the late reply that follows is dropped, not applied', async () => {
		const { link, requestId } = linkWith(20);
		const pending = ask(link);
		const id = requestId();

		const outcome = await pending;
		const accepted = link.receive(reply(id));

		expect(outcome).toMatchObject({ ok: false, code: 'TIMEOUT' });
		expect(accepted).toBe(false);
	});

	it('the browser disconnects mid-run → LINK_CLOSED at once, not after the timeout', async () => {
		const { link } = linkWith(10_000);
		const pending = ask(link);
		const started = Date.now();

		link.disconnect();
		const outcome = await pending;

		expect(outcome).toMatchObject({ ok: false, code: 'LINK_CLOSED' });
		expect(Date.now() - started).toBeLessThan(100);
	});

	it('a newer socket connects → requests on the old one fail; new runs go to the new socket', async () => {
		const { link } = linkWith(10_000);
		const pending = ask(link);
		const second: ServerMessage[] = [];

		link.connect((m) => second.push(m));
		void ask(link);

		expect(await pending).toMatchObject({ ok: false, code: 'LINK_CLOSED' });
		expect(second).toHaveLength(1);
	});

	it('nothing connected → LINK_CLOSED without sending', async () => {
		const link = new BrowserLink();

		expect(await ask(link)).toMatchObject({ ok: false, code: 'LINK_CLOSED' });
	});
});

describe('BrowserLink: fail', () => {
	it('a request whose reply could not be read → fails at once with that code; a reply after it is dropped', async () => {
		const { link, requestId } = linkWith(10_000);
		const pending = ask(link);
		const id = requestId();

		const failed = link.fail(id, 'LOAD_FAILED');
		const outcome = await pending;

		expect(failed).toBe(true);
		expect(outcome).toMatchObject({ ok: false, code: 'LOAD_FAILED' });
		expect(link.receive(reply(id))).toBe(false);
	});

	it('an id nothing waits under → false, nothing else changes', async () => {
		const { link, requestId } = linkWith(10_000);
		const pending = ask(link);

		expect(link.fail('q-unknown', 'LOAD_FAILED')).toBe(false);
		expect(link.receive(reply(requestId()))).toBe(true);
		expect((await pending).ok).toBe(true);
	});
});

describe('BrowserLink: deadline', () => {
	it('a turn already out of time → DEADLINE_PASSED and nothing is sent, so a write never lands late', async () => {
		const clock = fakeClock();
		const { link, sent } = linkWith(10_000, clock);

		const outcome = await ask(link, clock.now() - 1);

		expect(outcome).toMatchObject({ ok: false, code: 'DEADLINE_PASSED' });
		expect(sent).toEqual([]);
	});

	it("a turn with less time left than the link's timeout → the run's budget is clipped to the deadline", async () => {
		const clock = fakeClock();
		const { link } = linkWith(10_000, clock);

		const pending = ask(link, clock.now() + 15);

		clock.advance(15);
		const outcome = await pending;

		expect(outcome).toMatchObject({
			ok: false,
			code: 'TIMEOUT',
			message: 'users-table took longer than 15ms',
		});
	});
});
