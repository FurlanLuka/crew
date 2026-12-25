// The "/" menu of a session's box in the Voice OS tab: the session's commands and Voice OS's own,
// picked by keyboard, mouse and touch, and what each does.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	openQuiet,
	registerHarness,
	sessionOf,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const boxOf = (page: Page) => page.getByRole('textbox', { name: /Message to/ });

const menuOf = (page: Page) => page.getByRole('listbox', { name: 'Commands' });

const openSignals = async (viewport?: { width: number; height: number }) => {
	h.server.store.dispatch({
		type: 'commands_listed',
		ref: SIGNALS,
		commands: [
			{ name: 'review', description: 'Review the current diff', argumentHint: '' },
			{ name: 'simplify', description: 'Tidy the changed code', argumentHint: '' },
		],
	});
	const tab = await openQuiet(`/chat/session/${SIGNALS}`, viewport);

	await waitForTitle(tab.page, 'signals');
	await boxOf(tab.page).click();

	return tab;
};

const queued = () => sessionOf(SIGNALS).queue.map((each) => each.text);

const saidTo = () => [
	...queued(),
	...sessionOf(SIGNALS).stream.flatMap((item) => (item.kind === 'user' ? [item.text] : [])),
];

describe('the "/" menu', () => {
	useFreshServer('test');

	it('"/" → the session’s, then Voice OS’s; a letter filters; Esc closes, and the card beside stays', async () => {
		const { context, page } = await openSignals();

		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		await page.locator('.os-side').waitFor({ timeout: 5000 });
		await boxOf(page).pressSequentially('/');
		await menuOf(page).waitFor({ timeout: 5000 });
		const names = await menuOf(page).getByRole('option').locator('b').allInnerTexts();

		expect(names.slice(0, 2)).toEqual(['/review', '/simplify']);
		expect(names).toContain('/restart');

		if (process.env.SHOTS) {
			await page.waitForTimeout(400);
			await page.screenshot({ path: `${process.env.SHOTS}/Slash.png` });
		}

		await boxOf(page).pressSequentially('sim');
		expect(await menuOf(page).getByRole('option').count()).toBe(1);
		await page.keyboard.press('Escape');
		await menuOf(page).waitFor({ state: 'detached', timeout: 5000 });
		expect(await page.locator('.os-side').count()).toBe(1);
		await context.close();
	});

	it('arrows and Enter fill the session’s command in; Enter again sends it as words', async () => {
		const { context, page } = await openSignals();

		await boxOf(page).pressSequentially('/');
		await menuOf(page).waitFor({ timeout: 5000 });
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		expect(await boxOf(page).inputValue()).toBe('/simplify ');
		await page.keyboard.press('Enter');
		await waitUntil(() => saidTo().includes('/simplify'));
		await context.close();
	});

	it('/mode plan → the session’s mode, nothing sent; a wrong one says how', async () => {
		const { context, page } = await openSignals();
		const before = saidTo().length;

		await boxOf(page).fill('/mode sideways');
		await page.keyboard.press('Enter');
		await page.getByText('Say which mode').waitFor({ timeout: 5000 });
		await boxOf(page).fill('/mode plan');
		await page.keyboard.press('Enter');
		await waitUntil(() => h.server.store.state.modes[SIGNALS]?.mode === 'plan');
		expect(await boxOf(page).inputValue()).toBe('');
		expect(saidTo().length).toBe(before);
		await context.close();
	});

	it('/reload-skills and /debug → crew’s own effects, for this session', async () => {
		const { context, page } = await openSignals();

		await boxOf(page).fill('/reload-skills');
		await page.keyboard.press('Enter');
		await waitUntil(() => h.server.effects.includes('worker_reload'));
		await boxOf(page).fill('/debug it asked twice');
		await page.keyboard.press('Enter');
		await page.getByText('Debug note saved').waitFor({ timeout: 5000 });
		await waitUntil(() => h.server.effects.includes('save_debug_note'));
		await context.close();
	});

	it('/update → crew’s answer and a restart offered', async () => {
		const { context, page } = await openSignals();

		await boxOf(page).fill('/update');
		await page.keyboard.press('Enter');
		await page.getByRole('button', { name: "Restart crew's server" }).waitFor({ timeout: 5000 });
		await context.close();
	});

	it('on a phone a tap picks, and the menu fits above the box', async () => {
		const { context, page } = await openSignals({ width: 390, height: 844 });

		await boxOf(page).pressSequentially('/');
		await menuOf(page).waitFor({ timeout: 5000 });
		const menu = await menuOf(page).boundingBox();
		const box = await bigCard(page).locator('.os-composer').boundingBox();

		expect(menu && box && menu.y >= 0 && menu.y + menu.height <= box.y).toBe(true);

		if (process.env.SHOTS) {
			await page.screenshot({ path: `${process.env.SHOTS}/Slash-phone.png` });
		}

		await menuOf(page)
			.getByRole('option', { name: /review/ })
			.click();
		expect(await boxOf(page).inputValue()).toBe('/review ');
		await context.close();
	});
});
