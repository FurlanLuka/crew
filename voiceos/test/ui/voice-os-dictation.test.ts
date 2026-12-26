// Chat's message box and speech: words said that are no request go to the session as they
// are; the mic opens the session's dictation of the pane's send action, and so does its start word
// "dictation" said alone or leading. The box is that dictation's field while it runs, and crew's
// session takes the words, the commands said alone or trailing after a pause (", send"), the edits and
// the buttons.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { FRONT, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	registerHarness,
	sessionIdOf,
	sessionOf,
	sideCard,
	useFreshServer,
	waitForTitle,
	waitUntil,
	withVoiceOff,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const boxOf = (page: Page) => page.getByRole('textbox', { name: /Message to/ });

const micOf = (page: Page) => bigCard(page).locator('.os-composer .os-mic');

const textOfBox = (page: Page) => boxOf(page).inputValue();

const waitForValue = (page: Page, value: string) =>
	page.waitForFunction(
		(expected) =>
			document.querySelector<HTMLTextAreaElement>('.os-box textarea')?.value === expected,
		value,
		{ timeout: 5000 },
	);

const dictationsSent = () => h.os.received.filter((message) => message.type === 'dictation');

// The tab at a session, its mic tapped: the box is the dictation's field. isVoiceOff: voice was
// turned off in this browser before, so the tab does not start it.
const openDictating = async (
	ref: string,
	viewport?: { width: number; height: number },
	isVoiceOff = false,
) => {
	const tab = await open(`/chat/session/${ref}`, viewport, h.server, (page) =>
		isVoiceOff ? withVoiceOff(page) : Promise.resolve(),
	);

	await waitForTitle(tab.page, ref === FRONT ? FRONT : 'signals');
	const sessionId = await sessionIdOf(tab.page);

	await micOf(tab.page).click();
	await bigCard(tab.page).locator('.os-dictation').waitFor({ timeout: 5000 });

	return { ...tab, sessionId };
};

describe('dictation in the box', () => {
	useFreshServer('test');

	it('the mic opens the field: the send action run with no words, its label above the box, the mic pressed, voice on', async () => {
		const { context, page, sessionId } = await openDictating(SIGNALS);

		expect(h.os.received).toContainEqual(
			expect.objectContaining({ type: 'run_action', actionId: 'send' }),
		);
		expect(h.os.captureOf(sessionId)).toMatchObject({ actionId: 'send', field: 'text' });
		await bigCard(page)
			.locator('.os-dictation-label', { hasText: 'Send a message to' })
			.waitFor({ timeout: 5000 });
		expect(await micOf(page).getAttribute('aria-pressed')).toBe('true');
		expect(await boxOf(page).getAttribute('placeholder')).toBe(
			'Just talk. Everything you say goes in here.',
		);
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		await context.close();
	});

	it('words heard show live; each utterance lands whole; "undo that" takes the last back; "send me the logs" is text; "send" sends exactly that', async () => {
		const { context, page, sessionId } = await openDictating(SIGNALS);

		h.os.hearing(sessionId, 'run the retry');
		await bigCard(page)
			.locator('.os-hearing', { hasText: 'run the retry…' })
			.waitFor({ timeout: 5000 });

		await h.os.speak('Run the retry tests.');
		await waitForValue(page, 'Run the retry tests.');
		await bigCard(page).locator('.os-hearing').waitFor({ state: 'detached', timeout: 5000 });

		await h.os.speak('Then the backoff ones.');
		await waitForValue(page, 'Run the retry tests. Then the backoff ones.');
		await h.os.speak('Undo that.');
		await waitForValue(page, 'Run the retry tests.');
		await h.os.speak('Send me the logs.');
		await waitForValue(page, 'Run the retry tests. Send me the logs.');
		// The server said "Undo that." again as still being heard, before these words came: it is not
		// words for the box.
		expect(await bigCard(page).locator('.os-hearing', { hasText: 'Undo that' }).count()).toBe(0);

		await h.os.speak('Send.');
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some(
				(queued) => queued.text === 'Run the retry tests. Send me the logs.',
			),
		);
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await waitForValue(page, '');
		expect(await micOf(page).getAttribute('aria-pressed')).toBe('false');
		await context.close();
	});

	it('an edit typed into the box is kept: blur hands it over, speech goes on after it, Send sends both', async () => {
		const { context, page } = await openDictating(SIGNALS);

		await h.os.speak('fix the cart');
		await waitForValue(page, 'fix the cart');
		await boxOf(page).fill('fix the cart page');
		await page.locator('.os-dictation-label').click();
		await waitUntil(() =>
			dictationsSent().some(
				(message) => message.op === 'set' && message.text === 'fix the cart page',
			),
		);

		await h.os.speak('and its tests');
		await waitForValue(page, 'fix the cart page and its tests');
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'fix the cart page and its tests'),
		);
		expect(dictationsSent().at(-1)).toEqual({ type: 'dictation', op: 'send' });
		await context.close();
	});

	// Live: the press blurred the box, its commit emptied it until the server answered, and the click
	// landed on a disabled Send.
	it('words typed into the box and Send clicked straight away: sent, with no blur first', async () => {
		const { context, page } = await openDictating(SIGNALS);

		await boxOf(page).fill('fix the cart page');
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'fix the cart page'),
		);
		expect(dictationsSent().slice(-2)).toEqual([
			{ type: 'dictation', op: 'set', text: 'fix the cart page' },
			{ type: 'dictation', op: 'send' },
		]);
		expect(await boxOf(page).evaluate((box) => box === document.activeElement)).toBe(true);
		await context.close();
	});

	it('the mic tapped again: dictation is over, its words stay in the box and nothing is sent', async () => {
		const { context, page } = await openDictating(SIGNALS);

		await h.os.speak('read this over first');
		await waitForValue(page, 'read this over first');
		await micOf(page).click();
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await waitForValue(page, 'read this over first');
		expect(dictationsSent().at(-1)).toEqual({ type: 'dictation', op: 'cancel' });
		expect(sessionOf(SIGNALS).queue.some((each) => each.text === 'read this over first')).toBe(
			false,
		);

		// Typed on top of, then dictated onto and stopped again: once each
		await micOf(page).click();
		await waitForValue(page, 'read this over first');
		await micOf(page).click();
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await Bun.sleep(1_500);
		await waitForValue(page, 'read this over first');
		await boxOf(page).fill('');
		await context.close();
	});

	it('typed, then the mic tapped twice at once → what was typed is still there', async () => {
		const { context, page } = await openDictating(SIGNALS);
		await micOf(page).click();
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await boxOf(page).fill('a long draft');

		// The second tap lands as soon as the button says it is on, ahead of the words' way back
		await micOf(page).evaluate((mic: HTMLElement) => {
			new MutationObserver((_changes, observer) => {
				if (mic.getAttribute('aria-pressed') === 'true') {
					observer.disconnect();
					setTimeout(() => mic.click(), 0);
				}
			}).observe(mic, { attributes: true });
			mic.click();
		});
		await Bun.sleep(2_000);
		await waitForValue(page, 'a long draft');
		expect(await micOf(page).getAttribute('aria-pressed')).toBe('false');
		await boxOf(page).fill('');
		await context.close();
	});

	it('Escape drops it, and so does Cancel: nothing is sent, the box is plain again', async () => {
		const { context, page, sessionId } = await openDictating(SIGNALS);

		await h.os.speak('never mind this');
		await waitForValue(page, 'never mind this');
		await boxOf(page).press('Escape');
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await waitForValue(page, '');
		expect(dictationsSent()).toEqual([{ type: 'dictation', op: 'cancel' }]);

		await micOf(page).click();
		await bigCard(page).getByRole('button', { name: 'Cancel', exact: true }).click();
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		expect(h.os.captureOf(sessionId)).toBeNull();
		expect(sessionOf(SIGNALS).queue.some((queued) => queued.text === 'never mind this')).toBe(
			false,
		);
		await context.close();
	});

	it('another card in the big card ends it, with a toast; back on the session the box is plain', async () => {
		const { context, page, sessionId } = await openDictating(SIGNALS);

		await h.os.speak('half a message');
		await waitForValue(page, 'half a message');
		await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await page
			.locator('.os-toast', { hasText: 'Dictation ended: the pane it was for changed.' })
			.waitFor({ timeout: 5000 });
		expect(h.os.captureOf(sessionId)).toBeNull();

		await page.getByRole('button', { name: /^Go back to signals/ }).click();
		await waitForTitle(page, 'signals');
		await waitForValue(page, '');
		expect(await bigCard(page).locator('.os-dictation').count()).toBe(0);
		await context.close();
	});

	it('voice on by itself stays on when the dictation ends: the mic restores what it found', async () => {
		const tab = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(tab.page, 'signals');
		await bigCard(tab.page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		await micOf(tab.page).click();
		await bigCard(tab.page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await bigCard(tab.page).getByRole('button', { name: 'Cancel', exact: true }).click();
		await bigCard(tab.page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await Bun.sleep(300);
		expect(await bigCard(tab.page).locator('.os-voice').getAttribute('data-voice')).toBe('on');
		expect(h.os.received.filter((message) => message.type === 'voice')).toEqual([
			{ type: 'voice', on: true },
		]);
		await tab.context.close();
	});

	it('voice the mic turned on goes off with the dictation; the cards beside wait while it runs', async () => {
		const { context, page } = await openDictating(SIGNALS, undefined, true);

		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		// Opened beside, a card would take the dictation's place and drop its words.
		expect(await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).isDisabled()).toBe(
			true,
		);

		await bigCard(page).getByRole('button', { name: 'Cancel', exact: true }).click();
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await bigCard(page).locator('.os-voice[data-voice="off"]').waitFor({ timeout: 5000 });
		expect(await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).isDisabled()).toBe(
			false,
		);
		await context.close();
	});

	it('words typed before the mic come back when the dictation ends unsent', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await boxOf(page).fill('check the cart');
		await micOf(page).click();
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await waitForValue(page, 'check the cart');
		await bigCard(page).getByRole('button', { name: 'Cancel', exact: true }).click();
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await waitForValue(page, 'check the cart');
		await context.close();
	});

	it('words typed before the mic, sent by voice with the rest → the box stays empty', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const sessionId = await sessionIdOf(page);

		await boxOf(page).fill('check the cart');
		await micOf(page).click();
		await waitUntil(() => h.os.captureOf(sessionId)?.text === 'check the cart');
		await h.os.speak('and its tests');
		await h.os.speak('send');
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'check the cart and its tests'),
		);
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		// Past the grace a dictation not sent would get: the typed words stay gone.
		await Bun.sleep(2_300);
		expect(await textOfBox(page)).toBe('');
		await context.close();
	});

	it('a send the session refuses keeps the text in the field for another try', async () => {
		// The store front waits on a permission: words for it are refused until it is answered.
		const { context, page, sessionId } = await openDictating(FRONT);

		await h.os.speak('use the new checkout');
		await waitForValue(page, 'use the new checkout');
		const refused = page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.status() === 409,
		);

		await h.os.speak('send it');
		await refused;
		await waitUntil(() => h.os.captureOf(sessionId)?.text === 'use the new checkout');
		expect(await textOfBox(page)).toBe('use the new checkout');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		expect(h.os.captureOf(sessionId)?.text).toBe('use the new checkout');
		await context.close();
	});

	it('words typed before the mic start the dictation; past 8000 characters an utterance is left out whole', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const sessionId = await sessionIdOf(page);

		await boxOf(page).fill('x'.repeat(7990));
		await micOf(page).click();
		await waitUntil(() => h.os.captureOf(sessionId)?.text.length === 7990);
		await h.os.speak('one more sentence');
		await h.os.speak('tiny');
		await waitForValue(page, `${'x'.repeat(7990)} tiny`);
		await context.close();
	});
});

describe('dictation by its start word', () => {
	useFreshServer('test');

	// The tab at a session with voice on by itself, no mic tapped.
	const openListening = async () => {
		const tab = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(tab.page, 'signals');
		const sessionId = await sessionIdOf(tab.page);

		await bigCard(tab.page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });

		return { ...tab, sessionId };
	};

	const isQueued = (text: string) =>
		sessionOf(SIGNALS).queue.some((queued) => queued.text === text);

	it('plain sentences one after another → one message to the session as said, no box', async () => {
		const { context, page, sessionId } = await openListening();

		await h.os.speak('Check the retry budget.');
		await h.os.speak('the build is green');
		await waitUntil(() => isQueued('Check the retry budget. the build is green'));
		expect(h.os.captureOf(sessionId)).toBeNull();
		expect(await bigCard(page).locator('.os-dictation').count()).toBe(0);
		await context.close();
	});

	it('"dictation, <words>" opens the box with the words, nothing said back; "send" sends them', async () => {
		const { context, page, sessionId } = await openListening();

		await h.os.speak('dictation, check the retry budget.');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await waitForValue(page, 'check the retry budget.');
		expect(h.os.captureOf(sessionId)).toMatchObject({
			actionId: 'send',
			field: 'text',
			words: { start: 'dictation', send: 'send', cancel: 'cancel' },
		});
		expect(h.os.received.some((message) => message.type === 'run_action')).toBe(false);
		expect(await micOf(page).getAttribute('aria-pressed')).toBe('true');
		expect(await page.locator('.os-turn').count()).toBe(0);

		await h.os.speak('Then the backoff.');
		await waitForValue(page, 'check the retry budget. Then the backoff.');
		await h.os.speak('send');
		await waitUntil(() => isQueued('check the retry budget. Then the backoff.'));
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		// Voice was on before the dictation: it stays on after it.
		expect(await bigCard(page).locator('.os-voice').getAttribute('data-voice')).toBe('on');
		await context.close();
	});

	// What the developer said that opened Tasks or Dev servers instead (the old labels),
	// and commands said in the middle: all of it is the message once "dictation" opened it.
	it('"dictation" opens an empty box; long sentences about tests, servers, tasks and tools, and commands, are text until "send"', async () => {
		const { context, page, sessionId } = await openListening();
		const said = [
			'okay so the backfill late events task is failing because the tests time out on the api server',
			'can you look at why the dev server restarts whenever the task runs',
			'open the dev servers card',
			'I think we should also check the tools and then see what the tasks list says about it',
			'close everything first',
		];

		await h.os.speak('dictation');
		await bigCard(page)
			.locator('.os-dictation-label', { hasText: 'Send a message to' })
			.waitFor({ timeout: 5000 });
		expect(h.os.captureOf(sessionId)?.text).toBe('');
		expect(await textOfBox(page)).toBe('');

		for (const words of said) {
			await h.os.speak(words);
		}

		await waitForValue(page, said.join(' '));
		expect(h.os.received.some((message) => message.type === 'run_action')).toBe(false);
		expect(await page.locator('aside[aria-label]').count()).toBe(0);
		await h.os.speak('send');
		await waitUntil(() => isQueued(said.join(' ')));
		await context.close();
	});

	it('"…, send" after a pause: the words before it go in and it sends; "which logs to send" is text', async () => {
		const { context, page, sessionId } = await openListening();

		await h.os.speak('dictation');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await h.os.speak('Tell me which logs to send');
		await waitForValue(page, 'Tell me which logs to send');
		await h.os.speak('also check the DST switch, send');
		await waitUntil(() => isQueued('Tell me which logs to send also check the DST switch'));
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });

		await h.os.speak('dictation, run the cart tests. Send.');
		await waitUntil(() => isQueued('run the cart tests.'));
		expect(h.os.captureOf(sessionId)).toBeNull();
		await context.close();
	});

	it('"send it to the team" is text: only "send" said alone sends', async () => {
		const { context, page, sessionId } = await openListening();

		await h.os.speak('dictation');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await h.os.speak('send it to the team');
		await waitForValue(page, 'send it to the team');
		expect(h.os.captureOf(sessionId)).not.toBeNull();
		await h.os.speak('send');
		await waitUntil(() => isQueued('send it to the team'));
		await context.close();
	});

	it('"dictation" alone, then "cancel": the box closes and nothing is sent', async () => {
		const { context, page, sessionId } = await openListening();

		await h.os.speak('dictation');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await h.os.speak('half a message');
		await waitForValue(page, 'half a message');
		await h.os.speak('cancel');
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		expect(h.os.captureOf(sessionId)).toBeNull();
		expect(isQueued('half a message')).toBe(false);
		await context.close();
	});

	it('with no dictation open, commands run: "show the dev servers", "open the dev servers card", "show all the tasks"', async () => {
		const { context, page, sessionId } = await openListening();

		await h.os.speak('show the dev servers');
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		expect(h.os.captureOf(sessionId)).toBeNull();
		await h.os.speak('open the dev servers card');
		expect(h.os.captureOf(sessionId)).toBeNull();
		await h.os.speak('show all the tasks');
		await waitForTitle(page, 'All tasks');
		expect(h.os.captureOf(sessionId)).toBeNull();
		expect(await bigCard(page).locator('.os-dictation').count()).toBe(0);
		await context.close();
	});
});

describe('dictation on a phone', () => {
	useFreshServer('test');

	it('the mic opens the field, the label shows above the box, and Send sends it', async () => {
		const { context, page } = await openDictating(SIGNALS, { width: 390, height: 844 });

		expect(await boxOf(page).getAttribute('placeholder')).toBe(
			'Just talk. Everything you say goes in here.',
		);
		await h.os.speak('ship the fix');
		await waitForValue(page, 'ship the fix');
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'ship the fix'),
		);
		await waitForValue(page, '');
		expect(await boxOf(page).getAttribute('placeholder')).toBe('Talk to send, or say “dictation”');
		await context.close();
	});

	it('words typed into the box and Send tapped: sent', async () => {
		const { context, page } = await openDictating(SIGNALS, { width: 390, height: 844 });

		await boxOf(page).fill('ship the fix');
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'ship the fix'),
		);
		await context.close();
	});
});
