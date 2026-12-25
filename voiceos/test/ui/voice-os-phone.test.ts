// The Voice OS tab on a phone: the strip, the bottom cards, and the phone's own back.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { COOKIE_NAME } from '../../src/gateway/auth.js';
import { Store } from '../../src/state/store.js';
import { PAGE_TOKEN } from './page-server.js';
import { API, FRONT, SIGNALS } from './os-seed.js';
import {
	blur,
	bigCard,
	h,
	open,
	openQuiet,
	registerHarness,
	sayTo,
	sessionIdOf,
	sessionOf,
	sideCard,
	startSeeded,
	titleOf,
	useFreshServer,
	waitForTitle,
	waitUntil,
	watchPageErrors,
} from './voice-os-harness.js';

// A real browser, and one test restarts the server under it.
setDefaultTimeout(20_000);
registerHarness();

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
			await page.goto(h.server.url(`/os/session/${FRONT}`));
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

				expect(await page.locator('.os-sheet-wrap').count()).toBe(0);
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
			['/os/sessions', 'Sessions'],
			['/os/tasks', 'All tasks'],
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

	it('history is a strip above the card, side cards come from the bottom, logs take the screen', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		// Nothing parked: no empty strip row; the lists sit in the top bar, so they can still be reached.
		expect(await page.getByRole('navigation', { name: 'Recently open' }).count()).toBe(0);
		expect(await page.locator('.os-top .os-lists').count()).toBe(1);
		const top = await page.locator('.os-top').boundingBox();
		const first = await bigCard(page).boundingBox();

		expect(top && first && Math.round(first.y - (top.y + top.height))).toBeLessThan(12);
		await page.locator('.os-top .os-lists').getByRole('button', { name: 'All tasks' }).click();
		await waitForTitle(page, 'All tasks');
		await page.getByRole('button', { name: `Go back to ${FRONT}` }).click();
		await waitForTitle(page, FRONT);
		const rail = await page.getByRole('navigation', { name: 'Recently open' }).boundingBox();
		const card = await bigCard(page).boundingBox();

		expect(rail && card && rail.y + rail.height <= card.y).toBe(true);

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

	it('the phone’s back goes back to the first screen and puts its address back', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		await page.locator('.os-top .os-lists').getByRole('button', { name: 'All tasks' }).click();
		await waitForTitle(page, 'All tasks');
		await page.goBack();
		await waitForTitle(page, FRONT);
		await waitUntil(() => page.url().endsWith(`/os/session/${FRONT}`));
		await context.close();
	});

	it("the phone's back walks back what was open, each once, then leaves the tab", async () => {
		const { context, page } = await openQuiet(`/os/session/${FRONT}`, { width: 390, height: 844 });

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
		await waitUntil(() => !new URL(page.url()).pathname.startsWith('/os'));
		await context.close();
	});

	it('a bottom card stops above the message box: voice turns on and off with the card up', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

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
});
