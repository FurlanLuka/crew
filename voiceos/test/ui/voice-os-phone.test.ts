// Chat on a phone: the strip, the bottom cards, and the phone's own back.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { PAGE_PHONE_KEY } from './page-server.js';
import { FRONT, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	openQuiet,
	railOf,
	railRow,
	registerHarness,
	sayTo,
	sideCard,
	useFreshServer,
	waitForTitle,
	waitUntil,
	watchPageErrors,
} from './voice-os-harness.js';

// A real browser, and one test restarts the server under it.
setDefaultTimeout(20_000);
registerHarness();

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

const INSTALL = 'Save crew to your home screen';

// What a phone's Home is headed by.
const HOME = 'things need you';

const phonePath = `/phone/${PAGE_PHONE_KEY}`;

const pathOf = (page: Page) => new URL(page.url()).pathname;

const shoot = async (page: Page, name: string) => {
	if (process.env.SHOTS) {
		await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
	}
};

// A device that has only its own link: no main token, so its key is what signs it in.
const openLink = async (
	viewport: { width: number; height: number },
	{ isInstalled = false } = {},
) => {
	const context = await h.browser.newContext({
		viewport,
		hasTouch: true,
		userAgent: IPHONE,
		reducedMotion: 'reduce',
	});

	await context.addInitScript((standalone) => {
		localStorage.setItem('voiceos.os.voice', 'off');

		if (standalone) {
			Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
		}
	}, isInstalled);
	context.setDefaultTimeout(8000);
	const page = await context.newPage();

	watchPageErrors(page);
	await page.goto(h.server.url(phonePath));

	return { context, page };
};

describe('the phone link', () => {
	useFreshServer();

	it('in the browser → how to save it first, its address still the link; then Chat', async () => {
		const { context, page } = await openLink({ width: 390, height: 844 });

		await page.getByRole('heading', { name: INSTALL }).waitFor({ timeout: 5000 });
		await page.waitForTimeout(400);
		// What the home screen saves is this address: it must still hold the key.
		expect(pathOf(page)).toBe(phonePath);
		await shoot(page, 'Phone-install');

		await page.getByRole('button', { name: 'Keep using it in Safari' }).click();
		await waitForTitle(page, HOME);
		await waitUntil(() => pathOf(page) === '/chat');
		// No strip there: the lists are in the top bar.
		expect(await railOf(page).count()).toBe(0);
		await page.locator('.os-top').getByRole('button', { name: 'All tasks' }).waitFor();
		await shoot(page, 'Phone-home');

		// Waved away once: the link opens straight into it from then on.
		await page.goto(h.server.url(phonePath));
		await waitForTitle(page, HOME);
		await context.close();
	});

	it('from the home screen → straight into Chat, signed in by the link alone', async () => {
		const { context, page } = await openLink({ width: 390, height: 844 }, { isInstalled: true });

		await waitForTitle(page, HOME);
		expect(await page.getByRole('heading', { name: INSTALL }).count()).toBe(0);
		await context.close();
	});

	it('on an iPad → the same page a computer gets: details on the right', async () => {
		const { context, page } = await openLink({ width: 1180, height: 820 }, { isInstalled: true });

		await waitForTitle(page, 'What you can do');
		await page.locator('.os-gear').click();
		await waitForTitle(page, 'Settings');
		await bigCard(page).locator('[data-ref="say"]').getByRole('button').first().click();
		await sideCard(page, 'What you can say').waitFor({ timeout: 5000 });
		expect(await page.locator('.os-scrim').count()).toBe(0);
		await context.close();
	});
});

describe('the size of the screen', () => {
	useFreshServer('test');

	it('narrowed and widened again: the draft and the open card stay, only their place changes', async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);
		const box = bigCard(page).locator('.os-box textarea');

		await waitForTitle(page, FRONT);
		await box.fill('half a thought');
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });

		await page.setViewportSize({ width: 560, height: 900 });
		await page.getByRole('dialog', { name: 'Dev servers' }).waitFor({ timeout: 5000 });
		expect(await box.inputValue()).toBe('half a thought');

		await page.setViewportSize({ width: 1280, height: 900 });
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		expect(await page.locator('.os-scrim').count()).toBe(0);
		expect(await box.inputValue()).toBe('half a thought');
		await context.close();
	});

	it('resized while dictating: it goes on, and the words land', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await bigCard(page).locator('.os-mic').click();
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator('.os-top').waitFor();
		await h.os.speak('Run the cart tests.');
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('.os-box textarea')?.value ===
				'Run the cart tests.',
		);
		await context.close();
	});

	it('a phone held sideways is small too: the card comes from the bottom', async () => {
		const context = await h.browser.newContext({
			viewport: { width: 844, height: 390 },
			hasTouch: true,
			isMobile: true,
			reducedMotion: 'reduce',
		});
		const page = await context.newPage();

		watchPageErrors(page);
		await page.goto(h.server.loginUrl());
		await page.evaluate(() => localStorage.setItem('voiceos.os.voice', 'off'));
		await page.goto(h.server.url(`/chat/session/${FRONT}`));
		await waitForTitle(page, FRONT);
		// Too short for the strip: the lists are in the top bar, and the colors scroll.
		expect(await railOf(page).count()).toBe(0);
		await page.locator('.os-top').getByRole('button', { name: 'All tasks' }).waitFor();
		await bigCard(page).getByRole('button', { name: 'Color', exact: true }).click();
		const colors = await page.getByRole('region', { name: 'Color' }).boundingBox();
		const held = await bigCard(page).boundingBox();

		expect(colors && held && colors.y >= held.y).toBe(true);
		await shoot(page, 'Phone-sideways-color');
		await page.keyboard.press('Escape');
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await page.getByRole('dialog', { name: 'Dev servers' }).waitFor({ timeout: 5000 });
		await shoot(page, 'Phone-sideways');
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(844);

		await page.getByRole('button', { name: 'Close Dev servers' }).last().click();
		await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 });

		// An ask open: its sheet scrolls, and the message box stays whole on the screen.
		await page.goto(h.server.url(`/chat/session/${FRONT}`));
		await waitForTitle(page, FRONT);
		await page.getByRole('region', { name: 'permission' }).waitFor({ timeout: 5000 });
		const box = await bigCard(page).locator('.os-composer-wrap').boundingBox();

		await shoot(page, 'Phone-sideways-ask');
		expect(box && box.y >= 0 && box.y + box.height <= 390).toBe(true);
		await context.close();
	});
});

describe('phone', () => {
	useFreshServer();

	it.each([
		['upright', 820, 1180],
		['sideways', 1180, 820],
	])(
		'installed on an iPad, %s: Dev servers, Tasks and Tools open on the right, not from the bottom',
		async (name, width, height) => {
			const context = await h.browser.newContext({ viewport: { width, height }, hasTouch: true });

			// What the installed app is after its phone link (phone.ts).
			await context.addInitScript(() => {
				Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
				sessionStorage.setItem('crew.phoneApp', '1');
				localStorage.setItem('voiceos.os.voice', 'off');
			});
			const page = await context.newPage();

			watchPageErrors(page);
			await page.goto(h.server.loginUrl());
			await page.goto(h.server.url(`/chat/session/${FRONT}`));
			await waitForTitle(page, FRONT);

			for (const card of ['Dev servers', 'Tasks', 'Tools']) {
				await bigCard(page).locator('.os-pane-btn', { hasText: card }).click();
				await page
					.locator('.os-side')
					.getByRole('heading', { name: card })
					.waitFor({ timeout: 5000 });
				await page.waitForTimeout(500);
				const main = await bigCard(page).boundingBox();
				const side = await page.locator('.os-side').boundingBox();

				if (process.env.SHOTS) {
					await page.screenshot({
						path: `${process.env.SHOTS}/${name}-${card.replace(' ', '')}.png`,
					});
				}

				expect(await page.locator('.os-scrim').count()).toBe(0);
				expect(side?.x ?? 0).toBeGreaterThanOrEqual((main?.x ?? 0) + (main?.width ?? 0));
				expect(Math.abs((side?.y ?? 0) - (main?.y ?? 99))).toBeLessThan(2);
				expect((side?.x ?? 0) + (side?.width ?? 0)).toBeLessThanOrEqual(width);
				expect(main?.width ?? 0).toBeGreaterThan(400);
			}

			await context.close();
		},
	);

	it('the lists: each row a card, with room between them', async () => {
		for (const [path, title] of [
			['/chat/sessions', 'Sessions'],
			['/chat/tasks', 'All tasks'],
		] as const) {
			const { context, page } = await openQuiet(path, { width: 390, height: 844 });

			await waitForTitle(page, title);
			const gaps = await page.locator('.os-list-row + .os-list-row').evaluateAll((rows) =>
				rows.map((row) => {
					const above = row.previousElementSibling?.getBoundingClientRect().bottom ?? 0;

					return Math.round(row.getBoundingClientRect().top - above);
				}),
			);

			if (process.env.SHOTS) {
				await page.screenshot({ path: `${process.env.SHOTS}/${title.replace(' ', '')}.png` });
			}

			expect(gaps.length).toBeGreaterThan(0);
			expect(new Set(gaps)).toEqual(new Set([8]));
			await context.close();
		}
	});

	it('the active sessions are a strip above the card, side cards come from the bottom, logs take the screen', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		await railRow(page, 'notes').click();
		await waitForTitle(page, 'notes');
		await railRow(page, FRONT).click();
		await waitForTitle(page, FRONT);
		// No tasks there: a chip stands for its session's.
		expect(await railOf(page).locator('.os-rail-task').count()).toBe(0);
		const rail = await railOf(page).boundingBox();
		const card = await bigCard(page).boundingBox();

		expect(rail && card && rail.y + rail.height <= card.y).toBe(true);

		// The last button of the head is past the edge: reaching it scrolls the buttons, not the card.
		await bigCard(page).getByRole('button', { name: 'Color', exact: true }).click();
		await page.getByRole('region', { name: 'Color' }).waitFor({ timeout: 5000 });
		expect(await bigCard(page).evaluate((each) => each.scrollWidth - each.clientWidth)).toBe(0);
		await page.keyboard.press('Escape');
		await page.getByRole('region', { name: 'Color' }).waitFor({ state: 'detached', timeout: 5000 });

		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		const sheet = page.getByRole('dialog', { name: 'Dev servers' });

		await sheet.waitFor({ timeout: 5000 });
		const sheetBox = await sheet.boundingBox();
		const box = await bigCard(page).locator('.os-composer-wrap').boundingBox();

		// From the bottom, as far as the message box: it stops just above it.
		expect(sheetBox && box && Math.round(box.y - (sheetBox.y + sheetBox.height))).toBe(8);

		await sheet.getByRole('button', { name: 'web logs' }).click();
		const logs = page.getByRole('dialog', { name: 'web logs' });

		await logs.waitFor({ timeout: 5000 });
		expect((await logs.boundingBox())?.width).toBe(390);
		await logs.getByRole('button', { name: 'Close web logs' }).click();
		await logs.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it("a session's Agents button is reached by scrolling its head, and opens its list", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, { width: 390, height: 844 });
		const agents = page.getByRole('button', { name: 'Agents' });

		await agents.click();
		const button = await agents.boundingBox();
		const list = page.getByText('Nothing ran beside it yet.');

		await list.waitFor({ timeout: 5000 });
		expect(button && button.x >= 0 && button.x + button.width <= 390).toBe(true);
		expect((await list.boundingBox())?.width).toBeLessThanOrEqual(390);
		await context.close();
	});

	it('the phone’s back goes back to the first screen and puts its address back', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		await page.locator('.os-lists').getByRole('button', { name: 'All tasks' }).click();
		await waitForTitle(page, 'All tasks');
		await page.goBack();
		await waitForTitle(page, FRONT);
		await waitUntil(() => page.url().endsWith(`/chat/session/${FRONT}`));
		await context.close();
	});

	it("the phone's back walks back what was open, each once, then leaves the tab", async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`, {
			width: 390,
			height: 844,
		});

		await waitForTitle(page, FRONT);
		await sayTo(page, 'open all tasks');
		await waitForTitle(page, 'All tasks');
		await sayTo(page, 'show all the sessions');
		await waitForTitle(page, 'Sessions');

		await page.goBack();
		await waitForTitle(page, 'All tasks');
		await page.goBack();
		await waitForTitle(page, FRONT);
		// Back has run out: the next one leaves the tab, never bouncing back to a list.
		await page.goBack();
		await waitUntil(() => !new URL(page.url()).pathname.startsWith('/chat'));
		await context.close();
	});

	it('a bottom card stops above the message box: voice turns on and off with the card up', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await page.getByRole('dialog', { name: 'Dev servers' }).waitFor({ timeout: 5000 });
		const voice = bigCard(page).locator('.os-composer .os-voice');
		const isOnTop = () =>
			voice.evaluate((button) => {
				const box = button.getBoundingClientRect();

				return button.contains(
					document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
				);
			});

		expect(await isOnTop()).toBe(true);
		// On by itself as the tab opened: off, then on again.
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="off"]').waitFor({ timeout: 5000 });
		expect(await page.getByRole('dialog', { name: 'Dev servers' }).isVisible()).toBe(true);
		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		await context.close();
	});

	it('Tools on a phone: Add a tool is a full-width button, and what it saves is listed', async () => {
		h.server.store.dispatch({ type: 'tools', tools: [] });
		const { context, page } = await open(`/chat/session/${FRONT}`, { width: 390, height: 844 });
		const saved: string[] = [];

		page.on('request', (request) => {
			if (request.method() === 'POST' && request.url().endsWith('/api/v1/tools')) {
				saved.push(request.postData() ?? '');
			}
		});
		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		const tools = page.getByRole('dialog', { name: 'Tools' });
		const add = tools.getByRole('button', { name: 'Add a tool' });

		await add.waitFor({ timeout: 5000 });
		await shoot(page, 'tools-empty');
		expect((await add.boundingBox())?.width).toBeGreaterThan(300);
		await add.click();
		await tools.getByLabel('Name').fill('Review');
		await tools.getByLabel('What it says to Claude').fill('Run the review.');
		await shoot(page, 'tools-form');
		await tools.getByRole('button', { name: 'Save tool' }).click();
		await waitUntil(() => saved.some((each) => each.includes('Run the review.')));
		h.server.store.dispatch({
			type: 'tools',
			tools: [{ id: 'review', name: 'Review', prompt: 'Run the review.' }],
		});
		await tools.getByRole('button', { name: 'Edit Review' }).waitFor({ timeout: 5000 });
		await add.waitFor({ timeout: 5000 });
		await shoot(page, 'tools-listed');
		await context.close();
	});
});
