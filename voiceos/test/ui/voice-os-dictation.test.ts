// Dictation in the Voice OS tab's message box: the mic opens generative-ui's dictation of the pane's
// send action, and so does its start word "input" said alone or leading (0.4.0: nothing else does);
// the box is its field while it runs, and the fake session server takes the words, the commands said
// alone or trailing after a pause (", send"), the edits and the buttons as the protocol defines them.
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

const dictationsSent = () => h.genui.received.filter((message) => message.type === 'dictation');

// The tab at a session, its mic tapped: the box is the dictation's field. isVoiceOff: voice was
// turned off in this browser before, so the tab does not start it.
const openDictating = async (
	ref: string,
	viewport?: { width: number; height: number },
	isVoiceOff = false,
) => {
	const tab = await open(`/os/session/${ref}`, viewport, h.server, (page) =>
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

		expect(h.genui.received).toContainEqual(
			expect.objectContaining({ type: 'run_action', actionId: 'send' }),
		);
		expect(h.genui.dictationOf(sessionId)).toMatchObject({ actionId: 'send', field: 'text' });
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

		h.genui.hearing(sessionId, 'run the retry');
		await bigCard(page)
			.locator('.os-hearing', { hasText: 'run the retry…' })
			.waitFor({ timeout: 5000 });

		await h.genui.speak(sessionId, 'Run the retry tests.');
		await waitForValue(page, 'Run the retry tests.');
		await bigCard(page).locator('.os-hearing').waitFor({ state: 'detached', timeout: 5000 });

		await h.genui.speak(sessionId, 'Then the backoff ones.');
		await waitForValue(page, 'Run the retry tests. Then the backoff ones.');
		await h.genui.speak(sessionId, 'Undo that.');
		await waitForValue(page, 'Run the retry tests.');
		await h.genui.speak(sessionId, 'Send me the logs.');
		await waitForValue(page, 'Run the retry tests. Send me the logs.');
		// The server said "Undo that." again as still being heard, before these words came: it is not
		// words for the box.
		expect(await bigCard(page).locator('.os-hearing', { hasText: 'Undo that' }).count()).toBe(0);

		await h.genui.speak(sessionId, 'Send.');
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
		const { context, page, sessionId } = await openDictating(SIGNALS);

		await h.genui.speak(sessionId, 'fix the cart');
		await waitForValue(page, 'fix the cart');
		await boxOf(page).fill('fix the cart page');
		await page.locator('.os-dictation-label').click();
		await waitUntil(() =>
			dictationsSent().some(
				(message) => message.op === 'set' && message.text === 'fix the cart page',
			),
		);

		await h.genui.speak(sessionId, 'and its tests');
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

	it('Escape drops it, and so does Cancel: nothing is sent, the box is plain again', async () => {
		const { context, page, sessionId } = await openDictating(SIGNALS);

		await h.genui.speak(sessionId, 'never mind this');
		await waitForValue(page, 'never mind this');
		await boxOf(page).press('Escape');
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await waitForValue(page, '');
		expect(dictationsSent()).toEqual([{ type: 'dictation', op: 'cancel' }]);

		await micOf(page).click();
		await bigCard(page).getByRole('button', { name: 'Cancel', exact: true }).click();
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		expect(h.genui.dictationOf(sessionId)).toBeNull();
		expect(sessionOf(SIGNALS).queue.some((queued) => queued.text === 'never mind this')).toBe(
			false,
		);
		await context.close();
	});

	it('another card in the big card ends it, with a toast; back on the session the box is plain', async () => {
		const { context, page, sessionId } = await openDictating(SIGNALS);

		await h.genui.speak(sessionId, 'half a message');
		await waitForValue(page, 'half a message');
		await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await page
			.locator('.os-toast', { hasText: 'Dictation ended: the pane it was for changed.' })
			.waitFor({ timeout: 5000 });
		expect(h.genui.dictationOf(sessionId)).toBeNull();

		await page.getByRole('button', { name: /Go back to/ }).click();
		await waitForTitle(page, 'signals');
		await waitForValue(page, '');
		expect(await bigCard(page).locator('.os-dictation').count()).toBe(0);
		await context.close();
	});

	it('voice on by itself stays on when the dictation ends: the mic restores what it found', async () => {
		const tab = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(tab.page, 'signals');
		await bigCard(tab.page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		await micOf(tab.page).click();
		await bigCard(tab.page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await bigCard(tab.page).getByRole('button', { name: 'Cancel', exact: true }).click();
		await bigCard(tab.page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await Bun.sleep(300);
		expect(await bigCard(tab.page).locator('.os-voice').getAttribute('data-voice')).toBe('on');
		expect(h.genui.received.filter((message) => message.type === 'voice')).toEqual([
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
		const { context, page } = await open(`/os/session/${SIGNALS}`);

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
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const sessionId = await sessionIdOf(page);

		await boxOf(page).fill('check the cart');
		await micOf(page).click();
		await waitUntil(() => h.genui.dictationOf(sessionId)?.pieces[0] === 'check the cart');
		await h.genui.speak(sessionId, 'and its tests');
		await h.genui.speak(sessionId, 'send');
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'check the cart and its tests'),
		);
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		// Past the grace a dictation not sent would get: the typed words stay gone.
		await Bun.sleep(2_300);
		expect(await textOfBox(page)).toBe('');
		await context.close();
	});

	it('sent by voice, then merged with what was queued before it → the typed words still stay gone', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const sessionId = await sessionIdOf(page);
		const words = 'check the cart and its tests';
		// Sent all at once the moment it is queued: the stream never shows the words on their own.
		const unsubscribe = h.server.store.subscribe((_stamped, state) => {
			if (state.sessions[SIGNALS]?.queue.some((queued) => queued.text === words)) {
				unsubscribe();
				queueMicrotask(() => h.server.store.dispatch({ type: 'promote_all_queued', ref: SIGNALS }));
			}
		});

		await boxOf(page).fill('check the cart');
		await micOf(page).click();
		await waitUntil(() => h.genui.dictationOf(sessionId)?.pieces[0] === 'check the cart');
		await h.genui.speak(sessionId, 'and its tests');
		await h.genui.speak(sessionId, 'send');
		const isMerged = (text: string) => text.endsWith(words) && text !== words;

		await waitUntil(() => {
			const signals = sessionOf(SIGNALS);

			return (
				signals.queue.some((queued) => isMerged(queued.text)) ||
				signals.stream.some((item) => item.kind === 'user' && isMerged(item.text))
			);
		});
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await Bun.sleep(2_300);
		expect(await textOfBox(page)).toBe('');
		await context.close();
	});

	it('a send the session refuses keeps the text in the field for another try', async () => {
		// The store front waits on a permission: words for it are refused until it is answered.
		const { context, page, sessionId } = await openDictating(FRONT);

		await h.genui.speak(sessionId, 'use the new checkout');
		await waitForValue(page, 'use the new checkout');
		await h.genui.speak(sessionId, 'send it');
		await page
			.locator('.os-toast', { hasText: 'It waits on you: answer it first.' })
			.waitFor({ timeout: 5000 });
		expect(await textOfBox(page)).toBe('use the new checkout');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		expect(h.genui.dictationOf(sessionId)?.pieces).toEqual(['use the new checkout']);
		await context.close();
	});

	it('words typed before the mic start the dictation; past 8000 characters an utterance is left out whole', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const sessionId = await sessionIdOf(page);

		await boxOf(page).fill('x'.repeat(7990));
		await micOf(page).click();
		await waitUntil(() => h.genui.dictationOf(sessionId)?.pieces[0]?.length === 7990);
		await h.genui.speak(sessionId, 'one more sentence');
		await h.genui.speak(sessionId, 'tiny');
		await waitForValue(page, `${'x'.repeat(7990)} tiny`);
		await context.close();
	});
});

describe('dictation by its start word (generative-ui 0.4.0)', () => {
	useFreshServer('test');

	// The tab at a session with voice on by itself, no mic tapped.
	const openListening = async () => {
		const tab = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(tab.page, 'signals');
		const sessionId = await sessionIdOf(tab.page);

		await bigCard(tab.page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });

		return { ...tab, sessionId };
	};

	const isQueued = (text: string) =>
		sessionOf(SIGNALS).queue.some((queued) => queued.text === text);

	it('plain sentences without "input" never dictate: no box opens and nothing is sent', async () => {
		const { context, page, sessionId } = await openListening();

		await h.genui.speak(sessionId, 'Check the retry budget.');
		await h.genui.speak(sessionId, 'the build is green');
		await page.locator('.os-turn').first().waitFor({ timeout: 5000 });
		expect(h.genui.dictationOf(sessionId)).toBeNull();
		expect(await bigCard(page).locator('.os-dictation').count()).toBe(0);
		expect(isQueued('Check the retry budget.') || isQueued('the build is green')).toBe(false);
		await context.close();
	});

	it('"input, <words>" opens the box with the words, nothing said back; "send" sends them', async () => {
		const { context, page, sessionId } = await openListening();

		await h.genui.speak(sessionId, 'input, check the retry budget.');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await waitForValue(page, 'check the retry budget.');
		expect(h.genui.dictationOf(sessionId)).toMatchObject({
			actionId: 'send',
			field: 'text',
			words: { start: 'input', send: 'send', cancel: 'cancel' },
		});
		expect(h.genui.received.some((message) => message.type === 'run_action')).toBe(false);
		expect(await micOf(page).getAttribute('aria-pressed')).toBe('true');
		expect(await page.locator('.os-turn').count()).toBe(0);

		await h.genui.speak(sessionId, 'Then the backoff.');
		await waitForValue(page, 'check the retry budget. Then the backoff.');
		await h.genui.speak(sessionId, 'send');
		await waitUntil(() => isQueued('check the retry budget. Then the backoff.'));
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		// Voice was on before the dictation: it stays on after it.
		expect(await bigCard(page).locator('.os-voice').getAttribute('data-voice')).toBe('on');
		await context.close();
	});

	// What the developer said that opened Tasks or Dev servers instead (gen-ui 0.3.1, the old labels),
	// and commands said in the middle: all of it is the message once "input" opened it.
	it('"input" opens an empty box; long sentences about tests, servers, tasks and tools, and commands, are text until "send"', async () => {
		const { context, page, sessionId } = await openListening();
		const said = [
			'okay so the backfill late events task is failing because the tests time out on the api server',
			'can you look at why the dev server restarts whenever the task runs',
			'open the dev servers card',
			'I think we should also check the tools and then see what the tasks list says about it',
			'close everything first',
		];

		await h.genui.speak(sessionId, 'input');
		await bigCard(page)
			.locator('.os-dictation-label', { hasText: 'Send a message to' })
			.waitFor({ timeout: 5000 });
		expect(h.genui.dictationOf(sessionId)?.pieces).toEqual([]);
		expect(await textOfBox(page)).toBe('');

		for (const words of said) {
			await h.genui.speak(sessionId, words);
		}

		await waitForValue(page, said.join(' '));
		expect(h.genui.received.some((message) => message.type === 'run_action')).toBe(false);
		expect(await page.locator('aside[aria-label]').count()).toBe(0);
		await h.genui.speak(sessionId, 'send');
		await waitUntil(() => isQueued(said.join(' ')));
		await context.close();
	});

	it('"…, send" after a pause: the words before it go in and it sends; "which logs to send" is text', async () => {
		const { context, page, sessionId } = await openListening();

		await h.genui.speak(sessionId, 'input');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await h.genui.speak(sessionId, 'Tell me which logs to send');
		await waitForValue(page, 'Tell me which logs to send');
		await h.genui.speak(sessionId, 'also check the DST switch, send');
		await waitUntil(() => isQueued('Tell me which logs to send also check the DST switch'));
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });

		await h.genui.speak(sessionId, 'input, run the cart tests. Send.');
		await waitUntil(() => isQueued('run the cart tests.'));
		expect(h.genui.dictationOf(sessionId)).toBeNull();
		await context.close();
	});

	it('"send it to the team" is text: only "send" said alone sends', async () => {
		const { context, page, sessionId } = await openListening();

		await h.genui.speak(sessionId, 'input');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await h.genui.speak(sessionId, 'send it to the team');
		await waitForValue(page, 'send it to the team');
		expect(h.genui.dictationOf(sessionId)).not.toBeNull();
		await h.genui.speak(sessionId, 'send');
		await waitUntil(() => isQueued('send it to the team'));
		await context.close();
	});

	it('"input" alone, then "cancel": the box closes and nothing is sent', async () => {
		const { context, page, sessionId } = await openListening();

		await h.genui.speak(sessionId, 'input');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await h.genui.speak(sessionId, 'half a message');
		await waitForValue(page, 'half a message');
		await h.genui.speak(sessionId, 'cancel');
		await bigCard(page).locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		expect(h.genui.dictationOf(sessionId)).toBeNull();
		expect(isQueued('half a message')).toBe(false);
		await context.close();
	});

	it('with no dictation open, commands run: "show the dev servers", "open the dev servers card", "show all the tasks"', async () => {
		const { context, page, sessionId } = await openListening();

		await h.genui.speak(sessionId, 'show the dev servers');
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		expect(h.genui.dictationOf(sessionId)).toBeNull();
		await h.genui.speak(sessionId, 'open the dev servers card');
		expect(h.genui.dictationOf(sessionId)).toBeNull();
		await h.genui.speak(sessionId, 'show all the tasks');
		await waitForTitle(page, 'All tasks');
		expect(h.genui.dictationOf(sessionId)).toBeNull();
		expect(await bigCard(page).locator('.os-dictation').count()).toBe(0);
		await context.close();
	});
});

describe('dictation on a phone', () => {
	useFreshServer('test');

	it('the mic opens the field, the label shows above the box, and Send sends it', async () => {
		const { context, page, sessionId } = await openDictating(SIGNALS, { width: 390, height: 844 });

		expect(await boxOf(page).getAttribute('placeholder')).toBe(
			'Just talk. Everything you say goes in here.',
		);
		await h.genui.speak(sessionId, 'ship the fix');
		await waitForValue(page, 'ship the fix');
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'ship the fix'),
		);
		await waitForValue(page, '');
		expect(await boxOf(page).getAttribute('placeholder')).toBe('Say “input”, then “send”');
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
