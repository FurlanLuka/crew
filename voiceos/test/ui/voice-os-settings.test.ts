// Settings in the Voice OS tab, in a real browser: the gear, the list and the card beside it, the keys
// saved from it, a code for a phone, and the tab working with some or none of the voice keys.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { NO_KEYS, TEST_KEYS } from '../support/scripted-os.js';
import { FRONT, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	openQuiet,
	registerHarness,
	sayTo,
	sessionOf,
	sideCard,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const gear = (page: Page) => page.locator('.os-gear');

const row = (page: Page, id: string) => bigCard(page).locator(`[data-ref="${id}"]`);

const shoot = async (page: Page, name: string) => {
	if (process.env.SHOTS) {
		await page.waitForTimeout(400);
		await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
	}
};

const openSection = async (page: Page, id: string, title: string) => {
	await row(page, id).getByRole('button').first().click();
	await sideCard(page, title).waitFor({ timeout: 5000 });

	return sideCard(page, title);
};

describe('Settings', () => {
	useFreshServer('test');

	it('the gear opens it and, on it, goes back; the address names it and a reload lands on it', async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await gear(page).click();
		await waitForTitle(page, 'Settings');
		expect(await gear(page).getAttribute('aria-current')).toBe('page');
		await waitUntil(() => page.url().endsWith('/chat/settings'));
		await shoot(page, 'Settings');
		await gear(page).click();
		await waitForTitle(page, FRONT);

		await page.goto(h.server.url('/chat/settings'));
		await waitForTitle(page, 'Settings');
		await context.close();
	});

	it('each row opens its card beside, and shows which one is open', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');

		for (const [id, title, words] of [
			['phone', 'Phone and tablet', 'New code'],
			['voice', 'Voice', 'Keys stay on This Mac.'],
			['say', 'What you can say', 'put signals in work'],
			['opening', 'Opening crew', 'Straight to your sessions'],
			['machines', 'Machines', 'timed out'],
			['discord', 'Discord', 'Messages go to'],
		] as const) {
			const card = await openSection(page, id, title);

			await card.getByText(words).first().waitFor({ timeout: 5000 });
			expect(await row(page, id).getAttribute('class')).toContain('is-on');
			expect(await bigCard(page).locator('.is-on').count()).toBe(1);
			await shoot(page, `Settings-${id}`);
		}

		expect(await row(page, 'machines').innerText()).toContain('1 offline');
		expect(await row(page, 'voice').innerText()).toContain('On');
		await context.close();
	});

	it('a code only on New code; revoked, its row goes; the link never reaches the tab’s session', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');
		const card = await openSection(page, 'phone', 'Phone and tablet');
		const phones = card.locator('[data-phone]');

		await card.getByRole('button', { name: 'New code' }).waitFor({ timeout: 5000 });
		await phones.first().waitFor({ timeout: 5000 });
		const before = await phones.count();

		expect(await card.locator('.qr').count()).toBe(0);
		await card.getByRole('button', { name: 'New code' }).click();
		await card.locator('.qr svg').waitFor({ timeout: 5000 });
		await phones.nth(before).waitFor({ timeout: 5000 });
		expect(await row(page, 'phone').innerText()).toContain(`${before + 1} devices`);
		await shoot(page, 'Settings-phone-code');

		// Asked first: kept, then for real.
		await phones
			.nth(before)
			.getByRole('button', { name: /^Revoke/ })
			.click();
		await phones.nth(before).getByRole('button', { name: 'Keep it' }).click();
		await phones
			.nth(before)
			.getByRole('button', { name: /^Revoke/ })
			.click();
		await phones.nth(before).getByRole('button', { name: 'Revoke', exact: true }).click();
		await card.locator('.qr').waitFor({ state: 'detached', timeout: 5000 });
		await phones.nth(before).waitFor({ state: 'detached', timeout: 5000 });
		expect(JSON.stringify(h.os.received)).not.toContain('/phone/');
		await context.close();
	});

	it('a key replaced: refused says why and stays open; saved closes; neither reaches the tab’s session', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');
		const card = await openSection(page, 'voice', 'Voice');
		const jev = card.locator('[data-key="anthropic"]');

		await jev.getByRole('button', { name: 'Replace key' }).click();
		await jev.locator('input').fill('nope-secret');
		await jev.getByRole('button', { name: 'Save' }).click();
		await jev.locator('.c-crit').waitFor({ timeout: 5000 });
		await jev.locator('input').fill('sk-ant-secret');
		await jev.getByRole('button', { name: 'Save' }).click();
		await jev.locator('input').waitFor({ state: 'detached', timeout: 5000 });
		expect(JSON.stringify(h.os.received)).not.toContain('secret');
		await context.close();
	});

	it('what crew opens on: picked here, the list follows, and a fresh load goes there', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');
		const card = await openSection(page, 'opening', 'Opening crew');

		expect(await row(page, 'opening').innerText()).toContain('Home');
		await card.getByText('Voice OS', { exact: true }).click();
		expect(await row(page, 'opening').innerText()).toContain('Voice OS');
		await page.goto(h.server.url('/'));
		await waitUntil(() => new URL(page.url()).pathname.startsWith('/chat'));
		await context.close();
	});
});

describe('without the voice keys', () => {
	useFreshServer('test', NO_KEYS);

	it('the tab opens and types; no talking, no mic, one quiet line that opens the keys', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		expect(await page.locator('.os-voice').count()).toBe(0);
		expect(await page.locator('.os-mic').count()).toBe(0);
		await shoot(page, 'NoVoice');

		await page.getByRole('button', { name: 'Add the voice keys' }).click();
		const card = sideCard(page, 'Voice');

		await card.waitFor({ timeout: 5000 });
		expect(await card.getByText('Not set').count()).toBe(3);
		// Beside the session, which stays.
		await waitForTitle(page, FRONT);
		await card.getByRole('button', { name: 'Close Voice' }).click();

		await page.locator('.os-voice-off').getByRole('button', { name: 'Dismiss' }).click();
		await page.reload();
		await waitForTitle(page, FRONT);
		expect(await page.locator('.os-voice-off').count()).toBe(0);
		await context.close();
	});

	it('voice and words forced over the socket → nothing asked of a provider', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await sayTo(page, 'open all tasks');
		await page.waitForTimeout(500);
		await waitForTitle(page, FRONT);
		expect(h.os.providerCalls()).toBe(0);
		await context.close();
	});

	it('the keys saved on the card → talking is there without a reload', async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.getByRole('button', { name: 'Add the voice keys' }).click();
		const soniox = sideCard(page, 'Voice').locator('[data-key="soniox"]');

		await soniox.getByRole('button', { name: 'Add key' }).click();
		await soniox.locator('input').fill('a-key');
		h.os.switches.keys = { ...NO_KEYS, soniox: 'a-key' };
		await soniox.getByRole('button', { name: 'Save' }).click();
		// Soniox alone: the mic, not the talk button.
		await page.locator('.os-mic').waitFor({ timeout: 5000 });
		expect(await page.locator('.os-voice').count()).toBe(0);

		for (const name of ['jev', 'anthropic'] as const) {
			const key = sideCard(page, 'Voice').locator(`[data-key="${name}"]`);

			await key.getByRole('button', { name: 'Add key' }).click();
			await key.locator('input').fill('sk-ant-key');
			h.os.switches.keys = { ...h.os.switches.keys, [name]: 'a-key' };
			await key.getByRole('button', { name: 'Save' }).click();
			await key.locator('input').waitFor({ state: 'detached', timeout: 5000 });
		}

		// All three: the talk button, and voice did not start by itself.
		await page.locator('.os-voice[data-voice="off"]').waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('with Soniox alone', () => {
	useFreshServer('test', { ...TEST_KEYS, jev: null, anthropic: null });

	it('the mic dictates and sends; words after it do nothing, and voice goes off by itself', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		expect(await page.locator('.os-voice').count()).toBe(0);
		await page.locator('.os-mic').click();
		await page.locator('.os-dictation').waitFor({ timeout: 5000 });
		await h.os.speak('run the cart tests');
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('.os-box textarea')?.value ===
				'run the cart tests',
		);
		await page.getByRole('button', { name: 'Send', exact: true }).click();
		await page.locator('.os-dictation').waitFor({ state: 'detached', timeout: 5000 });
		await waitUntil(() =>
			[
				...sessionOf(SIGNALS).queue.map((each) => each.text),
				...sessionOf(SIGNALS).stream.flatMap((item) => (item.kind === 'user' ? [item.text] : [])),
			].includes('run the cart tests'),
		);
		expect(h.os.providerCalls()).toBe(0);
		await waitForTitle(page, 'signals');
		await context.close();
	});
});
