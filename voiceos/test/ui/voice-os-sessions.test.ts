// Chat's Sessions list in a real browser: Chat's groups in the bar's order, the active
// sessions in no group under Other, the inactive ones behind "Show all", a group asked for by name,
// and the list following a group changed in Chat. Desktop and phone read the same list.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { API, FRONT, NOTES, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	openQuiet,
	registerHarness,
	sayTo,
	useFreshServer,
	waitForTitle,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const ADMIN = 'vm2:admin/main';
const CREW = 'crew/main';

// Each section's head and its rows, as the card shows them.
const sectionsOf = (page: Page) =>
	bigCard(page)
		.locator('.os-group')
		.evaluateAll((sections) =>
			sections.map((section) => [
				section.getAttribute('aria-label'),
				[...section.querySelectorAll('[data-ref]')].map((row) => row.getAttribute('data-ref')),
			]),
		);

const rowOf = (page: Page, ref: string) => bigCard(page).locator(`[data-ref="${ref}"]`);

const openSessions = async (page: Page) => {
	await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).first().click();
	await waitForTitle(page, 'Sessions');
	await bigCard(page).locator('.os-group').first().waitFor({ timeout: 5000 });
};

describe('the Sessions list', () => {
	useFreshServer('test');

	it("Chat's groups in order, then Other; inactive hidden until Show all; needs you kept", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await openSessions(page);

		expect(await sectionsOf(page)).toEqual([
			['Setup', ['setup']],
			['work', [FRONT, API]],
			['ops', [SIGNALS, ADMIN]],
			['Other', [NOTES]],
		]);
		expect(await rowOf(page, CREW).count()).toBe(0);
		expect((await rowOf(page, FRONT).locator('.os-row-state').innerText()).trim()).toBe(
			'Needs you',
		);
		expect(await rowOf(page, FRONT).locator('.dot.needs').count()).toBe(1);
		// The machine out of reach says so on its own row.
		expect(await rowOf(page, ADMIN).innerText()).toContain('build-box');
		expect(await rowOf(page, ADMIN).innerText()).toContain('Offline');

		const toggle = bigCard(page).locator('.os-list-more', { hasText: 'Show all' });

		expect((await toggle.innerText()).trim()).toBe('Show all 6 sessions');
		await toggle.click();
		await rowOf(page, CREW).waitFor({ timeout: 5000 });
		expect((await sectionsOf(page)).slice(4)).toEqual([['This Mac · inactive', [CREW]]]);
		expect(await rowOf(page, CREW).getByRole('button', { name: 'Activate' }).count()).toBe(1);

		await bigCard(page).locator('.os-list-more', { hasText: 'Show only active sessions' }).click();
		await rowOf(page, CREW).waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('the rail counts what the list shows: active sessions and groups', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await openSessions(page);
		await rowOf(page, API).getByRole('button', { name: 'Open' }).click();
		await waitForTitle(page, API);

		const entry = page.getByRole('button', { name: /^Go back to Sessions/ });

		await entry.waitFor({ timeout: 5000 });
		expect(await entry.locator('.os-entry-state').innerText()).toBe('5 active · 2 groups');
		await context.close();
	});

	it('a group asked for by voice → only that group; Show every group brings the rest back', async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await openSessions(page);
		await sayTo(page, 'show only the ops group');
		await waitForTitle(page, 'ops');
		await rowOf(page, FRONT).waitFor({ state: 'detached', timeout: 5000 });
		expect(await sectionsOf(page)).toEqual([['ops', [SIGNALS, ADMIN]]]);

		await bigCard(page).locator('.os-list-more', { hasText: 'Show every group' }).click();
		await waitForTitle(page, 'Sessions');
		await rowOf(page, FRONT).waitFor({ timeout: 5000 });
		await context.close();
	});

	it('a group renamed elsewhere → the list follows', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await openSessions(page);
		h.server.store.dispatch({ type: 'rename_group', id: 'g2', name: 'infra' });
		await bigCard(page).locator('.os-group[aria-label="infra"]').waitFor({ timeout: 5000 });
		expect((await sectionsOf(page)).map(([head]) => head)).toEqual([
			'Setup',
			'work',
			'infra',
			'Other',
		]);
		await context.close();
	});

	it('the phone shows the same list', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		await openSessions(page);
		expect(await sectionsOf(page)).toEqual([
			['Setup', ['setup']],
			['work', [FRONT, API]],
			['ops', [SIGNALS, ADMIN]],
			['Other', [NOTES]],
		]);
		await bigCard(page).locator('.os-list-more', { hasText: 'Show all' }).click();
		await rowOf(page, CREW).waitFor({ timeout: 5000 });
		await context.close();
	});
});
