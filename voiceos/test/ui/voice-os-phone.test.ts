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
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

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
