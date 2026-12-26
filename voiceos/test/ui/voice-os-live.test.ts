// Voice in Chat without a click: it turns on as the tab opens (unless turned off in this
// browser), says once when the browser keeps the mic shut, and the turn line shows the words as they
// are heard, then thought over, then answered.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { FRONT, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	registerHarness,
	sessionIdOf,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const PHONE = { width: 390, height: 844 };

const voiceSent = () => h.os.received.filter((message) => message.type === 'voice');

const voiceIs = (page: Page, status: string) =>
	bigCard(page).locator(`.os-voice[data-voice="${status}"]`).waitFor({ timeout: 5000 });

const turnLine = (page: Page) => bigCard(page).locator('.os-turn');

// iOS Safari without a tap, or a permission said no to: the mic never opens.
const refuseMic = (page: Page) =>
	page.addInitScript(() => {
		navigator.mediaDevices.getUserMedia = () =>
			Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
	});

describe('voice on as the tab opens', () => {
	useFreshServer('test');

	it('opening the tab turns voice on, with no click', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		expect(voiceSent()).toEqual([{ type: 'voice', on: true }]);
		await context.close();
	});

	it('turned off, it stays off across a reload; turned on again, a reload starts it again', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const button = bigCard(page).locator('.os-composer .os-voice');

		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		await button.click();
		await voiceIs(page, 'off');
		expect(await page.evaluate(() => localStorage.getItem('voiceos.os.voice'))).toBe('off');

		await page.reload();
		await waitForTitle(page, FRONT);
		await waitUntil(() => h.os.received.filter((each) => each.type === 'hello').length >= 2);
		await Bun.sleep(400);
		expect(await button.getAttribute('data-voice')).toBe('off');
		expect(voiceSent()).toEqual([
			{ type: 'voice', on: true },
			{ type: 'voice', on: false },
		]);

		await button.click();
		await voiceIs(page, 'on');
		expect(await page.evaluate(() => localStorage.getItem('voiceos.os.voice'))).toBeNull();
		await page.reload();
		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		await context.close();
	});

	it('a reload with voice on → voice is on in the new page too, on the line it had', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		await page.reload();
		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		await h.os.speak('open all tasks');
		await waitForTitle(page, 'All tasks');
		await context.close();
	});

	it('leaving the tab turns voice off; coming back turns it on again', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		await page.getByRole('button', { name: 'crew Chat' }).click();
		await page.locator('.launch-choice', { hasText: 'Chat' }).waitFor({ timeout: 5000 });
		await waitUntil(() => voiceSent().length === 2);
		await page.locator('.launch-choice', { hasText: 'Chat' }).click();
		await voiceIs(page, 'on');
		expect(voiceSent()).toEqual([
			{ type: 'voice', on: true },
			{ type: 'voice', on: false },
			{ type: 'voice', on: true },
		]);
		await context.close();
	});

	it('a browser that keeps the mic shut → one line to tap the mic, its reason, and no retry', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, undefined, h.server, refuseMic);

		await waitForTitle(page, FRONT);
		const hint = page.locator('.os-voice-hint');

		await hint.waitFor({ timeout: 5000 });
		expect(await hint.innerText()).toContain('Tap the mic to start voice');
		expect(await hint.innerText()).toContain('Microphone access was refused.');
		await Bun.sleep(800);
		expect(await page.locator('.os-voice-hint').count()).toBe(1);
		expect(await page.locator('.os-conn.crit').count()).toBe(1);
		expect(voiceSent()).toEqual([
			{ type: 'voice', on: true },
			{ type: 'voice', on: false },
		]);
		await context.close();
	});

	it('the browser takes the mic while the page is away → coming back opens it again, voice stays on', async () => {
		const { context, page } = await open(
			`/chat/session/${FRONT}`,
			undefined,
			h.server,
			(each: Page) =>
				each.addInitScript(() => {
					const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
					const streams: MediaStream[] = [];

					Object.assign(window, { micStreams: streams });
					navigator.mediaDevices.getUserMedia = async (asked) => {
						const stream = await real(asked);

						streams.push(stream);

						return stream;
					};
				}),
		);
		const opened = () =>
			page.evaluate(() => (window as unknown as { micStreams: MediaStream[] }).micStreams.length);
		const look = (state: 'hidden' | 'visible') =>
			page.evaluate((to) => {
				Object.defineProperty(document, 'visibilityState', { value: to, configurable: true });
				document.dispatchEvent(new Event('visibilitychange'));
			}, state);

		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		expect(await opened()).toBe(1);
		await look('hidden');
		await page.evaluate(() => {
			const [track] = (
				window as unknown as { micStreams: MediaStream[] }
			).micStreams[0]!.getTracks();

			track!.stop();
			track!.dispatchEvent(new Event('ended'));
		});
		expect(await opened()).toBe(1);
		await look('visible');
		await page.waitForFunction(
			() => (window as unknown as { micStreams: MediaStream[] }).micStreams.length === 2,
			undefined,
			{ timeout: 5000 },
		);
		await voiceIs(page, 'on');
		expect(voiceSent()).toEqual([{ type: 'voice', on: true }]);
		await context.close();
	});

	it('voice cannot start → one line with its sentence, and no word of tapping the mic', async () => {
		h.os.switches.isVoiceDown = true;
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		const line = page.locator('.os-conn.crit');

		await line.waitFor({ timeout: 5000 });
		expect(await line.innerText()).toContain("Voice couldn't start");
		expect(await line.count()).toBe(1);
		expect(await page.locator('.os-voice-hint').count()).toBe(0);
		await context.close();
	});
});

describe('"stop listening"', () => {
	useFreshServer('test');

	it('said → the button and box say so and nothing said is sent; "listen", said or clicked, goes on', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const button = bigCard(page).locator('.os-composer .os-voice');
		const box = bigCard(page).locator('.os-box textarea');
		const calls = () => h.os.received.filter((message) => message.type === 'tool_result').length;

		await waitForTitle(page, FRONT);
		await voiceIs(page, 'on');
		await h.os.speak('Stop listening.');
		await voiceIs(page, 'paused');
		expect(await box.getAttribute('placeholder')).toContain('not listening, say “listen”');

		const before = calls();

		await h.os.speak('Are you coming to lunch?');
		await Bun.sleep(300);
		expect(calls()).toBe(before);
		expect(await turnLine(page).innerText()).not.toContain('lunch');

		await h.os.speak('Listen.');
		await voiceIs(page, 'on');

		await h.os.speak('Stop listening.');
		await voiceIs(page, 'paused');
		await button.click();
		await voiceIs(page, 'on');
		expect(voiceSent()).toEqual([{ type: 'voice', on: true }]);
		await context.close();
	});
});

describe('the words as they are heard', () => {
	useFreshServer('test');

	it('listening words show live and grow in place, then the words thought over, then heard → reply', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		const sessionId = await sessionIdOf(page);

		h.os.hearing(sessionId, 'open all');
		const live = turnLine(page);

		await live.locator('.os-heard', { hasText: 'open all' }).waitFor({ timeout: 5000 });
		expect(await live.getAttribute('class')).toContain('is-listening');
		expect(await live.locator('.os-turn-dot').count()).toBe(1);
		await live.evaluate((element) => element.setAttribute('data-first', 'yes'));

		await h.os.hearGrowing(sessionId, 'open all the tasks');
		await bigCard(page)
			.locator('.os-turn[data-first="yes"] .os-heard', { hasText: 'open all the tasks' })
			.waitFor({ timeout: 5000 });
		// The partials are hidden from the screen reader: it hears "Listening" once.
		expect(await live.locator('.os-heard').getAttribute('aria-hidden')).toBe('true');
		expect(await live.locator('.sr-only').innerText()).toBe('Listening');

		h.os.thinking(sessionId, 'open all the tasks');
		await bigCard(page).locator('.os-turn.is-thinking').waitFor({ timeout: 5000 });
		expect((await live.innerText()).replace(/\s+/g, ' ')).toContain('“open all the tasks” …');

		h.os.sayTurn(sessionId, 'open all the tasks', 'Here are all the tasks.');
		await bigCard(page).locator('.os-turn.is-answered').waitFor({ timeout: 5000 });
		expect((await live.innerText()).replace(/\s+/g, ' ')).toContain(
			'“open all the tasks” → Here are all the tasks.',
		);

		// The words said again as still being heard are not new: no live line for them.
		h.os.hearing(sessionId, 'open all the tasks');
		await Bun.sleep(200);
		expect(await bigCard(page).locator('.os-turn.is-listening').count()).toBe(0);
		await context.close();
	});

	it('during a dictation the words show once, in the box, never in the turn line', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const sessionId = await sessionIdOf(page);

		await bigCard(page).locator('.os-composer .os-mic').click();
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		h.os.hearing(sessionId, 'run the retry');
		await bigCard(page)
			.locator('.os-hearing', { hasText: 'run the retry…' })
			.waitFor({ timeout: 5000 });
		expect(await turnLine(page).count()).toBe(0);
		expect(await page.getByText('run the retry').count()).toBe(1);
		await context.close();
	});

	it('a phone: the live line sits above the message box, on one line', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, PHONE);

		await waitForTitle(page, FRONT);
		const sessionId = await sessionIdOf(page);

		await h.os.hearGrowing(
			sessionId,
			'open the checkout retry session and tell me what it is doing with the flaky tests',
			20,
		);
		const live = turnLine(page);

		await live.locator('.os-heard', { hasText: 'flaky tests' }).waitFor({ timeout: 5000 });
		expect(await live.isVisible()).toBe(true);
		const [line, text, box, stream] = await Promise.all([
			live.boundingBox(),
			live.locator('.os-turn-text').boundingBox(),
			bigCard(page).locator('.os-composer').boundingBox(),
			bigCard(page).locator('.os-stream').boundingBox(),
		]);

		expect(line!.y + line!.height).toBeLessThanOrEqual(box!.y);
		expect(line!.y).toBeGreaterThanOrEqual(stream!.y + stream!.height);
		// One line, ellipsized: no taller than a line of 13px text.
		expect(text!.height).toBeLessThan(26);
		expect(
			await live
				.locator('.os-turn-text')
				.evaluate((element) => element.scrollWidth > element.clientWidth),
		).toBe(true);
		await context.close();
	});
});
